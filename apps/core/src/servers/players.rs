//! Who may join a server: its whitelist and its bans.
//!
//! The files are the truth ([`PlayerFiles`]). Minecraft reads them at its start and writes them after
//! a console command, so Core changes the file first and then tells a running server. The whitelist
//! follows who the server is shared with ([`Servers::share_players`]): `shared_players` holds them as
//! Core last heard, so each goes on the list once and one taken off by hand stays off. Someone with
//! an account taken off or banned gets no other account on it by linking one.

use std::{
    collections::{BTreeMap, HashSet},
    io,
    path::Path,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{Map, Value};

use super::{
    Phase, ServerError, Servers, insight,
    launch::{read_server_file, write_server_file},
    platform,
    player_files::{Entry, List, PlayerFiles, offline_id},
    properties, server_rows,
};

rsfx::import!({ AllowedPlayer, BannedPlayer, PlayerLists } from "@amberite/contracts/core");
rsfx::import!({ PlayerAccounts } from "@amberite/contracts/backend");

const WHITELIST_ON: &str = "white-list";
/// What Minecraft writes as the reason of a ban without one.
const NO_REASON: &str = "Banned by an operator.";
const KICKED: &str = "You are not on this server's whitelist.";
/// How often an open Access tab looks for changes the game made itself.
const LOOK_EVERY: Duration = Duration::from_secs(2);
/// How long the game may take to save a file.
const SAVED_WITHIN: Duration = Duration::from_secs(10);

/// What `WatchPlayerLists` of a server is read again for.
pub fn key(server_id: &str) -> String {
    format!("players:{server_id}")
}

/// A Minecraft account by its id, with dashes, and its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub name: String,
}

/// Someone who may play on a server, with one of their accounts.
#[derive(Debug, Clone)]
struct Player {
    user_id: String,
    account: Account,
}

/// A row of `shared_players`: an account as the backend last named it.
struct Known {
    player: Player,
    /// Sharing put it on the whitelist.
    added: bool,
}

impl Player {
    fn new(user_id: &str, id: String, name: String) -> Self {
        Self {
            user_id: user_id.to_owned(),
            account: Account { id, name },
        }
    }
}

/// Turns the whitelist in `server.properties` on or off.
pub fn set_whitelist(dir: &Path, on: bool) -> io::Result<()> {
    properties::patch(
        dir,
        &BTreeMap::from([(WHITELIST_ON.to_owned(), Some(on.to_string()))]),
    )
}

/// Has a new server let in only whom it is told to.
pub fn invite_only(dir: &Path) -> io::Result<()> {
    set_whitelist(dir, true)?;
    PlayerFiles::open(dir.to_owned(), None)?.settle()
}

fn whitelist_on(dir: &Path) -> io::Result<bool> {
    Ok(properties::read(dir)?
        .get(WHITELIST_ON)
        .is_some_and(|value| value.eq_ignore_ascii_case("true")))
}

/// What `server.properties` says of the whitelist, for `properties::patch` to put back. A key it
/// lacks is left out: removing it from a restored file would turn the whitelist off.
pub fn whitelist_settings(
    dir: &Path,
) -> io::Result<BTreeMap<String, Option<String>>> {
    Ok(properties::read(dir)?
        .into_iter()
        .filter(|(key, _)| key == WHITELIST_ON)
        .map(|(key, value)| (key, Some(value)))
        .collect())
}

impl Servers {
    /// The lists of a server, as the Minecraft version it has now keeps them.
    pub async fn player_files(
        &self,
        id: &str,
    ) -> Result<PlayerFiles, ServerError> {
        let platform =
            platform::platform(&self.engine, id)
                .await
                .map_err(|error| {
                    ServerError::Other(color_eyre::eyre::eyre!("{error:#}"))
                })?;
        Ok(PlayerFiles::open(
            self.paths.server(id),
            platform.as_ref().map(|platform| &*platform.game_version),
        )?)
    }

    /// Has the lists be what the server that starts now reads.
    pub(super) async fn settle_players(
        &self,
        id: &str,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        if files.by_id() {
            return self.find_ids(id, &files).await;
        }
        Ok(files.settle()?)
    }

