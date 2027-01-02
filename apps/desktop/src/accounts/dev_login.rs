//! The developer's own Minecraft login, for dev Apps. One encrypted file outside every checkout
//! holds it, so it outlasts a fixture and every checkout uses the same one. An App's database only
//! notes that an account is this one: with the file gone, or for an App the dev runner does not
//! tell about it, that account is signed out.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use anyhow::Context as _;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::account_db::{Key, Seals, stored_key};
use super::state::{Credentials, MinecraftProfile};

/// What `minecraft_users` holds in place of this account's tokens.
pub const SAVED_ELSEWHERE: &str = "dev-login";

#[derive(Serialize, Deserialize)]
struct Saved {
    id: Uuid,
    name: String,
    access_token: String,
    refresh_token: String,
    expires: DateTime<Utc>,
}

pub struct DevLogin {
    file: PathBuf,
    seals: Seals,
}

impl DevLogin {
    /// Blocks: another App may hold the turn, and the system may ask to unlock its secure store.
    pub fn open(file: &Path) -> anyhow::Result<Self> {
        let dir = file.parent().context("the saved login needs a folder")?;
        std::fs::create_dir_all(dir)?;
        // Two Apps that start together must not each make a key.
        let _turn = lock(file)?;
        Ok(Self::with_key(file, stored_key(dir)?))
    }

    pub fn with_key(file: &Path, key: Key) -> Self {
        Self {
            file: file.to_path_buf(),
            seals: Seals::new(&[key]),
        }
    }

    pub fn read(&self) -> Option<Credentials> {
        let sealed = std::fs::read_to_string(&self.file).ok()?;
        let saved: Saved =
            serde_json::from_str(&self.seals.open(&sealed)?).ok()?;
        Some(Credentials {
            offline_profile: MinecraftProfile {
                id: saved.id,
                name: saved.name,
                ..MinecraftProfile::default()
            },
            access_token: saved.access_token,
            refresh_token: saved.refresh_token,
            expires: saved.expires,
            active: true,
        })
    }

    pub fn read_as(&self, id: Uuid) -> Option<Credentials> {
        self.read().filter(|login| login.offline_profile.id == id)
    }

    /// Only for whoever holds the [turn](Self::turn).
    pub async fn write(&self, login: &Credentials) -> engine::Result<()> {
        let saved = serde_json::to_string(&Saved {
            id: login.offline_profile.id,
            name: login.offline_profile.name.clone(),
            access_token: login.access_token.clone(),
            refresh_token: login.refresh_token.clone(),
            expires: login.expires,
        })?;
        instances::io::write(&self.file, self.seals.seal(&saved)).await?;
        Ok(())
    }

    /// Keeps a login someone just signed in with, unless another account's is kept already or the
    /// one kept is as new.
    pub async fn keep(&self, login: &Credentials) -> engine::Result<()> {
        let _turn = self.turn().await?;
        let replaces = self.read().is_none_or(|kept| {
            kept.offline_profile.id == login.offline_profile.id
                && kept.expires < login.expires
        });
        if replaces && !login.access_token.starts_with("dev:") {
            self.write(login).await?;
        }
        Ok(())
    }

    /// One App of one checkout at a time renews the login, until this is dropped or the App ends.
    /// Microsoft does not promise that a login still works once it was renewed from.
    pub async fn turn(&self) -> engine::Result<File> {
        let file = self.file.clone();
        Ok(tokio::task::spawn_blocking(move || lock(&file)).await??)
    }
}

fn lock(file: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(file.with_extension("lock"))?;
    lock.lock()?;
    Ok(lock)
}
