//! app.db for the accounts, whose tokens are encrypted in it: a copy of the file, a backup
//! included, signs nobody in. The key is in the system's secure store, one per settings folder.

use std::io::{ErrorKind, Write as _};
use std::ops::Deref;
use std::path::Path;
use std::sync::Once;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use chacha20poly1305::aead::{Aead as _, KeyInit as _};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rsfx::sql_sqlite::SqliteClient;

const SERVICE: &str = "dev.amberite.app";
/// Holds the key where there is no secure store.
const KEY_FILE: &str = "sign-in.key";
const NONCE: usize = 24;

pub type Key = [u8; 32];

/// Encrypts texts with the first of its keys, and any of them may decrypt.
pub struct Seals(Vec<XChaCha20Poly1305>);

impl Seals {
    pub fn new(keys: &[Key]) -> Self {
        Self(
            keys.iter()
                .map(|key| XChaCha20Poly1305::new(key.into()))
                .collect(),
        )
    }

    pub fn seal(&self, text: &str) -> String {
        let nonce: [u8; NONCE] = rand::random();
        let encrypted = self.0[0]
            .encrypt(XNonce::from_slice(&nonce), text.as_bytes())
            .expect("a token is far below the cipher's size limit");
        BASE64_STANDARD.encode([&nonce[..], &encrypted].concat())
    }

    pub fn open(&self, sealed: &str) -> Option<String> {
        let sealed = BASE64_STANDARD.decode(sealed).ok()?;
        let (nonce, encrypted) = sealed.split_at_checked(NONCE)?;
        let text = self.0.iter().find_map(|cipher| {
            cipher.decrypt(XNonce::from_slice(nonce), encrypted).ok()
        })?;
        String::from_utf8(text).ok()
    }
}

pub struct AccountDb {
    sql: SqliteClient,
    seals: Seals,
    unreadable: Once,
    #[cfg(debug_assertions)]
    dev_login: Option<super::dev_login::DevLogin>,
}

impl AccountDb {
    pub async fn open(
        sql: SqliteClient,
        settings_dir: &Path,
    ) -> anyhow::Result<Self> {
        // Each worktree's Apps would leave a key behind in the developer's own store.
        let secure_store = !cfg!(test) && crate::dev::config().is_none();
        let dir = settings_dir.to_path_buf();
        #[cfg(debug_assertions)]
        let dev_login = open_dev_login().await?;
        // The system may ask the person to unlock the store, and waits for them.
        let keys = tokio::task::spawn_blocking(move || {
            load_keys(&dir, secure_store.then(|| stored_key(&dir)))
        })
        .await?;
        Ok(Self {
            #[cfg(debug_assertions)]
            dev_login,
            ..Self::new(sql, &keys)
        })
    }

    fn new(sql: SqliteClient, keys: &[Key]) -> Self {
        Self {
            sql,
            seals: Seals::new(keys),
            unreadable: Once::new(),
            #[cfg(debug_assertions)]
            dev_login: None,
        }
    }

    /// The developer's own Minecraft login, in a dev App that may use it.
    #[cfg(debug_assertions)]
    pub fn dev_login(&self) -> Option<&super::dev_login::DevLogin> {
        self.dev_login.as_ref()
    }

    /// `token` as the database holds it.
    pub fn seal(&self, token: &str) -> String {
        self.seals.seal(token)
    }

    /// The token [`Self::seal`] was given, or `None` when it was under a key that is gone. That
    /// account counts as signed out, and signing in again writes over its row. The row stays until
    /// then: a store that is only locked today has the key again tomorrow.
    pub fn unseal(&self, sealed: &str) -> Option<String> {
        // Fixtures write the accounts they make up straight into the database.
        if cfg!(debug_assertions) && sealed.starts_with("dev:") {
            return Some(sealed.to_owned());
        }
        let token = self.seals.open(sealed);
        if token.is_none() {
            self.unreadable.call_once(|| {
                tracing::warn!(
                    "A saved sign-in was encrypted with a key this computer does not have, so its account has to sign in again"
                );
            });
        }
        token
    }

    /// Under a key of its own, for tests.
    #[cfg(test)]
    pub fn with_new_key(sql: SqliteClient) -> Self {
        Self::new(sql, &[rand::random()])
    }

    #[cfg(all(test, debug_assertions))]
    pub fn with_dev_login(mut self, login: super::dev_login::DevLogin) -> Self {
        self.dev_login = Some(login);
        self
    }
}

