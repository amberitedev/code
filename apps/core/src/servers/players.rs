//! Who may join a server: its whitelist and its bans.
//!
//! The files are the truth ([`PlayerFiles`]), and are not to say what a running game does not know.
//! The game reads them at its start and works from memory after that:
//!
//! - It can read the whitelist again, so Core writes that file and has the game read it. By name, as
//!   `whitelist add` goes, a player renamed since would be missed, or a stranger let in.
//! - Only its own commands change its bans and operators. It writes their files itself, and Core
//!   looks there whether it did. It cannot read them again, so it does not know what someone else
//!   writes there until its next start.
//!
//! What someone asks for in the App happens or fails, and then the files are as they were. A game that
//! hung may still ban someone or make them an operator after that. So Core remembers what it told the
//! game until it knows whether that happened, and takes it back ([`Servers::take_back`]). Nobody is
//! made an operator again or banned again: a `deop` or `pardon` that comes late is what was asked for.
//!
//! What sharing asks for has to happen, so Core tries until it did ([`Servers::share_players`]). And
//! Core keeps looking whether a running game has read the whitelist ([`Servers::check_players`]).
//!
//! The whitelist follows who the server is shared with: `shared_players` holds them as Core last
//! heard, so each goes on the list once and one taken off by hand stays off. Someone with an account
//! taken off or banned gets no other account on it by linking one.

use std::{
    collections::{BTreeMap, HashSet},
    io,
    path::Path,
    time::{Duration, Instant},
};

use copal_run::RemoteError;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::{
    Phase, ServerError, Servers,
    launch::{read_server_file, write_server_file},
    platform,
    player_files::{Entry, List, PlayerFiles, offline_id},
    properties, server_rows,
};

rsfx::import!({
    AllowedPlayer, BannedPlayer, PlayerLists
} from "@amberite/contracts/core");
rsfx::import!({ PlayerAccounts } from "@amberite/contracts/backend");

const WHITELIST_ON: &str = "white-list";
/// The level Minecraft gives an operator when `server.properties` does not say.
const OPERATOR_LEVEL: u8 = 4;
/// What Minecraft writes as the reason of a ban without one.
const NO_REASON: &str = "Banned by an operator.";
const KICKED: &str = "You are not on this server's whitelist.";
/// How often an open Access tab looks for changes the game made itself.
const LOOK_EVERY: Duration = Duration::from_secs(2);
/// How long the game may take to do what it is told.
const ANSWERS_WITHIN: Duration = Duration::from_secs(10);
/// How long the game may take to save a file.
const SAVED_WITHIN: Duration = Duration::from_secs(10);
/// How often Core looks whether the game saved it.
const LOOK_AGAIN: Duration = Duration::from_millis(100);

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

/// Who changes a server's lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Game {
    /// Core does: the game reads them at its next start.
    Off,
    /// Nobody can tell whether the game has read them yet.
    Loading,
    /// The game does.
    On,
}

/// A change of who is banned or an operator: `command` about `account` makes `list` be `after`.
struct Change<'a> {
    list: List,
    command: &'static str,
    account: &'a Account,
    /// What the command says after the name.
    rest: &'a str,
    after: Vec<Entry>,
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