    /// Finds the ids of those the server knew by name until now, as it was older or did not check
    /// who players are. An operator only gets the id of an account Core knows is theirs: the name
    /// may be a stranger's.
    async fn find_ids(
        &self,
        id: &str,
        files: &PlayerFiles,
    ) -> Result<(), ServerError> {
        let known = self.known_players(id).await?;
        for list in List::ALL {
            let mut entries = files.read(list)?;
            for entry in entries.iter_mut().filter(|entry| entry.by_name()) {
                let shared = known
                    .iter()
                    .map(|known| &known.player.account)
                    .find(|account| {
                        account.name.eq_ignore_ascii_case(&entry.name)
                    })
                    .cloned();
                let account = match list {
                    _ if shared.is_some() => shared,
                    List::Ops => None,
                    List::Whitelist | List::Bans => {
                        match look_up(&entry.name).await {
                            Ok(account) => account,
                            // Tried again at the next start.
                            Err(LookupFailed) => break,
                        }
                    }
                };
                if let Some(account) = account {
                    entry.uuid = account.id;
                    entry.name = account.name;
                }
            }
            files.write(list, &entries)?;
        }
        Ok(())
    }

    fn players_changed(&self, id: &str) {
        self.engine.pool().reactivity().invalidate([key(id)]);
    }

    /// Has `WatchPlayerLists` follow what the game writes itself, for as long as it is polled.
    pub async fn follow_player_files(&self, id: &str) {
        let Ok(files) = self.player_files(id).await else {
            return std::future::pending().await;
        };
        let mut seen = files.changed();
        loop {
            rsfx::clock::sleep(LOOK_EVERY).await;
            let now = files.changed();
            if now != seen {
                seen = now;
                self.players_changed(id);
            }
        }
    }

