use crate::state::content_store::adapters::sqlite as catalog;
use crate::state::content_store::{ContentStore, StoreError};
use crate::state::instances::RecordError;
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
    ) -> Result<(), StoreError> {
        let _lease = self.lease().await;
        self.pool
            .with_transaction(async |tx| {
                for stored_file in stored_files {
                    catalog::retain(&mut *tx, kind, owner, stored_file).await?;
                }
                Ok::<_, StoreError>(())
            })
            .await?;
        Ok(())
    }

    pub async fn replace_retained(
        &self,
        kind: &str,
        owner: &str,
        stored_files: &[String],
    ) -> Result<(), StoreError> {
        let _lease = self.lease().await;
        self.pool
            .with_transaction(async |tx| {
                catalog::release(&mut *tx, kind, owner).await?;
                for stored_file in stored_files {
                    catalog::retain(&mut *tx, kind, owner, stored_file).await?;
                }
                Ok::<_, StoreError>(())
            })
            .await?;
        Ok(())
    }

    pub async fn release(
        &self,
        kind: &str,
        owner: &str,
    ) -> Result<(), StoreError> {
        self.pool
            .with_transaction(async |tx| {
                catalog::release(&mut *tx, kind, owner).await?;
                Ok::<_, StoreError>(())
            })
            .await?;
        Ok(())
    }

    /// The files that nothing uses, each with its size.
    pub(crate) async fn unused(
        &self,
    ) -> Result<Vec<(Sha512, u64)>, StoreError> {
        self.settle().await?;
        Ok(self.library.unused().await?)
    }

    /// What the files take on disk, each once.
    pub(crate) async fn bytes(&self) -> Result<u64, StoreError> {
        Ok(self.library.usage().await?.bytes)
    }

    /// What the files copied into an instance take, because they could not be linked.
    pub(crate) async fn copied_bytes(&self) -> Result<u64, StoreError> {
        Ok(catalog::copied_bytes(&self.pool).await?)
    }

    /// Tells the library which files are used. What is recorded after that, only a lease protects.
    async fn settle(&self) -> Result<(), StoreError> {
        let _settling = self.settling.lock().await;
        let used = catalog::referenced_files(&self.pool)
            .await?
            .iter()
            .map(|sha512| sha512.parse())
            .collect::<Result<HashSet<Sha512>, _>>()?;
        self.library.replace(OWNER, &used).await?;
        Ok(())
    }

    pub(crate) async fn cache_limit(&self) -> Result<u64, StoreError> {
        match catalog::setting(&self.pool, "store_cache_limit_bytes").await? {
            Some(value) => value.parse().map_err(|_| {
                RecordError::Stored(format!("the cache limit {value:?}")).into()
            }),
            None => Ok(5_368_709_120),
        }
    }

    pub async fn set_cache_limit(&self, bytes: u64) -> Result<(), StoreError> {
        if bytes > i64::MAX as u64 {
            return Err(StoreError::LimitTooLarge);
        }
        Ok(catalog::set_setting(
            &self.pool,
            "store_cache_limit_bytes",
            &bytes.to_string(),
        )
        .await?)
    }

    /// Deletes files that nothing uses until at most `keep_bytes` of those that can be deleted are
    /// left. A file of the store may be the last copy there is, so it only goes when
    /// `can_download` returns it. For one caller at a time.
    pub(crate) async fn delete_unused(
        &self,
        keep_bytes: u64,
        can_download: impl AsyncFnOnce(Vec<Sha512>) -> HashSet<Sha512>,
    ) -> Result<u64, StoreError> {
        self.settle().await?;
        let mut exclusive = None;
        let mut ready = Ok(());
        let collected = self
            .library
            .collect(keep_bytes, async |unused| {
                let downloadable = can_download(unused).await;
                exclusive = self.cleanup_lock.try_write().ok();
                ready = if exclusive.is_some() {
                    // Again, as a file may have found a use while Modrinth was asked.
                    self.settle().await
                } else {
                    Err(StoreError::Busy)
                };
                if ready.is_err() {
                    return HashSet::new();
                }
                downloadable
            })
            .await?;
        drop(exclusive);
        ready?;
        Ok(collected.bytes)
    }
}