fn is_set(dir: &Path, property: &str) -> io::Result<bool> {
    Ok(properties::read(dir)?
        .get(property)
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
        self.take_back_from_files(id, &files).await?;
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
        let bans = files.read(List::Bans)?;
        let operators = files.read(List::Ops)?;
        let mut allowed = files.read(List::Whitelist)?;
        for operator in &operators {
            if !allowed
                .iter()
                .any(|entry| files.is(entry, &operator.account()))
            {
                allowed.push(operator.clone());
            }
        }
        Ok(PlayerLists {
            whitelist_on: is_set(files.dir(), WHITELIST_ON)?,
            allowed: allowed
                .into_iter()
                .map(|entry| AllowedPlayer {
                    operator: operators
                        .iter()
                        .any(|operator| files.is(&entry, &operator.account())),
                    shared: known
                        .iter()
                        .any(|known| files.is(&entry, &known.player.account)),
                    id: entry.uuid,
                    name: entry.name,
                })
                .collect(),
            banned: bans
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
        if self.game(id) == Game::Loading {
            return Err(ServerError::Starting);
        }
        let dir = self.paths.server(id);
        let was_on = is_set(&dir, WHITELIST_ON)?;
        set_whitelist(&dir, on)?;
        let followed = async {
            let files = self.player_files(id).await?;
            if self.game(id) != Game::On {
                return Ok(files);
            }
            if on {
                // While it was off, the game may not have been told who was put on it.
                self.follow_whitelist(id, &files).await?;
            }
            let command = if on { "whitelist on" } else { "whitelist off" };
            let saved = self
                .tell_keeping(id, &dir.join("server.properties"), command)
                .await?;
            // It saves nothing when it was so already.
            if saved || on == was_on {
                Ok(files)
            } else {
                Err(ServerError::Unconfirmed)
            }
        }
        .await;
        let followed = match followed {
            Ok(files) => {
                if on {
                    match self.strangers(id, &files) {
                        Ok(strangers) => self.send_away(id, &strangers),
                        Err(error) => {
                            tracing::warn!(server = %id, %error, "could not tell who is to leave");
                        }
                    }
                }
                self.follow_whitelist_in_time(id, &files).await;
                Ok(())
            }
            Err(error) => {
                set_whitelist(&dir, was_on)?;
                // For one that comes late, as from a game that hung.
                if on != was_on && self.game(id) == Game::On {
                    let command = if was_on {
                        "whitelist on"
                    } else {
                        "whitelist off"
                    };
                    let properties = dir.join("server.properties");
                    if let Err(error) =
                        self.tell_keeping(id, &properties, command).await
                    {
                        tracing::warn!(server = %id, %error, "could not take the whitelist's switch back");
                    }
                }
                Err(error)
            }
        };
        self.players_changed(id);
        followed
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
    /// back what Core wrote: the settings saved since the game's start. Whether the game wrote it, or
    /// stopped and reads it at its next start.
    async fn tell_keeping(
        &self,
        id: &str,
        path: &Path,
        command: &str,
    ) -> Result<bool, ServerError> {
        let written = || path.metadata().and_then(|meta| meta.modified());
        let ours = read_server_file(path)?;
        let before = written()?;
        let Some(answer) = self.tell_running(id, command).await? else {
            return Ok(true);
        };
        // It answers once it has written. Two writes can come so close that the file has the same
        // time after both.
        let saved = written()? != before || read_server_file(path)? != ours;
        if saved {
            write_server_file(path, ours.as_bytes())?;
        } else {
            tracing::info!(server = %id, command, answer, "the game saved nothing");
        }
        Ok(saved)
    }

    /// Who changes the lists now. The lists are to be locked: a server that starts takes them as
    /// they are once it has the lock.
    fn game(&self, id: &str) -> Game {
        match self.phase(id) {
            None | Some(Phase::Installing | Phase::Stopping) => Game::Off,
            Some(Phase::Running)
                if self.insight(id).is_some_and(|insight| insight.ready) =>
            {
                Game::On
            }
            Some(Phase::Starting | Phase::Running) => Game::Loading,
        }
    }

    /// Has a running game read the whitelist when it last read another, also while the whitelist is
    /// off: its own commands write the list as it knows it. While it is on, sends away those Core
    /// took off. One that is loading reads it once it is up ([`Servers::check_players`]).
    async fn follow_whitelist(
        &self,
        id: &str,
        files: &PlayerFiles,
    ) -> Result<(), ServerError> {
        if !is_set(files.dir(), WHITELIST_ON)? {
            self.sent_away(id);
            // Then reading it sends people away, even while it is off.
            if is_set(files.dir(), "enforce-whitelist")? {
                return Ok(());
            }
        }
        if self.game(id) != Game::On {
            return Ok(());
        }
        let entries = files.read(List::Whitelist)?;
        if self.game_read(id).as_ref() != Some(&entries) {
            self.set_game_read(id, None);
            self.tell_running(id, "whitelist reload").await?;
            self.set_game_read(id, Some(entries.clone()));
        }
        for account in self.to_send_away(id) {
            if !entries.iter().any(|entry| files.is(entry, &account)) {
                self.kick(id, &files.name_now(&account)).await?;
            }
        }
        self.sent_away(id);
        Ok(())
    }

    /// [`Servers::follow_whitelist`] for what is not undone when the game cannot be told now:
    /// [`Servers::check_players`] tries again.
    async fn follow_whitelist_in_time(&self, id: &str, files: &PlayerFiles) {
        if let Err(error) = self.follow_whitelist(id, files).await {
            tracing::warn!(server = %id, %error, "the game has not read its whitelist yet");
        }
    }

    /// Has a running game read a whitelist it does not know: changed while it started, while Core
    /// could not reach it or was not running itself, or in the file by hand.
    pub(super) async fn check_players(&self, id: &str) {
        // Whoever changes the lists now also tells the game.
        let Ok(_lists) = self.lists.try_lock() else {
            return;
        };
        let checked = async {
            let files = self.player_files(id).await?;
            // One that fails does not keep the other from being done.
            let taken_back = self.take_back(id, &files).await;
            self.follow_whitelist(id, &files).await?;
            taken_back
        };
        if let Err(error) = checked.await {
            tracing::debug!(server = %id, %error, "the game does not have its lists as they are to be yet");
        }
    }

    /// The lists of a server, to change them. Fails while the game may still do what it was to do
    /// before.
    async fn files_to_change(
        &self,
        id: &str,
    ) -> Result<PlayerFiles, ServerError> {
        let files = self.player_files(id).await?;
        self.take_back(id, &files).await?;
        Ok(files)
    }

    /// Takes back every ban and operator Core said did not happen: in the game, or in its files once
    /// it has ended.
    async fn take_back(
        &self,
        id: &str,
        files: &PlayerFiles,
    ) -> Result<(), ServerError> {
        let unconfirmed = self.unconfirmed(id).await?;
        if unconfirmed.is_empty() {
            return Ok(());
        }
        match self.game(id) {
            Game::Loading => Err(ServerError::Starting),
            // It may do it in its last moments.
            Game::Off if self.phase(id) == Some(Phase::Stopping) => {
                Err(ServerError::Unconfirmed)
            }
            Game::Off => self.take_back_from_files(id, files).await,
            Game::On => {
                for (list, account) in unconfirmed {
                    self.take_back_from_game(id, files, list, &account).await?;
                }
                Ok(())
            }
        }
    }

    /// Runs a command the owner gives. For the player it names, that decides: Core no longer takes back
    /// what the game does to them too late.
    pub async fn owner_command(
        &self,
        id: &str,
        command: &str,
    ) -> Result<String, ServerError> {
        let mut words = command.trim_start_matches('/').split_whitespace();
        let on = match words.next() {
            Some("ban" | "minecraft:ban" | "pardon" | "minecraft:pardon") => {
                Some(List::Bans)
            }
            Some("op" | "minecraft:op" | "deop" | "minecraft:deop") => {
                Some(List::Ops)
            }
            _ => None,
        };
        let name = words.next().unwrap_or_default();
        let mut decided = self.unconfirmed(id).await?;
        decided.retain(|(list, account)| {
            Some(*list) == on && account.name.eq_ignore_ascii_case(name)
        });
        if decided.is_empty() {
            return self.command(id, command, None).await;
        }
        // Core may be taking it back right now, and would undo this too.
        let _lists = self.lists.lock().await;
        let answer = match self.command(id, command, Some(ANSWERS_WITHIN)).await
        {
            // A frozen game does it once it goes on.
            Err(ServerError::Minecraft(RemoteError::TimedOut)) => String::new(),
            answer => answer?,
        };
        for (list, account) in &decided {
            self.settled(id, *list, account).await?;
        }
        Ok(answer)
    }

    async fn take_back_from_game(
        &self,
        id: &str,
        files: &PlayerFiles,
        list: List,
        account: &Account,
    ) -> Result<(), ServerError> {
        let command = match list {
            List::Ops => "deop",
            List::Bans | List::Whitelist => "pardon",
        };
        // It does what it is told in order: with this answered, nothing comes any more.
        if let Some(command) = about(command, &account.name, "")
            && self.tell_running(id, &command).await?.is_none()
        {
            return Err(ServerError::Unconfirmed);
        }
        if files.read(list)?.iter().any(|entry| {
            files.is(entry, account) || entry.is_called(&account.name)
        }) {
            return Err(ServerError::Unconfirmed);
        }
        self.settled(id, list, account).await
    }

    /// [`Servers::take_back`] when no game runs.
    async fn take_back_from_files(
        &self,
        id: &str,
        files: &PlayerFiles,
    ) -> Result<(), ServerError> {
        for (list, account) in self.unconfirmed(id).await? {
            let mut entries = files.read(list)?;
            entries.retain(|entry| {
                !files.is(entry, &account) && !entry.is_called(&account.name)
            });
            files.write(list, &entries)?;
            self.settled(id, list, &account).await?;
        }
        Ok(())
    }

    /// Whom the game was told to put on a list without Core knowing whether it did.
    async fn unconfirmed(
        &self,
        id: &str,
    ) -> sqlx::Result<Vec<(List, Account)>> {
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT file, minecraft_id, name FROM unconfirmed WHERE server_id = ?",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        Ok(rows
            .into_iter()
            .filter_map(|(file, id, name)| {
                let list =
                    List::ALL.into_iter().find(|list| list.json() == file)?;
                Some((list, Account { id, name }))
            })
            .collect())
    }

    /// Whether the game put `account` on `list` is known.
    async fn settled(
        &self,
        id: &str,
        list: List,
        account: &Account,
    ) -> Result<(), ServerError> {
        sqlx::query(
            "DELETE FROM unconfirmed WHERE server_id = ? AND file = ? AND minecraft_id = ?",
        )
        .bind(id)
        .bind(list.json())
        .bind(&account.id)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// Everyone online who is not on the whitelist. Core sends them away, since Minecraft before 1.13
    /// cannot, and with `enforce-whitelist` later versions also do it while it is off.
    fn strangers(
        &self,
        id: &str,
        files: &PlayerFiles,
    ) -> io::Result<Vec<Account>> {
        let Some(insight) = self.insight(id) else {
            return Ok(Vec::new());
        };
        let mut may_stay = files.read(List::Whitelist)?;
        may_stay.extend(files.read(List::Ops)?);
        // By id: someone may be on the list under the name they had before.
        let strangers = insight.players.into_iter().filter_map(|name| {
            let player = files.joined_as(&name);
            let may_stay = may_stay.iter().any(|entry| match &player {
                Some(player) => files.is(entry, player),
                None if files.makes_ids() => entry.name == name,
                None => entry.is_called(&name),
            });
            (!may_stay).then(|| {
                player.unwrap_or(Account {
                    id: String::new(),
                    name,
                })
            })
        });
        Ok(strangers.collect())
    }

    /// Puts `account` on the whitelist. Someone sharing had put on it goes off again when it ends.
    pub async fn allow(
        &self,
        id: &str,
        account: &Account,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.player_files(id).await?;
        self.change_whitelist(id, &files, std::slice::from_ref(account), &[])
            .await
    }

    /// Takes `account` off the whitelist, and its rights as an operator. While the server is shared
    /// with them, they stay off. Their name, when they could join.
    pub async fn disallow(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.files_to_change(id).await?;
        let mut entries = files.read(List::Whitelist)?;
        entries.extend(files.read(List::Ops)?);
        let Some(entry) =
            entries.into_iter().find(|entry| entry.has_id(account))
        else {
            return Ok(None);
        };
        let removed = [entry.account()];
        if self.take_rights(id, &files, &removed[0]).await? {
            // Half done, it is not undone but finished, by the next check if not now.
            self.write_whitelist(id, &files, &[], &removed)?;
            self.whitelist_changed(id, &files, &removed).await;
        } else {
            self.change_whitelist(id, &files, &[], &removed).await?;
        }
        Ok(Some(entry.name))
    }

    /// Changes the whitelist and has a running game follow. When it cannot, nothing changed.
    async fn change_whitelist(
        &self,
        id: &str,
        files: &PlayerFiles,
        added: &[Account],
        removed: &[Account],
    ) -> Result<(), ServerError> {
        let before = files.read(List::Whitelist)?;
        self.write_whitelist(id, files, added, removed)?;
        self.send_away(id, removed);
        let followed = self.follow_whitelist(id, files).await;
        if followed.is_err() {
            self.may_stay(id, removed);
            files.write(List::Whitelist, &before)?;
        }
        self.players_changed(id);
        followed
    }

    /// Writes the whitelist with `added` on it and `removed` off it, for a running game to read.
    fn write_whitelist(
        &self,
        id: &str,
        files: &PlayerFiles,
        added: &[Account],
        removed: &[Account],
    ) -> io::Result<()> {
        let is_one_of = |entry: &Entry, accounts: &[Account]| {
            accounts.iter().any(|account| files.is(entry, account))
        };
        let mut entries = files.read(List::Whitelist)?;
        entries.retain(|entry| {
            !is_one_of(entry, removed) && !is_one_of(entry, added)
        });
        entries.extend(added.iter().map(Entry::new));
        files.write(List::Whitelist, &entries)?;
        // Its own commands may have changed what it knows since it read the list.
        self.set_game_read(id, None);
        Ok(())
    }

    /// Has a running game follow a whitelist that stays as it was written: when the game cannot be
    /// told now, [`Servers::check_players`] tries again.
    async fn whitelist_changed(
        &self,
        id: &str,
        files: &PlayerFiles,
        removed: &[Account],
    ) {
        self.send_away(id, removed);
        self.players_changed(id);
        self.follow_whitelist_in_time(id, files).await;
    }

    /// Whether `account` was an operator, and no longer is.
    async fn take_rights(
        &self,
        id: &str,
        files: &PlayerFiles,
        account: &Account,
    ) -> Result<bool, ServerError> {
        let operators = files.read(List::Ops)?;
        let rest: Vec<Entry> = operators
            .iter()
            .filter(|entry| !files.is(entry, account))
            .cloned()
            .collect();
        if rest.len() == operators.len() {
            return Ok(false);
        }
        self.change_list(
            id,
            files,
            Change {
                list: List::Ops,
                command: "deop",
                account,
                rest: "",
                after: rest,
            },
        )
        .await
        .map(|()| true)
    }

    /// Makes someone who may join an operator, or one no more. Their name, when that changed.
    pub async fn set_operator(
        &self,
        id: &str,
        account: &str,
        on: bool,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.files_to_change(id).await?;
        let mut operators = files.read(List::Ops)?;
        let whitelist = files.read(List::Whitelist)?;
        let Some(account) = whitelist
            .iter()
            .chain(&operators)
            .find(|entry| entry.has_id(account))
            .map(Entry::account)
        else {
            return Ok(None);
        };
        let is_in =
            |list: &[Entry]| list.iter().any(|entry| files.is(entry, &account));
        if is_in(&operators) == on {
            return Ok(None);
        }
        if on {
            let level = properties::read(files.dir())?
                .get("op-permission-level")
                .and_then(|level| level.parse().ok())
                .unwrap_or(OPERATOR_LEVEL);
            operators.push(Entry {
                rest: Map::from_iter([
                    ("level".to_owned(), Value::from(level)),
                    ("bypassesPlayerLimit".to_owned(), Value::from(false)),
                ]),
                ..Entry::new(&account)
            });
            self.change_list(
                id,
                &files,
                Change {
                    list: List::Ops,
                    command: "op",
                    account: &account,
                    rest: "",
                    after: operators,
                },
            )
            .await?;
        } else {
            self.take_rights(id, &files, &account).await?;
            // Being an operator may be all that let them in.
            if !is_in(&whitelist) {
                let account = std::slice::from_ref(&account);
                self.write_whitelist(id, &files, account, &[])?;
                self.whitelist_changed(id, &files, &[]).await;
            }
        }
        Ok(Some(account.name))
    }

    pub async fn ban(
        &self,
        id: &str,
        account: &Account,
        reason: Option<&str>,
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.files_to_change(id).await?;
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
        let reason = reason.unwrap_or_default();
        self.change_list(
            id,
            &files,
            Change {
                list: List::Bans,
                command: "ban",
                account,
                rest: &reason,
                after: bans,
            },
        )
        .await
    }

    /// Lifts a ban. The name it was of, when there was one.
    pub async fn unban(
        &self,
        id: &str,
        account: &str,
    ) -> Result<Option<String>, ServerError> {
        let _lists = self.lists.lock().await;
        let files = self.files_to_change(id).await?;
        let mut bans = files.read(List::Bans)?;
        let Some(at) = bans.iter().position(|entry| entry.has_id(account))
        else {
            return Ok(None);
        };
        let lifted = bans.remove(at);
        self.change_list(
            id,
            &files,
            Change {
                list: List::Bans,
                command: "pardon",
                account: &lifted.account(),
                rest: "",
                after: bans,
            },
        )
        .await?;
        Ok(Some(lifted.name))
    }

    /// Has every server's whitelist follow who may play on it: the owner everywhere, and those a
    /// server is shared with there. False when something is left to do, such as on a server that
    /// is starting: it is to be called again until it is not.
    pub async fn share_players(&self, accounts: &PlayerAccounts) -> bool {
        let mut servers: BTreeMap<String, Vec<Player>> = BTreeMap::new();
        for player in &accounts.players {
            servers.entry(player.server_id.clone()).or_default().extend(
                player.accounts.iter().map(|account| {
                    Player::new(
                        &player.user_id,
                        account.id.clone(),
                        account.name.clone(),
                    )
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
            Ok((None, _)) => return true,
            Err(error) => {
                tracing::warn!(%error, "could not read the servers to share");
                return false;
            }
        };
        let owner: Vec<Player> = accounts
            .owner
            .iter()
            .map(|account| {
                Player::new(&owner, account.id.clone(), account.name.clone())
            })
            .collect();
        let mut done = true;
        for id in ids {
            let mut playing = owner.clone();
            playing.extend(servers.remove(&id).unwrap_or_default());
            match self.share_with(&id, &playing).await {
                Ok(()) => {}
                Err(ServerError::Starting) => done = false,
                Err(error) => {
                    tracing::warn!(server = %id, %error, "could not update a server's whitelist");
                    done = false;
                }
            }
        }
        done
    }

    /// Adds those of `playing` who are new since the last time, and takes off those sharing put on
    /// who are no longer among them. One the game keeps as an operator stays known, and on the
    /// whitelist, until it does not: that would let them in anyway.
    async fn share_with(
        &self,
        id: &str,
        playing: &[Player],
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let mut known = self.known_players(id).await?;
        let files = self.files_to_change(id).await?;
        let on_it = files.read(List::Whitelist)?;
        let bans = files.read(List::Bans)?;
        let is_in = |list: &[Entry], account: &Account| {
            list.iter().any(|entry| files.is(entry, account))
        };
        let kept_off = |player: &Player| {
            !is_in(&on_it, &player.account) || is_in(&bans, &player.account)
        };
        // One kept off stays with whoever had it then, or passing it on would let them back in.
        let mut moved: Vec<&Player> = Vec::new();
        for Known { player: was, .. } in &mut known {
            if let Some(now) = playing.iter().find(|player| {
                player.account.id == was.account.id
                    && player.user_id != was.user_id
            }) && !kept_off(was)
            {
                was.user_id.clone_from(&now.user_id);
                moved.push(now);
            }
        }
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
        let mut gone: Vec<&Known> = known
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
        let mut removed: Vec<Account> = Vec::new();
        let mut kept = Ok(());
        let mut kept_ids = HashSet::new();
        for Known { player, added } in &gone {
            if !added {
                continue;
            }
            match self.take_rights(id, &files, &player.account).await {
                Ok(_) => removed.push(player.account.clone()),
                Err(error) => {
                    kept_ids.insert(player.account.id.as_str());
                    kept = Err(error);
                }
            }
        }
        gone.retain(|gone| !kept_ids.contains(gone.player.account.id.as_str()));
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
        for Player { user_id, account } in moved {
            sqlx::query(
                "UPDATE shared_players SET user_id = ? WHERE server_id = ? AND minecraft_id = ?",
            )
            .bind(user_id)
            .bind(id)
            .bind(&account.id)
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
        if !added.is_empty() || !removed.is_empty() {
            self.write_whitelist(id, &files, &added, &removed)?;
        }
        tx.commit().await?;
        self.whitelist_changed(id, &files, &removed).await;
        kept
    }

    /// Has `change` happen in its file, and in a running game. When the game does not do it, nothing
    /// changed.
    async fn change_list(
        &self,
        id: &str,
        files: &PlayerFiles,
        change: Change<'_>,
    ) -> Result<(), ServerError> {
        let changed = match self.game(id) {
            Game::Off => {
                files.write(change.list, &change.after).map_err(Into::into)
            }
            Game::Loading => Err(ServerError::Starting),
            Game::On => self.have_game_change(id, files, &change).await,
        };
        self.players_changed(id);
        changed
    }

    /// Has the game do `change`, and waits until its file says that it did.
    async fn have_game_change(
        &self,
        id: &str,
        files: &PlayerFiles,
        change: &Change<'_>,
    ) -> Result<(), ServerError> {
        let Change {
            list,
            account,
            after,
            ..
        } = change;
        if self.is_frozen(id) {
            return Err(ServerError::Unconfirmed);
        }
        // Someone who never joined a server with `online-mode=false` it takes for the Minecraft
        // account of that name, and bans that one.
        let added = after.iter().any(|entry| files.is(entry, account));
        let its_id = files.id_of(account);
        let is_done = |entries: &[Entry]| {
            let mut theirs =
                entries.iter().filter(|entry| files.is(entry, account));
            if added {
                theirs.any(|entry| files.by_name() || entry.has_id(&its_id))
            } else {
                theirs.next().is_none()
            }
        };
        let before = files.read(*list)?;
        let listed = before.iter().find(|entry| files.is(entry, account));
        let name = match listed {
            // It looks for the name in the list, which may be an old one.
            Some(entry) if !added && files.finds_by_listed_name() => {
                entry.name.clone()
            }
            _ => name_in_game(files, account).await?,
        };
        let Some(command) = about(change.command, &name, change.rest) else {
            return Err(ServerError::Unconfirmed);
        };
        let account = Account {
            id: account.id.clone(),
            name,
        };
        let is_new = added
            && !before.iter().any(|entry| {
                files.is(entry, &account) || entry.is_called(&account.name)
            });
        if is_new {
            // First, so a Core that stops meanwhile still knows.
            sqlx::query(
                "INSERT OR REPLACE INTO unconfirmed VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(list.json())
            .bind(&account.id)
            .bind(&account.name)
            .execute(&self.db)
            .await?;
        }
        let told = self.tell_running(id, &command).await;
        if let Ok(None) = told {
            // It stopped meanwhile.
            files.write(*list, after)?;
            return self.settled(id, *list, &account).await;
        }
        // Minecraft answers once it has saved. A plugin may do that later.
        let deadline = Instant::now() + SAVED_WITHIN;
        while told.is_ok() && Instant::now() < deadline {
            if is_done(&files.read(*list)?) {
                // It wrote names alone, and Core knows whose they are.
                if files.by_name() {
                    files.write(*list, after)?;
                }
                return self.settled(id, *list, &account).await;
            }
            rsfx::clock::sleep(LOOK_AGAIN).await;
        }
        if let Ok(Some(answer)) = told {
            tracing::warn!(server = %id, command, answer, "the game did not do it");
        }
        // It may have put another account on the list. What cannot be taken back now is later.
        if is_new {
            self.take_back_from_game(id, files, *list, &account).await?;
        }
        Err(ServerError::Unconfirmed)
    }

    async fn kick(&self, id: &str, name: &str) -> Result<(), ServerError> {
        if let Some(command) = about("kick", name, KICKED) {
            self.tell_running(id, &command).await?;
        }
        Ok(())
    }

    /// A frozen game does what it is told once it goes on, which may be never.
    fn is_frozen(&self, id: &str) -> bool {
        self.insight(id).is_some_and(|insight| insight.frozen)
    }

    /// Runs a console command on a server that already read its files. One that has not started
    /// Java yet reads what was written, and gives no answer.
    async fn tell_running(
        &self,
        id: &str,
        command: &str,
    ) -> Result<Option<String>, ServerError> {
        if self.is_frozen(id) {
            return Err(ServerError::Unconfirmed);
        }
        if self.phase(id) == Some(Phase::Stopping) {
            return Ok(None);
        }
        match self.command(id, command, Some(ANSWERS_WITHIN)).await {
            // It has read its files, and Core has lost it for a moment.
            Err(ServerError::Starting) if self.game(id) == Game::On => {
                Err(ServerError::Unconfirmed)
            }
            Err(ServerError::CannotTell) => Err(ServerError::Unconfirmed),
            Err(
                ServerError::NotRunning
                | ServerError::Starting
                | ServerError::Installing,
            ) => Ok(None),
            Err(ServerError::Minecraft(error)) => {
                tracing::warn!(server = %id, %error, "could not tell the game");
                Err(ServerError::Unconfirmed)
            }
            told => told.map(Some),
        }
    }
}

/// The console command about the player called `name`. Mods write the lists too, so there is none
/// for a name that is no name.
fn about(command: &str, name: &str, rest: &str) -> Option<String> {
    // Geyser puts a dot before the names of Bedrock players.
    is_name(name.strip_prefix('.').unwrap_or(name))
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
    if !is_name(name) {
        return Ok(None);
    }
    profile(&format!("name/{name}")).await
}

/// The name by which the game finds `account`. On a server that knows accounts by their own id, an
/// old one may be a stranger's by now, so Mojang says what it is.
async fn name_in_game(
    files: &PlayerFiles,
    account: &Account,
) -> Result<String, ServerError> {
    let joined = files.joined_name(account);
    if files.by_id()
        && !account.is_bedrock()
        && let Ok(id) = uuid::Uuid::parse_str(&account.id)
    {
        match profile(&id.simple().to_string()).await {
            Ok(Some(now)) => return Ok(now.name),
            Ok(None) | Err(LookupFailed) => {
                return joined.ok_or(ServerError::Unconfirmed);
            }
        }
    }
    Ok(joined.unwrap_or_else(|| account.name.clone()))
}

/// The Minecraft account Mojang has at `path`.
async fn profile(path: &str) -> Result<Option<Account>, LookupFailed> {
    #[derive(Deserialize)]
    struct Profile {
        id: uuid::Uuid,
        name: String,
    }
    let failed = |error: reqwest::Error| {
        tracing::warn!(%error, "could not look up a Minecraft account");
        LookupFailed
    };
    let response = crate::network::http()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(failed)?
        .get(format!(
            "https://api.minecraftservices.com/minecraft/profile/lookup/{path}"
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
    use std::sync::atomic::Ordering;

    use super::*;
    use crate::{daemon::paths::Paths, db, servers::watch::Minecraft};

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

    /// Who may join, and whether sharing put them on the whitelist.
    async fn allowed(servers: &Servers, id: &str) -> Vec<(String, bool)> {
        let files = servers.player_files(id).await.unwrap();
        let known = servers.known_players(id).await.unwrap();
        let lists = servers.player_lists(id).await.unwrap();
        let shared = |player: &AllowedPlayer| {
            let entry = Entry::new(&Account {
                id: player.id.clone(),
                name: player.name.clone(),
            });
            known.iter().any(|known| {
                known.added && files.is(&entry, &known.player.account)
            })
        };
        lists
            .allowed
            .into_iter()
            .map(|player| (player.name.clone(), shared(&player)))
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
            [on("Friend", true), on("FriendAlt", true)]
        );

        // Banned, sharing it with them again lets no account of theirs in.
        servers.ban(&id, &friend.account, None).await.unwrap();
        servers.share_with(&id, &[]).await.unwrap();
        servers.share_with(&id, &both).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Friend", true)]);
    }

    #[tokio::test]
    async fn a_ban_keeps_off_whoever_has_the_account_then() {
        let (_dir, servers, id) = server().await;
        let [first, second, alt] = ["First", "Second", "Alt"].map(player);
        let moved = Player {
            user_id: second.user_id.clone(),
            account: first.account.clone(),
        };
        let alt = Player {
            user_id: second.user_id,
            ..alt
        };
        servers
            .share_with(&id, std::slice::from_ref(&first))
            .await
            .unwrap();
        servers
            .share_with(&id, std::slice::from_ref(&moved))
            .await
            .unwrap();
        servers.ban(&id, &moved.account, None).await.unwrap();

        // Unlinked, it still keeps their other account off.
        servers.share_with(&id, &[alt]).await.unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("First", true)]);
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
        assert_eq!(allowed(&servers, &id).await, [on("Renamed", true)]);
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

        // Off the whitelist, an operator can still join, and also once they are none.
        files.write(List::Whitelist, &[]).unwrap();
        assert_eq!(allowed(&servers, &id).await, [on("Other", true)]);
        let other_id = &other.account.id;
        servers.set_operator(&id, other_id, false).await.unwrap();
        assert!(files.read(List::Ops).unwrap().is_empty());
        assert_eq!(allowed(&servers, &id).await, [on("Other", true)]);

        properties::patch(
            files.dir(),
            &BTreeMap::from([(
                "op-permission-level".to_owned(),
                Some("2".to_owned()),
            )]),
        )
        .unwrap();
        servers.set_operator(&id, other_id, true).await.unwrap();
        // Made one twice, they are on the list once.
        assert_eq!(
            servers.set_operator(&id, other_id, true).await.unwrap(),
            None
        );
        let operators = files.read(List::Ops).unwrap();
        assert_eq!(operators.len(), 1);
        assert_eq!(operators[0].rest["level"], 2);
        assert!(servers.player_lists(&id).await.unwrap().allowed[0].operator);
        servers.disallow(&id, &other.account.id).await.unwrap();
        assert!(files.read(List::Ops).unwrap().is_empty());
        assert!(allowed(&servers, &id).await.is_empty());
    }

    #[tokio::test]
    async fn what_a_running_game_was_not_told_does_not_happen_or_happens_later()
    {
        let (_dir, servers, id) = server().await;
        let [friend, operator] = ["Friend", "Operator"].map(player);
        servers
            .share_with(&id, &[friend.clone(), operator.clone()])
            .await
            .unwrap();
        let files = servers.player_files(&id).await.unwrap();
        files
            .write(List::Ops, &[Entry::new(&operator.account)])
            .unwrap();
        let both = [on("Friend", true), on("Operator", true)];

        // It runs, and nothing reaches it.
        servers.pretend_running(&id);
        let stranger = account("Stranger");
        for failed in [
            servers.allow(&id, &stranger).await,
            servers.disallow(&id, &friend.account.id).await.map(drop),
        ] {
            assert!(matches!(failed, Err(ServerError::Unconfirmed)));
        }
        servers.pretend_frozen(&id, true);
        for failed in [
            servers.ban(&id, &friend.account, None).await,
            servers.disallow(&id, &operator.account.id).await.map(drop),
            servers
                .set_operator(&id, &friend.account.id, true)
                .await
                .map(drop),
        ] {
            assert!(matches!(failed, Err(ServerError::Unconfirmed)));
        }
        assert_eq!(allowed(&servers, &id).await, both);
        assert!(files.read(List::Bans).unwrap().is_empty());
        assert_eq!(files.read(List::Ops).unwrap().len(), 1);

        // No longer shared, the operator is not forgotten while the game would let them in.
        assert!(servers.share_with(&id, &[]).await.is_err());
        assert_eq!(allowed(&servers, &id).await, [on("Operator", true)]);
        servers.pretend_ended(&id);
        servers.share_with(&id, &[]).await.unwrap();
        assert!(allowed(&servers, &id).await.is_empty());
    }

    /// A game that freezes on the first command, and does it once it goes on.
    struct Freezes {
        servers: std::sync::Weak<Servers>,
        id: String,
        files: PlayerFiles,
        waits: std::sync::Mutex<Option<String>>,
        frozen: std::sync::atomic::AtomicBool,
    }

    impl Freezes {
        async fn start(
            servers: &std::sync::Arc<Servers>,
            id: &str,
        ) -> std::sync::Arc<Self> {
            let game = std::sync::Arc::new(Self {
                servers: std::sync::Arc::downgrade(servers),
                id: id.to_owned(),
                files: servers.player_files(id).await.unwrap(),
                waits: std::sync::Mutex::default(),
                frozen: true.into(),
            });
            servers.pretend_running(id);
            servers.pretend_game(id, game.clone());
            game
        }

        fn is_frozen(&self, frozen: bool) {
            self.frozen.store(frozen, Ordering::Relaxed);
            self.servers
                .upgrade()
                .unwrap()
                .pretend_frozen(&self.id, frozen);
        }

        fn goes_on(&self) {
            self.is_frozen(false);
            let waits = self.waits.lock().unwrap().take();
            self.does(&waits.unwrap());
        }

        fn does(&self, line: &str) {
            let mut words = line.trim_start_matches('/').splitn(3, ' ');
            let (command, name) = (words.next().unwrap(), words.next());
            let (list, adds) = match command {
                "ban" => (List::Bans, true),
                "pardon" => (List::Bans, false),
                "op" => (List::Ops, true),
                "deop" => (List::Ops, false),
                _ => return,
            };
            let name = name.unwrap();
            let mut entries = self.files.read(list).unwrap();
            entries.retain(|entry| !entry.is_called(name));
            if adds {
                let mut entry = Entry::new(&Account {
                    id: offline_id(name),
                    name: name.to_owned(),
                });
                if let Some(reason) = words.next() {
                    entry.rest.insert("reason".into(), reason.into());
                }
                entries.push(entry);
            }
            self.files.write(list, &entries).unwrap();
        }
    }

    impl Minecraft for Freezes {
        fn told(&self, line: &str) -> Result<String, RemoteError> {
            if self.frozen.load(Ordering::Relaxed) {
                *self.waits.lock().unwrap() = Some(line.to_owned());
                self.is_frozen(true);
                return Err(RemoteError::TimedOut);
            }
            self.does(line);
            Ok(String::new())
        }
    }

    /// Everyone on `list`, by name.
    fn names(files: &PlayerFiles, list: List) -> Vec<String> {
        let entries = files.read(list).unwrap().into_iter();
        entries.map(|entry| entry.name).collect()
    }

    #[tokio::test]
    async fn what_the_game_did_too_late_is_taken_back() {
        let (_dir, servers, id) = server().await;
        // Takes names, so none is looked up at Mojang.
        let setting = ("online-mode".to_owned(), Some("false".to_owned()));
        let dir = servers.paths().server(&id);
        properties::patch(&dir, &BTreeMap::from([setting])).unwrap();
        let [griefer, friend] = ["Griefer", "Friend"].map(|name| Account {
            id: offline_id(name),
            name: name.into(),
        });
        servers.allow(&id, &friend).await.unwrap();
        let files = servers.player_files(&id).await.unwrap();

        let game = Freezes::start(&servers, &id).await;
        let banned = servers.ban(&id, &griefer, None).await;
        assert!(matches!(banned, Err(ServerError::Unconfirmed)));
        game.goes_on();
        assert_eq!(names(&files, List::Bans), ["Griefer"]);
        servers.check_players(&id).await;
        assert!(names(&files, List::Bans).is_empty());
        // The next one is not taken back.
        servers.ban(&id, &griefer, None).await.unwrap();
        servers.check_players(&id).await;
        assert_eq!(names(&files, List::Bans), ["Griefer"]);
        // Nor is one that the owner tried again in the console.
        let vandal = Account {
            id: offline_id("Vandal"),
            name: "Vandal".into(),
        };
        let game = Freezes::start(&servers, &id).await;
        servers.ban(&id, &vandal, None).await.unwrap_err();
        servers.owner_command(&id, "/ban vandal").await.unwrap();
        game.goes_on();
        servers.check_players(&id).await;
        assert_eq!(names(&files, List::Bans), ["Griefer", "vandal"]);
        // A pardon in the console settles a late ban too.
        let game = Freezes::start(&servers, &id).await;
        servers.ban(&id, &friend, None).await.unwrap_err();
        servers.owner_command(&id, "/pardon friend").await.unwrap();
        assert!(servers.unconfirmed(&id).await.unwrap().is_empty());
        game.goes_on();
        assert_eq!(names(&files, List::Bans), ["Griefer", "vandal"]);

        let game = Freezes::start(&servers, &id).await;
        let made = servers.set_operator(&id, &friend.id, true).await;
        assert!(matches!(made, Err(ServerError::Unconfirmed)));
        game.goes_on();
        assert_eq!(names(&files, List::Ops), ["Friend"]);
        // It ended before Core could tell it.
        servers.pretend_ended(&id);
        servers.settle_players(&id).await.unwrap();
        assert!(names(&files, List::Ops).is_empty());
        servers.set_operator(&id, &friend.id, true).await.unwrap();
        assert_eq!(names(&files, List::Ops), ["Friend"]);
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