    async fn known_players(&self, id: &str) -> Result<Vec<Known>, ServerError> {
        let rows: Vec<(String, String, String, bool)> = sqlx::query_as(
            "SELECT user_id, minecraft_id, name, added FROM shared_players WHERE server_id = ?",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(user_id, id, name, added)| Known {
                player: Player::new(&user_id, id, name),
                added,
            })
            .collect())
    }

    pub async fn player_lists(
        &self,
        id: &str,
    ) -> Result<PlayerLists, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        let known = self.known_players(id).await?;
        let shared = |entry: &Entry| {
            known.iter().any(|known| {
                known.added && files.is(entry, &known.player.account)
            })
        };
        Ok(PlayerLists {
            whitelist_on: whitelist_on(files.dir())?,
            allowed: files
                .read(List::Whitelist)?
                .into_iter()
                .map(|entry| AllowedPlayer {
                    shared: shared(&entry),
                    id: entry.uuid,
                    name: entry.name,
                })
                .collect(),
            banned: files
                .read(List::Bans)?
                .into_iter()
                .map(|entry| BannedPlayer {
                    reason: entry
                        .rest
                        .get("reason")
                        .and_then(Value::as_str)
                        .filter(|reason| {
                            !reason.is_empty() && *reason != NO_REASON
                        })
                        .map(str::to_owned),
                    id: entry.uuid,
                    name: entry.name,
                })
                .collect(),
        })
    }

    pub async fn set_whitelist(
        &self,
        id: &str,
        on: bool,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        // A restore holds the server like this, and puts back the setting it began with.
        if self.phase(id) == Some(Phase::Installing) {
            return Err(ServerError::Installing);
        }
        let dir = self.paths.server(id);
        set_whitelist(&dir, on)?;
        self.players_changed(id);
        if on {
            // While it was off, the server was not told who was put on it.
            self.tell_running(id, "whitelist reload").await?;
        }
        let command = if on { "whitelist on" } else { "whitelist off" };
        self.tell_keeping(id, &dir.join("server.properties"), command)
            .await?;
        if on {
            self.send_strangers_away(id).await?;
        }
        Ok(())
    }

    /// Changes `server.properties`, but not while Core puts it back as it was.
    pub async fn set_properties(
        &self,
        id: &str,
        changes: &BTreeMap<String, Option<String>>,
    ) -> io::Result<()> {
        let _lists = self.lists.lock().await;
        properties::patch(&self.paths.server(id), changes)
    }

    /// Runs a command at which the game writes the whole file at `path` as it knows it, and puts
    /// back what Core wrote: the settings saved since the game's start, or whom a list is about.
    async fn tell_keeping(
        &self,
        id: &str,
        path: &Path,
        command: &str,
    ) -> Result<(), ServerError> {
        let written = || path.metadata().and_then(|meta| meta.modified());
        let ours = read_server_file(path)?;
        let before = written()?;
        if !self.tell_running(id, command).await? {
            return Ok(());
        }
        let deadline = Instant::now() + SAVED_WITHIN;
        while Instant::now() < deadline {
            rsfx::clock::sleep(Duration::from_millis(100)).await;
            // Two writes can come so close that the file has the same time after both.
            if written()? != before || read_server_file(path)? != ours {
                // It may still be writing.
                rsfx::clock::sleep(Duration::from_millis(100)).await;
                return Ok(write_server_file(path, ours.as_bytes())?);
            }
        }
        Ok(())
    }

    /// Has a running server follow a changed whitelist, which `removed` were taken off and on which
    /// `operators` lost their rights.
    async fn reload_whitelist(
        &self,
        id: &str,
        files: &PlayerFiles,
        removed: &[Account],
        operators: &[Account],
    ) -> Result<(), ServerError> {
        self.players_changed(id);
        for operator in operators {
            let name = files.name_now(operator);
            self.tell_list(id, files, List::Ops, "deop", &name, "")
                .await?;
        }
        if !whitelist_on(files.dir())? {
            return Ok(());
        }
        self.tell_running(id, "whitelist reload").await?;
        for account in removed {
            self.kick(id, &files.name_now(account)).await?;
        }
        Ok(())
    }

    /// Sends away everyone online who is not on the whitelist. Core does, since Minecraft before
    /// 1.13 cannot, and with `enforce-whitelist` later versions also do it while it is off.
    async fn send_strangers_away(&self, id: &str) -> Result<(), ServerError> {
        let Some(insight) = self.insight(id) else {
            return Ok(());
        };
        let files = self.player_files(id).await?;
        let mut may_stay = files.read(List::Whitelist)?;
        may_stay.extend(files.read(List::Ops)?);
        for name in insight.players {
            // By id: someone may be on the list under the name they had before.
            let player = files.joined_as(&name);
            let may_stay = may_stay.iter().any(|entry| match &player {
                Some(player) => files.is(entry, player),
                None if files.makes_ids() => entry.name == name,
                None => entry.is_called(&name),
            });
            if !may_stay {
                self.kick(id, &name).await?;
            }
        }
        Ok(())
    }

    /// Puts `account` on the whitelist by hand, so no longer sharing the server keeps it there.
    pub async fn allow(
        &self,
        id: &str,
        account: &Account,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        change_whitelist(&files, std::slice::from_ref(account), &[])?;
        let entry = Entry::new(account);
        for Known { player, .. } in self.known_players(id).await? {
            if files.is(&entry, &player.account) {
                sqlx::query(
                    "UPDATE shared_players SET added = 0 WHERE server_id = ? AND minecraft_id = ?",
                )
                .bind(id)
                .bind(&player.account.id)
                .execute(&self.db)
                .await?;
            }
        }
        self.reload_whitelist(id, &files, &[], &[]).await
    }

    /// Takes `account` off the whitelist. While the server is shared with them, they stay off.
    /// Their name, when they were on it.
    pub async fn disallow(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        let Some(entry) = files
            .read(List::Whitelist)?
            .into_iter()
            .find(|entry| entry.has_id(account))
        else {
            return Ok(None);
        };
        let removed = [entry.account()];
        let operators = change_whitelist(&files, &[], &removed)?;
        self.reload_whitelist(id, &files, &removed, &operators)
            .await?;
        Ok(Some(entry.name))
    }

    pub async fn ban(
        &self,
        id: &str,
        account: &Account,
        reason: Option<&str>,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        // A line break would run a second console command.
        let reason = reason
            .map(|reason| reason.replace(char::is_control, " "))
            .map(|reason| reason.trim().to_owned())
            .filter(|reason| !reason.is_empty());
        let mut bans = files.read(List::Bans)?;
        bans.retain(|entry| !files.is(entry, account));
        bans.push(Entry {
            rest: Map::from_iter(
                [
                    (
                        "created",
                        chrono::Utc::now()
                            .format("%Y-%m-%d %H:%M:%S %z")
                            .to_string(),
                    ),
                    ("source", "Amberite".to_owned()),
                    ("expires", "forever".to_owned()),
                    (
                        "reason",
                        reason.clone().unwrap_or_else(|| NO_REASON.to_owned()),
                    ),
                ]
                .map(|(key, value)| (key.to_owned(), Value::String(value))),
            ),
            ..Entry::new(account)
        });
        files.write(List::Bans, &bans)?;
        self.players_changed(id);
        let reason = reason.unwrap_or_default();
        self.tell_list(id, &files, List::Bans, "ban", &account.name, &reason)
            .await
    }

    /// Lifts a ban. The name it was of, when there was one.
    pub async fn unban(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        let mut bans = files.read(List::Bans)?;
        let Some(at) = bans.iter().position(|entry| entry.has_id(account))
        else {
            return Ok(None);
        };
        let lifted = bans.remove(at);
        files.write(List::Bans, &bans)?;
        self.players_changed(id);
        self.tell_list(id, &files, List::Bans, "pardon", &lifted.name, "")
            .await?;
        Ok(Some(lifted.name))
    }

    /// Has every server's whitelist follow who may play on it: the owner everywhere, and those a
    /// server is shared with there.
    pub async fn share_players(&self, accounts: PlayerAccounts) {
        let mut servers: BTreeMap<String, Vec<Player>> = BTreeMap::new();
        for player in accounts.players {
            servers.entry(player.server_id).or_default().extend(
                player.accounts.into_iter().map(|account| {
                    Player::new(&player.user_id, account.id, account.name)
                }),
            );
        }
        let stored = async {
            let owner: Option<String> = sqlx::query_scalar(
                "SELECT owner_user_id FROM core WHERE id = 1",
            )
            .fetch_one(&self.db)
            .await?;
            Ok::<_, sqlx::Error>((owner, server_rows::ids(&self.db).await?))
        };
        let (owner, ids) = match stored.await {
            Ok((Some(owner), ids)) => (owner, ids),
            // Unpaired since it asked.
            Ok((None, _)) => return,
            Err(error) => {
                tracing::warn!(%error, "could not read the servers to share");
                return;
            }
        };
        let owner: Vec<Player> = accounts
            .owner
            .into_iter()
            .map(|account| Player::new(&owner, account.id, account.name))
            .collect();
        for id in ids {
            let mut playing = owner.clone();
            playing.extend(servers.remove(&id).unwrap_or_default());
            if let Err(error) = self.share_with(&id, &playing).await {
                tracing::warn!(server = %id, %error, "could not update a server's whitelist");
            }
        }
    }

    /// Adds those of `playing` who are new since the last time, and takes off those sharing put on
    /// who are no longer among them.
    async fn share_with(
        &self,
        id: &str,
        playing: &[Player],
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let known = self.known_players(id).await?;
        let files = self.player_files(id).await?;
        let on_it = files.read(List::Whitelist)?;
        let bans = files.read(List::Bans)?;
        let is_in = |list: &[Entry], account: &Account| {
            list.iter().any(|entry| files.is(entry, account))
        };
        let kept_off = |player: &Player| {
            !is_in(&on_it, &player.account) || is_in(&bans, &player.account)
        };
        let users_kept_off: HashSet<&str> = known
            .iter()
            .filter(|known| kept_off(&known.player))
            .map(|known| known.player.user_id.as_str())
            .collect();
        let users_banned: HashSet<&str> = playing
            .iter()
            .filter(|player| is_in(&bans, &player.account))
            .map(|player| player.user_id.as_str())
            .collect();
        // A banned account goes on the list too, where the ban still wins: known from then on, it
        // keeps the user's others off even once unlinked, and lifting the ban lets it in.
        let new: Vec<&Player> = playing
            .iter()
            .filter(|player| {
                let user = player.user_id.as_str();
                !known
                    .iter()
                    .any(|known| known.player.account.id == player.account.id)
                    && !users_kept_off.contains(user)
                    && (is_in(&bans, &player.account)
                        || !users_banned.contains(user))
            })
            .collect();
        // An account kept off stays known while its user plays, so linking it again changes nothing.
        let gone: Vec<&Known> = known
            .iter()
            .filter(|Known { player: was, .. }| {
                !playing.iter().any(|player| {
                    player.account.id == was.account.id
                        || (kept_off(was) && player.user_id == was.user_id)
                })
            })
            .collect();
        // One already on it was put there by hand, and stays when the sharing ends.
        let mut added: Vec<Account> = new
            .iter()
            .filter(|player| !is_in(&on_it, &player.account))
            .map(|player| player.account.clone())
            .collect();
        let mut removed: Vec<Account> = gone
            .iter()
            .filter(|gone| gone.added && is_in(&on_it, &gone.player.account))
            .map(|gone| gone.player.account.clone())
            .collect();
        let mut tx = crate::db::write(&self.db).await?;
        for player in new {
            sqlx::query(
                "INSERT OR IGNORE INTO shared_players VALUES (?, ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(&player.account.id)
            .bind(&player.account.name)
            .bind(&player.user_id)
            .bind(added.contains(&player.account))
            .execute(&mut *tx)
            .await?;
        }
        for gone in gone {
            sqlx::query(
                "DELETE FROM shared_players WHERE server_id = ? AND minecraft_id = ?",
            )
            .bind(id)
            .bind(&gone.player.account.id)
            .execute(&mut *tx)
            .await?;
        }
        for Player { account, .. } in playing {
            let Some(was) = known
                .iter()
                .map(|known| &known.player.account)
                .find(|was| was.id == account.id && was.name != account.name)
            else {
                continue;
            };
            // Where names decide, the ban is on the old one. They stay known by it until it is
            // lifted, or a new name would let them in.
            if !files.by_id() && is_in(&bans, was) {
                continue;
            }
            sqlx::query(
                "UPDATE shared_players SET name = ? WHERE server_id = ? AND minecraft_id = ?",
            )
            .bind(&account.name)
            .bind(id)
            .bind(&account.id)
            .execute(&mut *tx)
            .await?;
            if is_in(&on_it, was) {
                added.push(account.clone());
                // Where names decide, whoever has the old one now would get in with it.
                if !files.by_id() {
                    removed.push(was.clone());
                }
            }
        }
        if added.is_empty() && removed.is_empty() {
            return Ok(tx.commit().await?);
        }
        let operators = change_whitelist(&files, &added, &removed)?;
        tx.commit().await?;
        self.reload_whitelist(id, &files, &removed, &operators)
            .await
    }

    /// Has the game change `list` as Core did in the file. With `online-mode=false` the game takes
    /// the name of someone who never joined for another account, and would write that one.
    async fn tell_list(
        &self,
        id: &str,
        files: &PlayerFiles,
        list: List,
        command: &str,
        name: &str,
        rest: &str,
    ) -> Result<(), ServerError> {
        let Some(command) = about(command, name, rest) else {
            return Ok(());
        };
        if files.makes_ids() {
            let path = files.dir().join(list.json());
            return self.tell_keeping(id, &path, &command).await;
        }
        self.tell_running(id, &command).await?;
        Ok(())
    }

    async fn kick(&self, id: &str, name: &str) -> Result<(), ServerError> {
        if let Some(command) = about("kick", name, KICKED) {
            self.tell_running(id, &command).await?;
        }
        Ok(())
    }

    /// Runs a console command on a server that already read its files. One that has not started
    /// Java yet reads what was written. Answers whether it ran.
    async fn tell_running(
        &self,
        id: &str,
        command: &str,
    ) -> Result<bool, ServerError> {
        match self.command(id, command).await {
            Err(
                ServerError::NotRunning
                | ServerError::Starting
                | ServerError::Installing,
            ) => Ok(false),
            told => told.map(|()| true),
        }
    }
}

