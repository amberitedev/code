use super::content_store::ContentStore;
use super::runtime_cache::{self, RuntimeStorage};
use super::{DirectoryInfo, load_instance_rows};
use crate::instances::RunningInstances;
use crate::modrinth::Modrinth;
use copal_library::Sha512;
use rsfx::sql_sqlite::SqliteClient;
use rsfx::workflow::WorkflowEngine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoreUsage {
    /// What the store takes on disk, each file once, game files and Java included.
    pub unique_bytes: u64,
    /// Files more than one instance links to.
    pub shared_bytes: u64,
    /// Files that nothing uses and that can be downloaded again, which cleanup deletes.
    pub unused_cache_bytes: u64,
    /// What linking saves over a copy in every instance.
    pub estimated_saved_bytes: u64,
    /// Files copied into an instance because they could not be linked.
    pub private_copy_bytes: u64,
    /// How much unused files may take before cleanup deletes the oldest.
    pub cache_limit_bytes: u64,
}

/// What the content store and the game files take on disk together, and the clean-up of both.
pub struct Storage {
    pub(super) pool: SqliteClient,
    pub(super) directories: DirectoryInfo,
    pub(super) store: Arc<ContentStore>,
    pub(super) modrinth: Modrinth,
    pub(super) running: Arc<dyn RunningInstances>,
    pub(super) workflows: WorkflowEngine,
    /// Held by a clean-up, so that another waits for it. The engine starts one by itself.
    pub(super) cleaning: Mutex<()>,
}

impl Storage {
    pub async fn usage(&self) -> crate::Result<StoreUsage> {
        let unused = self.store.unused().await?;
        let downloadable = self
            .downloadable(unused.iter().map(|(sha512, _)| *sha512))
            .await;
        let unused_bytes = unused
            .iter()
            .filter(|(sha512, _)| downloadable.contains(sha512))
            .map(|(_, size)| size)
            .sum::<u64>();
        let _runtime_lease = self.store.runtime_cache_lock.read().await;
        let runtime = self.runtime().await?;
        Ok(StoreUsage {
            unique_bytes: self.store.bytes().await? + runtime.total_bytes(),
            shared_bytes: runtime.shared_bytes(),
            unused_cache_bytes: unused_bytes + runtime.unused_bytes(),
            estimated_saved_bytes: runtime.saved_bytes(),
            private_copy_bytes: self.store.copied_bytes().await?,
            cache_limit_bytes: self.store.cache_limit().await?,
        })
    }

    /// Deletes files that nothing uses until the rest is within the limit, or all of them with
    /// `purge_unused`. A file of the store may be the last copy there is, so it only goes when
    /// Modrinth has it.
    pub async fn cleanup(&self, purge_unused: bool) -> crate::Result<u64> {
        let _cleaning = self.cleaning.lock().await;
        let limit = if purge_unused {
            0
        } else {
            self.store.cache_limit().await?
        };
        let unused_runtime = {
            let _runtime_lease = self.store.runtime_cache_lock.read().await;
            self.runtime().await?.unused_bytes()
        };
        let mut reclaimed = self
            .store
            .delete_unused(
                limit.saturating_sub(unused_runtime),
                async |unused| self.downloadable(unused).await,
            )
            .await?;
        if unused_runtime <= limit || self.any_instance_running().await? {
            return Ok(reclaimed);
        }
        // A run may still need the runtime, and its backup holds what it replaced.
        if !self.workflows.runs().get().is_empty() {
            return Ok(reclaimed);
        }
        let Ok(_runtime_exclusive) = self.store.runtime_cache_lock.try_write()
        else {
            return Ok(reclaimed);
        };
        let runtime = self.runtime().await?;
        let mut unused = runtime.unused_bytes();
        let mut unused_files = runtime
            .files
            .into_iter()
            .filter(|file| file.references == 0)
            .collect::<Vec<_>>();
        unused_files.sort_by_key(|file| file.last_used_at);
        for file in unused_files {
            if !purge_unused
                && (unused <= limit
                    || chrono::Utc::now()
                        .timestamp()
                        .saturating_sub(file.last_used_at)
                        < 60)
            {
                continue;
            }
            let removed =
                runtime_cache::remove_file(&file, &runtime.root).await?;
            unused = unused.saturating_sub(removed);
            reclaimed += removed;
        }
        Ok(reclaimed)
    }

    async fn runtime(&self) -> crate::Result<RuntimeStorage> {
        RuntimeStorage::read(&self.pool, &self.directories).await
    }

    async fn any_instance_running(&self) -> crate::Result<bool> {
        for instance in load_instance_rows(&self.pool).await? {
            if self.running.is_running(&instance.id).await {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Those of `files` that Modrinth has. None when it cannot be asked.
    async fn downloadable(
        &self,
        files: impl IntoIterator<Item = Sha512>,
    ) -> HashSet<Sha512> {
        let files = files
            .into_iter()
            .map(|sha512| sha512.to_string())
            .collect::<Vec<_>>();
        if files.is_empty() {
            return HashSet::new();
        }
        match self.modrinth.published_files(&files).await {
            Ok(published) => published
                .iter()
                .filter_map(|sha512| sha512.parse().ok())
                .collect(),
            Err(error) => {
                tracing::debug!("Unused files are kept: {error}");
                HashSet::new()
            }
        }
    }
}
