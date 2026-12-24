//! Who may join a server: its `whitelist.json` and `banned-players.json`.
//!
//! The files are the truth. Minecraft reads them at its start and writes them after a console
//! command, so Core changes the file first and then tells a running server. The whitelist follows
//! who the server is shared with ([`Servers::share_players`]): `shared_players` holds them as Core
//! last heard, so each goes on the list once and one taken off by hand stays off. Someone with an
//! account taken off or banned gets no other account on it by linking one.

use std::{
    collections::{BTreeMap, HashSet},
    io,
    path::Path,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{
    Phase, ServerError, Servers,
    launch::{read_server_file, write_server_file},
    properties, server_rows,
};

rsfx::import!({ AllowedPlayer, BannedPlayer, PlayerLists } from "@amberite/contracts/core");
rsfx::import!({ PlayerAccounts } from "@amberite/contracts/backend");

const WHITELIST: &str = "whitelist.json";
const BANS: &str = "banned-players.json";
/// Its operators, whom Minecraft lets in whatever the whitelist says.
const OPS: &str = "ops.json";
const WHITELIST_ON: &str = "white-list";
/// Has Minecraft send away those online who are not on the whitelist.
const ENFORCE: &str = "enforce-whitelist";
/// What Minecraft writes as the reason of a ban without one.
const NO_REASON: &str = "Banned by an operator.";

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

impl Player {
    fn new(user_id: &str, id: String, name: String) -> Self {
        Self {
            user_id: user_id.to_owned(),
            account: Account { id, name },
        }
    }
}

/// An entry of either file. `rest` keeps what only Minecraft uses.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    uuid: String,
    name: String,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

impl Entry {
    fn is(&self, id: &str) -> bool {
        self.uuid.eq_ignore_ascii_case(id)
    }
}

fn read(dir: &Path, file: &str) -> io::Result<Vec<Entry>> {
    match read_server_file(&dir.join(file)) {
        Ok(text) if text.trim().is_empty() => Ok(Vec::new()),
        Ok(text) => Ok(serde_json::from_str(&text)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

fn write(dir: &Path, file: &str, entries: &[Entry]) -> io::Result<()> {
    write_server_file(
        &dir.join(file),
        serde_json::to_string_pretty(entries)?.as_bytes(),
    )
}

/// Turns the whitelist in `server.properties` on or off. Minecraft reads `enforce-whitelist` only
/// at its start, so it stays on for a whitelist turned on later.
pub fn set_whitelist(dir: &Path, on: bool) -> io::Result<()> {
    properties::patch(
        dir,
        &BTreeMap::from([
            (WHITELIST_ON.to_owned(), Some(on.to_string())),
            (ENFORCE.to_owned(), Some(true.to_string())),
        ]),
    )
}

/// Has a new server let in only whom it is told to. A pack only adds files a server lacks, so its
/// own lists let nobody in.
pub fn invite_only(dir: &Path) -> io::Result<()> {
    set_whitelist(dir, true)?;
    write(dir, WHITELIST, &[])?;
    write(dir, OPS, &[])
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
        .filter(|(key, _)| [WHITELIST_ON, ENFORCE].contains(&key.as_str()))
        .map(|(key, value)| (key, Some(value)))
        .collect())
}

impl Servers {
    pub async fn player_lists(
        &self,
        id: &str,
    ) -> Result<PlayerLists, ServerError> {
        let dir = self.paths.server(id);
        let shared: HashSet<String> = sqlx::query_scalar(
            "SELECT minecraft_id FROM shared_players WHERE server_id = ? AND added",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?
        .into_iter()
        .collect();
        Ok(PlayerLists {
            whitelist_on: whitelist_on(&dir)?,
            allowed: read(&dir, WHITELIST)?
                .into_iter()
                .map(|entry| AllowedPlayer {
                    shared: shared.contains(&entry.uuid),
                    id: entry.uuid,
                    name: entry.name,
                })
                .collect(),
            banned: read(&dir, BANS)?
                .into_iter()
                .map(|entry| BannedPlayer {
                    reason: entry
                        .rest
                        .get("reason")
                        .and_then(Value::as_str)
                        .filter(|reason| *reason != NO_REASON)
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
        set_whitelist(&self.paths.server(id), on)?;
        if !on {
            return self.tell_running(id, "whitelist off").await;
        }
        // While it was off, the server was not told who was put on it.
        self.tell_running(id, "whitelist reload").await?;
        self.tell_running(id, "whitelist on").await
    }

    /// Has a running server follow a changed whitelist, on which `operators` lost their rights.
    /// Either command sends away everyone not on the whitelist, in Minecraft 1.21 even while it is
    /// off. A reload can wait until it is on. `deop` cannot: the game writes the operators it
    /// remembers back to the file.
    async fn reload_whitelist(
        &self,
        id: &str,
        operators: &[String],
    ) -> Result<(), ServerError> {
        // Mods write that file too, so its names are not trusted in a command.
        for name in operators.iter().filter(|name| is_name(name)) {
            self.tell_running(id, &format!("deop {name}")).await?;
        }
        if !whitelist_on(&self.paths.server(id))? {
            return Ok(());
        }
        self.tell_running(id, "whitelist reload").await
    }

    /// Puts `account` on the whitelist by hand, so no longer sharing the server keeps it there.
    pub async fn allow(
        &self,
        id: &str,
        account: &Account,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        self.change_whitelist(id, std::slice::from_ref(account), &[])?;
        sqlx::query(
            "UPDATE shared_players SET added = 0 WHERE server_id = ? AND minecraft_id = ?",
        )
        .bind(id)
        .bind(&account.id)
        .execute(&self.db)
        .await?;
        self.reload_whitelist(id, &[]).await
    }

    /// Takes `account` off the whitelist. While the server is shared with them, they stay off.
    /// Their name, when they were on it.
    pub async fn disallow(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let name = read(&self.paths.server(id), WHITELIST)?
            .into_iter()
            .find(|entry| entry.is(account))
            .map(|entry| entry.name);
        let operators =
            self.change_whitelist(id, &[], &[account.to_owned()])?;
        self.reload_whitelist(id, &operators).await?;
        Ok(name)
    }

    pub async fn ban(
        &self,
        id: &str,
        account: &Account,
        reason: Option<&str>,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let dir = self.paths.server(id);
        // A line break would run a second console command.
        let reason = reason
            .map(|reason| reason.replace(char::is_control, " "))
            .map(|reason| reason.trim().to_owned())
            .filter(|reason| !reason.is_empty());
        let mut bans = read(&dir, BANS)?;
        bans.retain(|entry| !entry.is(&account.id));
        bans.push(Entry {
            uuid: account.id.clone(),
            name: account.name.clone(),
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
        });
        write(&dir, BANS, &bans)?;
        let command = match reason {
            Some(reason) => format!("ban {} {reason}", account.name),
            None => format!("ban {}", account.name),
        };
        self.tell_running(id, &command).await
    }

    /// Lifts a ban. The name it was of, when there was one.
    pub async fn unban(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let dir = self.paths.server(id);
        let (lifted, bans): (Vec<_>, Vec<_>) = read(&dir, BANS)?
            .into_iter()
            .partition(|entry| entry.is(account));
        let Some(lifted) = lifted.into_iter().next() else {
            return Ok(None);
        };
        write(&dir, BANS, &bans)?;
        // Mods write this file too, so its names are not trusted in a command.
        if is_name(&lifted.name) {
            self.tell_running(id, &format!("pardon {}", lifted.name))
                .await?;
        }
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
        let known: Vec<(String, String, bool)> = sqlx::query_as(
            "SELECT minecraft_id, user_id, added FROM shared_players WHERE server_id = ?",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        let dir = self.paths.server(id);
        let on_it = read(&dir, WHITELIST)?;
        let bans = read(&dir, BANS)?;
        let is_on_it = |id: &str| on_it.iter().any(|entry| entry.is(id));
        let is_banned = |id: &str| bans.iter().any(|entry| entry.is(id));
        let kept_off = |id: &str| !is_on_it(id) || is_banned(id);
        let users_kept_off: HashSet<&str> = known
            .iter()
            .filter(|(id, _, _)| kept_off(id))
            .map(|(_, user_id, _)| user_id.as_str())
            .collect();
        let users_banned: HashSet<&str> = playing
            .iter()
            .filter(|player| is_banned(&player.account.id))
            .map(|player| player.user_id.as_str())
            .collect();
        // A banned account goes on the list too, where the ban still wins: known from then on, it
        // keeps the user's others off even once unlinked, and lifting the ban lets it in.
        let new: Vec<&Player> = playing
            .iter()
            .filter(|player| {
                let user = player.user_id.as_str();
                !known.iter().any(|(id, _, _)| *id == player.account.id)
                    && !users_kept_off.contains(user)
                    && (is_banned(&player.account.id)
                        || !users_banned.contains(user))
            })
            .collect();
        // An account kept off stays known while its user plays, so linking it again changes nothing.
        let gone: Vec<&(String, String, bool)> = known
            .iter()
            .filter(|(id, user_id, _)| {
                !playing.iter().any(|player| {
                    player.account.id == *id
                        || (kept_off(id) && player.user_id == *user_id)
                })
            })
            .collect();
        if new.is_empty() && gone.is_empty() {
            return Ok(());
        }
        // One already on it was put there by hand, and stays when the sharing ends.
        let added: Vec<Account> = new
            .iter()
            .filter(|player| !is_on_it(&player.account.id))
            .map(|player| player.account.clone())
            .collect();
        let removed: Vec<String> = gone
            .iter()
            .filter(|(_, _, added)| *added)
            .map(|(id, _, _)| id.clone())
            .collect();
        let mut tx = crate::db::write(&self.db).await?;
        for player in new {
            sqlx::query(
                "INSERT OR IGNORE INTO shared_players VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(&player.account.id)
            .bind(&player.user_id)
            .bind(added.contains(&player.account))
            .execute(&mut *tx)
            .await?;
        }
        for (account, _, _) in gone {
            sqlx::query(
                "DELETE FROM shared_players WHERE server_id = ? AND minecraft_id = ?",
            )
            .bind(id)
            .bind(account)
            .execute(&mut *tx)
            .await?;
        }
        let operators = self.change_whitelist(id, &added, &removed)?;
        tx.commit().await?;
        self.reload_whitelist(id, &operators).await
    }

    /// Writes the whitelist with `added` on it and `removed` off it. Those of `removed` who were
    /// operators are none any more, and are named.
    fn change_whitelist(
        &self,
        id: &str,
        added: &[Account],
        removed: &[String],
    ) -> Result<Vec<String>, ServerError> {
        let dir = self.paths.server(id);
        let is_removed = |entry: &Entry| removed.iter().any(|id| entry.is(id));
        let (gone, operators): (Vec<_>, Vec<_>) =
            read(&dir, OPS)?.into_iter().partition(is_removed);
        let mut entries = read(&dir, WHITELIST)?;
        entries.retain(|entry| {
            !is_removed(entry)
                && !added.iter().any(|account| entry.is(&account.id))
        });
        entries.extend(added.iter().map(|account| Entry {
            uuid: account.id.clone(),
            name: account.name.clone(),
            rest: Map::new(),
        }));
        write(&dir, WHITELIST, &entries)?;
        if !gone.is_empty() {
            write(&dir, OPS, &operators)?;
        }
        Ok(gone.into_iter().map(|entry| entry.name).collect())
    }

    /// Runs a console command on a server that already read its files. One that has not started
    /// Java yet reads what was written.
    async fn tell_running(
        &self,
        id: &str,
        command: &str,
    ) -> Result<(), ServerError> {
        match self.command(id, command).await {
            Err(
                ServerError::NotRunning
                | ServerError::Starting
                | ServerError::Installing,
            ) => Ok(()),
            told => told,
        }
    }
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
        write(&dir, OPS, &[entry(&friend), entry(&other)]).unwrap();

        servers
            .share_with(&id, std::slice::from_ref(&other))
            .await
            .unwrap();
        let operators = read(&dir, OPS).unwrap();
        assert_eq!(operators.len(), 1);
        assert_eq!(operators[0].name, "Other");
        assert_eq!(operators[0].rest["level"], 4, "the rest stays as it was");

        servers.disallow(&id, &other.account.id).await.unwrap();
        assert!(read(&dir, OPS).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_ban_is_written_as_minecraft_writes_it_and_lifted() {
        let (_dir, servers, id) = server().await;
        let griefer = account("Griefer");
        servers
            .ban(&id, &griefer, Some("lava\nop Griefer"))
            .await
            .unwrap();
        let file = servers.paths().server(&id).join(BANS);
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