/// Writes the whitelist with `added` on it and `removed` off it. Those of `removed` who were
/// operators are none any more, and are answered.
fn change_whitelist(
    files: &PlayerFiles,
    added: &[Account],
    removed: &[Account],
) -> io::Result<Vec<Account>> {
    let is_one_of = |entry: &Entry, accounts: &[Account]| {
        accounts.iter().any(|account| files.is(entry, account))
    };
    let (gone, operators): (Vec<_>, Vec<_>) = files
        .read(List::Ops)?
        .into_iter()
        .partition(|entry| is_one_of(entry, removed));
    let mut entries = files.read(List::Whitelist)?;
    entries
        .retain(|entry| !is_one_of(entry, removed) && !is_one_of(entry, added));
    entries.extend(added.iter().map(Entry::new));
    files.write(List::Whitelist, &entries)?;
    if !gone.is_empty() {
        files.write(List::Ops, &operators)?;
    }
    Ok(gone.iter().map(Entry::account).collect())
}

/// The console command about the player called `name`. Mods write the lists too, so there is none
/// for a name that is no name.
fn about(command: &str, name: &str, rest: &str) -> Option<String> {
    insight::is_name(name)
        .then(|| format!("{command} {name} {rest}").trim_end().to_owned())
}

/// Whether `name` can be a Minecraft account's.
fn is_name(name: &str) -> bool {
    (1..=16).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// Mojang did not answer.
#[derive(Debug)]
pub struct LookupFailed;

/// Whoever joins as `name` a server that does not check who they are.
pub fn unchecked(files: &PlayerFiles, name: &str) -> Option<Account> {
    is_name(name).then(|| {
        let name = files.as_known(name);
        Account {
            id: offline_id(&name),
            name,
        }
    })
}

/// The Minecraft account called `name`, or `None` when nobody is.
pub async fn look_up(name: &str) -> Result<Option<Account>, LookupFailed> {
    #[derive(Deserialize)]
    struct Profile {
        id: uuid::Uuid,
        name: String,
    }
    if !is_name(name) {
        return Ok(None);
    }
    let failed = |error: reqwest::Error| {
        tracing::warn!(%error, "could not look up a Minecraft name");
        LookupFailed
    };
    let response = crate::network::http()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(failed)?
        .get(format!(
            "https://api.minecraftservices.com/minecraft/profile/lookup/name/{name}"
        ))
        .send()
        .await
        .map_err(failed)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let profile: Profile = response
        .error_for_status()
        .map_err(failed)?
        .json()
        .await
        .map_err(failed)?;
    Ok(Some(Account {
        id: profile.id.to_string(),
        name: profile.name,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{daemon::paths::Paths, db};

    fn account(name: &str) -> Account {
        Account {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
        }
    }

    /// Someone with one account, named as it is.
    fn player(name: &str) -> Player {
        Player {
            user_id: name.into(),
            account: account(name),
        }
    }

    async fn server() -> (tempfile::TempDir, std::sync::Arc<Servers>, String) {
        let dir = tempfile::tempdir().unwrap();
        let servers =
            Servers::open_for_test(Paths::new(dir.path()), db::memory().await)
                .await;
        let id = servers.create("A").await.unwrap().id;
        (dir, servers, id)
    }

    async fn allowed(servers: &Servers, id: &str) -> Vec<(String, bool)> {
        servers
            .player_lists(id)
            .await
            .unwrap()
            .allowed
            .into_iter()
            .map(|player| (player.name, player.shared))
            .collect()
    }

    fn on(name: &str, shared: bool) -> (String, bool) {
        (name.to_owned(), shared)
    }

    #[tokio::test]
    async fn the_whitelist_follows_who_the_server_is_shared_with() {
        let (_dir, servers, id) = server().await;
        assert!(servers.player_lists(&id).await.unwrap().whitelist_on);
        let [owner, friend, manual] = ["Owner", "Friend", "Manual"].map(player);

        servers.allow(&id, &manual.account).await.unwrap();
        let everyone = [owner, friend.clone(), manual];
        servers.share_with(&id, &everyone).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Manual", false), on("Owner", true), on("Friend", true)]
        );

        // Taken off by hand, they stay off while it is shared with them.
        servers.disallow(&id, &friend.account.id).await.unwrap();
        servers.share_with(&id, &everyone).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Manual", false), on("Owner", true)]
        );

        // Not shared any more, only those sharing put on it go. Shared again, they are back.
        servers.share_with(&id, &[]).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Manual", false)]);
        servers.share_with(&id, &[friend]).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Manual", false), on("Friend", true)]
        );
    }

    #[tokio::test]
    async fn linking_another_account_lets_nobody_kept_off_back_in() {
        let (_dir, servers, id) = server().await;
        let friend = player("Friend");
        let alt = Player {
            user_id: friend.user_id.clone(),
            account: account("FriendAlt"),
        };
        let both = [friend.clone(), alt.clone()];
        servers
            .share_with(&id, std::slice::from_ref(&friend))
            .await
            .unwrap();

        servers.disallow(&id, &friend.account.id).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert!(allowed(&servers, &id).await.is_empty());
        // Unlinked and linked again, it is still the account that was taken off.
        servers
            .share_with(&id, std::slice::from_ref(&alt))
            .await
            .unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert!(allowed(&servers, &id).await.is_empty());

        // Back on by hand, the rest of theirs follow again.
        servers.allow(&id, &friend.account).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Friend", false), on("FriendAlt", true)]
        );

        // Banned, sharing it with them again lets no account of theirs in.
        servers.ban(&id, &friend.account, None).await.unwrap();
        servers.share_with(&id, &[]).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Friend", false)]);
    }

    #[tokio::test]
    async fn someone_banned_before_it_is_shared_with_them_stays_out() {
        let (_dir, servers, id) = server().await;
        let friend = player("Friend");
        let alt = Player {
            user_id: friend.user_id.clone(),
            account: account("FriendAlt"),
        };
        let both = [friend.clone(), alt.clone()];
        servers.ban(&id, &friend.account, None).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Friend", true)]);

        // Unlinking the banned account does not let the other one in.
        servers.share_with(&id, &[alt]).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Friend", true)]);

        servers.unban(&id, &friend.account.id).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Friend", true), on("FriendAlt", true)]
        );
    }

    #[tokio::test]
    async fn where_nobody_is_checked_the_whitelist_follows_names() {
        let (_dir, servers, id) = server().await;
        properties::patch(
            &servers.paths().server(&id),
            &BTreeMap::from([(
                "online-mode".to_owned(),
                Some("false".to_owned()),
            )]),
        )
        .unwrap();
        let friend = player("Friend");
        let alt = Player {
            user_id: friend.user_id.clone(),
            account: account("FriendAlt"),
        };
        let renamed = Player {
            account: Account {
                name: "Renamed".into(),
                ..friend.account.clone()
            },
            ..friend.clone()
        };
        servers
            .share_with(&id, std::slice::from_ref(&friend))
            .await
            .unwrap();
        servers
            .share_with(&id, &[friend.clone(), alt])
            .await
            .unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Friend", true), on("FriendAlt", true)]
        );
        // A new name gets nobody past their ban.
        servers.ban(&id, &friend.account, None).await.unwrap();
        servers
            .share_with(&id, std::slice::from_ref(&renamed))
            .await
            .unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Friend", true)]);
        servers.unban(&id, &offline_id("Friend")).await.unwrap();
        // Whoever calls themselves by the old name now is someone else.
        servers.share_with(&id, &[renamed]).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Renamed", true)]);

        // Typed in small letters, it is still whom the game saw join, or who is on the list.
        std::fs::write(
            servers.paths().server(&id).join("usercache.json"),
            format!(
                r#"[{{"uuid":"{}","name":"Visitor"}}]"#,
                offline_id("Visitor")
            ),
        )
        .unwrap();
        let files = servers.player_files(&id).await.unwrap();
        assert_eq!(unchecked(&files, "visitor").unwrap().name, "Visitor");
        let typed = unchecked(&files, "renamed").unwrap();
        assert_eq!(typed.name, "Renamed");
        servers.allow(&id, &typed).await.unwrap();
        servers.share_with(&id, &[]).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Renamed", false)]);
    }

    #[tokio::test]
    async fn an_operator_taken_off_is_one_no_more() {
        let (_dir, servers, id) = server().await;
        let dir = servers.paths().server(&id);
        let [friend, other] = ["Friend", "Other"].map(player);
        let entry = |player: &Player| Entry {
            uuid: player.account.id.clone(),
            name: player.account.name.clone(),
            rest: Map::from_iter([("level".to_owned(), Value::from(4))]),
        };
        servers
            .share_with(&id, &[friend.clone(), other.clone()])
            .await
            .unwrap();
        let files = PlayerFiles::open(dir, None).unwrap();
        files
            .write(List::Ops, &[entry(&friend), entry(&other)])
            .unwrap();

        servers
            .share_with(&id, std::slice::from_ref(&other))
            .await
            .unwrap();
        let operators = files.read(List::Ops).unwrap();
        assert_eq!(operators.len(), 1);
        assert_eq!(operators[0].name, "Other");
        assert_eq!(operators[0].rest["level"], 4, "the rest stays as it was");

        servers.disallow(&id, &other.account.id).await.unwrap();
        assert!(files.read(List::Ops).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_ban_is_written_as_minecraft_writes_it_and_lifted() {
        let (_dir, servers, id) = server().await;
        let griefer = account("Griefer");
        servers
            .ban(&id, &griefer, Some("lava\nop Griefer"))
            .await
            .unwrap();
        let file = servers.paths().server(&id).join(List::Bans.json());
        let written: Value =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap())
                .unwrap();
        assert_eq!(written[0]["uuid"], griefer.id);
        assert_eq!(written[0]["expires"], "forever");
        assert_eq!(written[0]["reason"], "lava op Griefer");

        assert_eq!(
            servers.unban(&id, &griefer.id).await.unwrap().as_deref(),
            Some("Griefer")
        );
        assert!(servers.player_lists(&id).await.unwrap().banned.is_empty());
    }
}