#[cfg(debug_assertions)]
async fn open_dev_login() -> anyhow::Result<Option<super::dev_login::DevLogin>>
{
    let Some(file) =
        crate::dev::config().and_then(|config| config.saved_login.clone())
    else {
        return Ok(None);
    };
    let opened = tokio::task::spawn_blocking(move || {
        super::dev_login::DevLogin::open(&file)
    })
    .await?;
    Ok(opened
        .inspect_err(|error| {
            tracing::warn!(
                "Could not open the saved Minecraft login: {error:#}"
            );
        })
        .ok())
}

impl Deref for AccountDb {
    type Target = SqliteClient;

    fn deref(&self) -> &SqliteClient {
        &self.sql
    }
}

/// The keys for `dir`, given what the secure store answered, or `None` to leave it alone.
fn load_keys(dir: &Path, stored: Option<keyring::Result<Key>>) -> Vec<Key> {
    match stored {
        Some(Ok(key)) => {
            // Sign-ins made while the store could not be used are under the file's key.
            let earlier = dir.join(KEY_FILE).exists().then(|| file_key(dir));
            return [Some(key), earlier.and_then(Result::ok)]
                .into_iter()
                .flatten()
                .collect();
        }
        Some(Err(error)) => tracing::warn!(
            %error,
            "No secure store to keep the sign-in key in, so it is kept in the file {KEY_FILE} beside the database"
        ),
        None => {}
    }
    let key = file_key(dir).unwrap_or_else(|error| {
        tracing::warn!(
            %error,
            "Could not keep the sign-in key in {KEY_FILE}, so new sign-ins last until the App closes"
        );
        rand::random()
    });
    vec![key]
}

/// The secure store's key for `dir`, made when it has none.
pub fn stored_key(dir: &Path) -> keyring::Result<Key> {
    let entry = stored_entry(dir)?;
    match entry.get_secret() {
        Ok(saved) => {
            if let Ok(key) = saved.try_into() {
                return Ok(key);
            }
        }
        Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(error),
    }
    let key: Key = rand::random();
    entry.set_secret(&key)?;
    Ok(key)
}

fn stored_entry(dir: &Path) -> keyring::Result<keyring::Entry> {
    // One folder can be spelled several ways.
    let dir = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    keyring::Entry::new(SERVICE, &format!("sign-in-key:{}", dir.display()))
}

/// The key in `dir`'s key file, made when there is none.
fn file_key(dir: &Path) -> std::io::Result<Key> {
    let path = dir.join(KEY_FILE);
    match std::fs::read(&path) {
        Ok(saved) => {
            if let Ok(key) = saved.try_into() {
                return Ok(key);
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let key: Key = rand::random();
    // On Unix a temporary file is readable by its owner only, and stays so when it is renamed.
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(&key)?;
    file.as_file().sync_all()?;
    #[expect(clippy::disallowed_methods, reason = "synced just above")]
    file.persist(path)?;
    instances::io::sync_dir(dir)?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db(keys: &[Key]) -> AccountDb {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        AccountDb::new(rsfx::sql_sqlite::sqlite_client::from_pool(pool), keys)
    }

    #[tokio::test]
    async fn a_token_is_read_only_with_the_key_it_was_sealed_with() {
        let (one, other) = ([1; 32], [2; 32]);
        let token = "token".repeat(1000);
        let sealed = db(&[one]).await.seal(&token);

        assert!(!sealed.contains("token"));
        assert_ne!(sealed, db(&[one]).await.seal(&token));
        assert_eq!(db(&[one]).await.unseal(&sealed), Some(token));
        assert_eq!(db(&[other]).await.unseal(&sealed), None);
        for damaged in ["", "token", &sealed[4..]] {
            assert_eq!(db(&[one]).await.unseal(damaged), None);
        }
    }

    #[test]
    fn each_folder_has_a_key_of_its_own_and_keeps_it() {
        let [one, other] = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let key = load_keys(one.path(), None);
        assert_eq!(load_keys(one.path(), None), key);
        assert_ne!(load_keys(other.path(), None), key);
    }

    #[tokio::test]
    async fn sign_ins_made_while_the_secure_store_is_away_outlast_it() {
        let dir = tempfile::tempdir().unwrap();
        let away = || Some(Err(keyring::Error::NoDefaultStore));
        let stored = [1; 32];

        let without = db(&load_keys(dir.path(), away())).await;
        let sealed = without.seal("token");
        let restarted = db(&load_keys(dir.path(), away())).await;
        assert_eq!(restarted.unseal(&sealed).as_deref(), Some("token"));

        let back = db(&load_keys(dir.path(), Some(Ok(stored)))).await;
        assert_eq!(back.unseal(&sealed).as_deref(), Some("token"));
        // What is saved from here on needs the secure store.
        let sealed = back.seal("token");
        assert_eq!(db(&[stored]).await.unseal(&sealed).unwrap(), "token");
    }
}
