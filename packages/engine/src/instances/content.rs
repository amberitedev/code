//! What an instance has installed: its mods, plugins and packs, and the files they are.

mod apply_updates;
mod change;
mod embedded;
mod error;
mod hashes;
mod install;
mod list;
mod live;
mod sync;
mod updates;

use std::sync::Arc;

use rsfx::persistence::PersistenceStore;
use rsfx::sql_sqlite::SqliteClient;

pub(crate) use self::apply_updates::BulkUpdatePlan;
pub use self::change::{ContentOrigin, InstallContent};
pub(crate) use self::embedded::{
    Embedded, infer_project_type_path, names_client_only,
};
pub use self::error::ContentError;
pub(crate) use self::error::ProjectTypeError;
pub use self::hashes::{FileHashes, FileStamp};
pub use self::install::{
    DownloadedProjectVersion, InstanceInstallProjectRequest, no_preferences,
};
pub(crate) use self::list::{
    get_instance_install_candidates, list_content_sets,
};
use super::Icons;
use crate::Host;
use crate::feeds::Feeds;
use crate::modrinth::Modrinth;
use crate::state::content_store::ContentStore;
use crate::state::{
    DirectoryInfo, InstanceHooks, InstanceLocks, ProcessManager, Sessions,
};
use crate::util::fetch::{
    DownloadMeta, DownloadedFile, FetchProgressFn, FetchSemaphore,
};

pub struct Content {
    pub(crate) host: Host,
    pub(crate) pool: SqliteClient,
    pub(crate) directories: DirectoryInfo,
    pub(crate) content_store: Arc<ContentStore>,
    pub(crate) instance_locks: Arc<InstanceLocks>,
    pub(crate) process_manager: Arc<ProcessManager>,
    pub(crate) hooks: Arc<dyn InstanceHooks>,
    pub(crate) feeds: Feeds,
    pub(crate) icons: Icons,
    pub(crate) modrinth: Modrinth,
    pub hashes: FileHashes,
    pub(crate) embedded: PersistenceStore<Embedded>,
    pub(crate) sessions: Sessions,
    pub(crate) fetch_semaphore: FetchSemaphore,
}

impl Content {
    async fn download(
        &self,
        mirrors: &[&str],
        sha512: Option<&str>,
        size: Option<u64>,
        meta: Option<&DownloadMeta>,
        progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedFile> {
        let file = self
            .content_store
            .get_or_download_file(
                mirrors,
                sha512,
                size,
                meta,
                &self.fetch_semaphore,
                &self.sessions,
                progress,
            )
            .await?;
        Ok(DownloadedFile::from_stored_file(
            file.stored_file,
            file.reused,
        ))
    }
}
