//! Who may join a server: its `whitelist.json` and `banned-players.json`.
//!
//! The files are the truth. Minecraft reads them at its start and writes them after a console
//! command, so Core changes the file first and then tells a running server. The whitelist follows
//! who the server is shared with ([`Servers::share_players`]): `shared_players` holds them as Core
//! last heard, so each goes on the list once and one taken off by hand stays off.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io,
    path::Path,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{
    ServerError, Servers,
    launch::{read_server_file, write_server_file},
    properties, server_rows,
};

rsfx::import!({ AllowedPlayer, BannedPlayer, PlayerLists } from "@amberite/contracts/core");
rsfx::import!({ PlayerAccounts } from "@amberite/contracts/backend");

const WHITELIST: &str = "whitelist.json";
const BANS: &str = "banned-players.json";
/// What Minecraft writes as the reason of a ban without one.
const NO_REASON: &str = "Banned by an operator.";

/// A Minecraft account by its id, with dashes, and its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub name: String,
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

/// Turns the whitelist in `server.properties` on or off. `enforce-whitelist` has a reload send
/// away players who are no longer on it.
pub fn set_whitelist(dir: &Path, on: bool) -> io::Result<()> {
    properties::patch(
        dir,
        &BTreeMap::from(
            ["white-list", "enforce-whitelist"]
                .map(|key| (key.to_owned(), Some(on.to_string()))),
        ),
    )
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
            whitelist_on: properties::read(&dir)?
                .get("white-list")
                .is_some_and(|value| value.eq_ignore_ascii_case("true")),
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
        set_whitelist(&self.paths.server(id), on)?;
        self.tell_running(id, if on { "whitelist on" } else { "whitelist off" })
            .await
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
        self.tell_running(id, "whitelist reload").await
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
        self.change_whitelist(id, &[], &[account.to_owned()])?;
        self.tell_running(id, "whitelist reload").await?;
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
        let owner: Vec<Account> = accounts
            .owner
            .into_iter()
            .map(|account| Account {
                id: account.id,
                name: account.name,
            })
            .collect();
        let mut servers: BTreeMap<String, Vec<Account>> = BTreeMap::new();
        for player in accounts.players {
            servers.entry(player.server_id).or_default().extend(
                player.accounts.into_iter().map(|account| Account {
                    id: account.id,
                    name: account.name,
                }),
            );
        }
        let ids = match server_rows::ids(&self.db).await {
            Ok(ids) => ids,
            Err(error) => {
                tracing::warn!(%error, "could not read the servers to share");
                return;
            }
        };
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
        playing: &[Account],
    ) -> Result<(), ServerError> {
        let _lists = self.lists.lock().await;
        let known: HashMap<String, bool> = sqlx::query_as(
            "SELECT minecraft_id, added FROM shared_players WHERE server_id = ?",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?
        .into_iter()
        .collect();
        let new: Vec<&Account> = playing
            .iter()
            .filter(|account| !known.contains_key(&account.id))
            .collect();
        let gone: Vec<(&String, bool)> = known
            .iter()
            .filter(|(id, _)| !playing.iter().any(|account| account.id == **id))
            .map(|(id, added)| (id, *added))
            .collect();
        if new.is_empty() && gone.is_empty() {
            return Ok(());
        }
        // One already on it was put there by hand, and stays when the sharing ends.
        let on_it = read(&self.paths.server(id), WHITELIST)?;
        let added: Vec<Account> = new
            .iter()
            .filter(|account| !on_it.iter().any(|entry| entry.is(&account.id)))
            .map(|account| (*account).clone())
            .collect();
        let removed: Vec<String> = gone
            .iter()
            .filter(|(_, added)| *added)
            .map(|(id, _)| (*id).clone())
            .collect();
        self.change_whitelist(id, &added, &removed)?;
        let mut tx = crate::db::write(&self.db).await?;
        for account in new {
            sqlx::query(
                "INSERT OR IGNORE INTO shared_players VALUES (?, ?, ?)",
            )
            .bind(id)
            .bind(&account.id)
            .bind(added.contains(account))
            .execute(&mut *tx)
            .await?;
        }
        for (account, _) in gone {
            sqlx::query(
                "DELETE FROM shared_players WHERE server_id = ? AND minecraft_id = ?",
            )
            .bind(id)
            .bind(account)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        self.tell_running(id, "whitelist reload").await
    }

    /// Writes the whitelist with `added` on it and `removed` off it.
    fn change_whitelist(
        &self,
        id: &str,
        added: &[Account],
        removed: &[String],
    ) -> Result<(), ServerError> {
        let dir = self.paths.server(id);
        let mut entries = read(&dir, WHITELIST)?;
        entries.retain(|entry| {
            !removed.iter().any(|id| entry.is(id))
                && !added.iter().any(|account| entry.is(&account.id))
        });
        entries.extend(added.iter().map(|account| Entry {
            uuid: account.id.clone(),
            name: account.name.clone(),
            rest: Map::new(),
        }));
        write(&dir, WHITELIST, &entries)?;
        Ok(())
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
        let [owner, friend, manual] =
            ["Owner", "Friend", "Manual"].map(account);

        servers.allow(&id, &manual).await.unwrap();
        let everyone = [owner.clone(), friend.clone(), manual.clone()];
        servers.share_with(&id, &everyone).await.unwrap();
        assert_eq!(
            allowed(&servers, &id).await,
            [on("Manual", false), on("Owner", true), on("Friend", true)]
        );

        // Taken off by hand, they stay off while it is shared with them.
        servers.disallow(&id, &friend.id).await.unwrap();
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
