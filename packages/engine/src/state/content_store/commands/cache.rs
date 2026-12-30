use crate::state::content_store::adapters::sqlite as catalog;
use crate::state::content_store::{ContentStore, StoreUsage};
use crate::state::runtime_cache::RuntimeStorage;
use crate::{Engine, ErrorKind};
use anyhow::{Context, bail};
use copal_library::Sha512;
use std::collections::HashSet;

/// The one owner the library knows: everything the engine's database says is used.
const OWNER: &str = "engine";

impl ContentStore {
    pub async fn retain(
        &self,
        kind: &str,
        owner: &str,
        stored_files: &[String],
    ) -> crate::Result<()> {
        let _lease = self.lease().await;
        self.pool
            .with_transaction(async |tx| {
                for stored_file in stored_files {
                    catalog::retain(&mut *tx, kind, owner, stored_file).await?;
                }
                Ok::<_, crate::Error>(())
            })
            .await?;
        Ok(())
    }

    pub async fn replace_retained(
        &self,
        kind: &str,
        owner: &str,
        stored_files: &[String],
    ) -> crate::Result<()> {
        let _lease = self.lease().await;
        self.pool
            .with_transaction(async |tx| {
                catalog::release(&mut *tx, kind, owner).await?;
                for stored_file in stored_files {
                    catalog::retain(&mut *tx, kind, owner, stored_file).await?;
                }
                Ok::<_, crate::Error>(())
            })
            .await?;
        Ok(())
    }

    pub async fn release(&self, kind: &str, owner: &str) -> crate::Result<()> {
        self.pool
            .with_transaction(async |tx| {
                catalog::release(&mut *tx, kind, owner).await?;
                Ok::<_, crate::Error>(())
            })
            .await?;
        Ok(())
    }
    pub async fn usage(&self, state: &Engine) -> crate::Result<StoreUsage> {
        self.settle().await?;
        let unused = self.library.unused().await?;
        let downloadable =
            downloadable(state, unused.iter().map(|(sha512, _)| *sha512)).await;
        let unused_bytes = unused
            .iter()
            .filter(|(sha512, _)| downloadable.contains(sha512))
            .map(|(_, size)| size)
            .sum::<u64>();
        let _runtime_lease = self.runtime_cache_lock.read().await;
        let runtime = RuntimeStorage::read(state).await?;
        Ok(StoreUsage {
            unique_bytes: self.library.usage().await?.bytes
                + runtime.total_bytes(),
            shared_bytes: runtime.shared_bytes(),
            unused_cache_bytes: unused_bytes + runtime.unused_bytes(),
            estimated_saved_bytes: runtime.saved_bytes(),
            private_copy_bytes: catalog::copied_bytes(&self.pool).await?,
            cache_limit_bytes: self.cache_limit().await?,
        })
    }

    /// Tells the library which files are used. What is recorded after that, only a lease protects.
    async fn settle(&self) -> crate::Result<()> {
        let _settling = self.settling.lock().await;
        let used = catalog::referenced_files(&self.pool)
            .await?
            .iter()
            .map(|sha512| sha512.parse())
            .collect::<Result<HashSet<Sha512>, _>>()?;
        self.library.replace(OWNER, &used).await?;
        Ok(())
    }

    async fn cache_limit(&self) -> crate::Result<u64> {
        match catalog::setting(&self.pool, "store_cache_limit_bytes").await? {
            Some(value) => value.parse().context(ErrorKind::ContentStoreError(
                "the shared content cache limit is invalid".into(),
            )),
            None => Ok(5_368_709_120),
        }
    }

    pub async fn set_cache_limit(&self, bytes: u64) -> crate::Result<()> {
        if bytes > i64::MAX as u64 {
            bail!(ErrorKind::ContentStoreError(
                "the shared content cache limit is too large".into(),
            ));
        }
        catalog::set_setting(
            &self.pool,
            "store_cache_limit_bytes",
            &bytes.to_string(),
        )
        .await
    }

    /// Deletes files that nothing uses until the rest is within the limit, or all of them with
    /// `purge_unused`. A file of the store may be the last copy there is, so it only goes when
    /// Modrinth has it.
    pub async fn cleanup(
        &self,
        state: &Engine,
        purge_unused: bool,
    ) -> crate::Result<u64> {
        let _cleaning = self.cleaning.lock().await;
        let limit = if purge_unused {
            0
        } else {
            self.cache_limit().await?
        };
        let unused_runtime = {
            let _runtime_lease = self.runtime_cache_lock.read().await;
            RuntimeStorage::read(state).await?.unused_bytes()
        };
        self.settle().await?;
        let mut exclusive = None;
        let mut ready = Ok(());
        let collected = self
            .library
            .collect(limit.saturating_sub(unused_runtime), async |unused| {
                let downloadable = downloadable(state, unused).await;
                exclusive = self.cleanup_lock.try_write().ok();
                ready = if exclusive.is_some() {
                    // Again, as a file may have found a use while Modrinth was asked.
                    self.settle().await
                } else {
                    Err(ErrorKind::ContentStoreError("the shared store is busy; try cleanup again after content operations finish".into()).into())
                };
                if ready.is_err() {
                    return HashSet::new();
                }
                downloadable
            })
            .await?;
        drop(exclusive);
        ready?;
        let mut reclaimed = collected.bytes;
        if unused_runtime <= limit
            || self.any_instance_running(&state.process_manager).await?
        {
            return Ok(reclaimed);
        }
        // A run may still need the runtime, and its backup holds what it replaced.
        if !state.workflows.engine.runs().get().is_empty() {
            return Ok(reclaimed);
        }
        let Ok(_runtime_exclusive) = self.runtime_cache_lock.try_write() else {
            return Ok(reclaimed);
        };
        let runtime = RuntimeStorage::read(state).await?;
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
                crate::state::runtime_cache::remove_file(&file, &runtime.root)
                    .await?;
            unused = unused.saturating_sub(removed);
            reclaimed += removed;
        }
        Ok(reclaimed)
    }
}

/// Those of `files` that Modrinth has. None when it cannot be asked.
async fn downloadable(
    state: &Engine,
    files: impl IntoIterator<Item = Sha512>,
) -> HashSet<Sha512> {
    let files = files
        .into_iter()
        .map(|sha512| sha512.to_string())
        .collect::<Vec<_>>();
    if files.is_empty() {
        return HashSet::new();
    }
    match state.modrinth.published_files(&files).await {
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
