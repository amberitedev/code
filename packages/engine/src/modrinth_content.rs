//! What Modrinth knows about an instance's content: what to install, what has an update, and what
//! each file is. [`crate::instances::content`] changes the files.

mod apply_updates;
mod install;
mod installed;
mod list;
mod live;
mod updates;

use std::sync::Arc;

use rsfx::sql_sqlite::SqliteClient;

pub(crate) use self::apply_updates::BulkUpdatePlan;
pub use self::install::{
    DownloadedProjectVersion, InstanceInstallProjectRequest, no_preferences,
};
pub(crate) use self::installed::Installed;
pub(crate) use self::list::{
    get_instance_install_candidates, list_content_sets,
};
use crate::Host;
use crate::instances::content::ContentFiles;
use crate::modrinth::Modrinth;
use crate::state::content_store::ContentStore;
use crate::state::{InstanceHooks, Sessions};
use crate::util::fetch::{
    DownloadMeta, DownloadedFile, FetchProgressFn, FetchSemaphore,
    download_to_store,
};

rsfx::import!({ Version } from "@amberite/contracts/modrinth");

pub struct ModrinthContent {
    pub(crate) files: Arc<ContentFiles>,
    pub(crate) host: Host,
    pub(crate) pool: SqliteClient,
    pub(crate) content_store: Arc<ContentStore>,
    pub(crate) hooks: Arc<dyn InstanceHooks>,
    pub(crate) modrinth: Modrinth,
    pub(crate) installed: Arc<Installed>,
    pub(crate) sessions: Sessions,
    pub(crate) fetch_semaphore: FetchSemaphore,
}

impl ModrinthContent {
    /// The versions among `ids` that installed content is, also offline.
    pub async fn installed_versions(
        &self,
        ids: &[&str],
    ) -> crate::Result<Vec<Version>> {
        self.installed.versions(ids.iter().copied()).await
    }

    async fn download(
        &self,
        mirrors: &[&str],
        sha512: Option<&str>,
        size: Option<u64>,
        meta: Option<&DownloadMeta>,
        progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedFile> {
        let file = download_to_store(
            &self.content_store,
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
