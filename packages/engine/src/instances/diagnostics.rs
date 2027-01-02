//! What a person reads or sends when a game goes wrong, without the secrets in it.

mod export;
mod logs;
mod redactions;

use std::sync::Arc;

use rsfx::sql_sqlite::SqliteClient;

pub use self::export::{DebugInfoExportProgress, DebugInfoExportStage};
pub(crate) use self::logs::{LastLines, LogError};
use self::redactions::Redactor;
use crate::access::BoxFuture;
use crate::feeds::Feeds;
use crate::state::DirectoryInfo;

pub struct Diagnostics {
    pool: SqliteClient,
    directories: DirectoryInfo,
    feeds: Feeds,
    secrets: Arc<dyn Secrets>,
}

impl Diagnostics {
    pub(crate) fn new(
        pool: SqliteClient,
        directories: DirectoryInfo,
        feeds: Feeds,
        secrets: Arc<dyn Secrets>,
    ) -> Self {
        Self {
            pool,
            directories,
            feeds,
            secrets,
        }
    }

    /// Hides the saved accounts' tokens in text a person sends to support, and what mclogs hides.
    pub(crate) async fn censor_support_text(
        &self,
        text: String,
    ) -> crate::Result<String> {
        let secrets = self.secrets.saved().await?;
        Ok(redactions::censor_support_text(text, &secrets))
    }

    async fn redactor(&self) -> crate::Result<Redactor> {
        Ok(Redactor::for_this_computer(self.secrets.saved().await?))
    }
}

/// The accounts the host has saved.
pub trait Secrets: Send + Sync {
    fn saved(&self) -> BoxFuture<'_, crate::Result<SavedSecrets>>;
}

pub(crate) struct NoSecrets;

impl Secrets for NoSecrets {
    fn saved(&self) -> BoxFuture<'_, crate::Result<SavedSecrets>> {
        Box::pin(async { Ok(SavedSecrets::default()) })
    }
}

/// The host's saved accounts, which game logs and support details hide.
#[derive(Default)]
pub struct SavedSecrets {
    pub minecraft: Vec<SavedMinecraftAccount>,
    pub modrinth_sessions: Vec<String>,
}

pub struct SavedMinecraftAccount {
    pub access_token: String,
    pub refresh_token: String,
    pub name: String,
    pub id: uuid::Uuid,
}
