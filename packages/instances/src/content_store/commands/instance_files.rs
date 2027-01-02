use crate::content_store::adapters::filesystem::symlink_metadata_if_exists;
use crate::content_store::adapters::instance_place::InstancePlace;
use crate::content_store::adapters::sqlite as catalog;
use crate::content_store::{
    ContentStore, FileStorageKind, InstanceFileStatus, InstanceFileStorage,
    StoreError, StoredFileHandle, content_file_path, file_path_on_disk,
};
use crate::{Instance, InstanceFile};
use copal_files::{Folder, LARGEST_HASHED};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

impl ContentStore {
    pub async fn check_instance_file(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
    ) -> Result<InstanceFileStatus, StoreError> {
        self.check_instance_file_inner(instance, file, binding, false)
            .await
    }

    pub async fn check_instance_file_cached(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
    ) -> Result<InstanceFileStatus, StoreError> {
        self.check_instance_file_inner(instance, file, binding, true)
            .await
    }

    async fn check_instance_file_inner(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
        use_cached_hash: bool,
    ) -> Result<InstanceFileStatus, StoreError> {
        let opposite = self
            .instance_place(
                &instance.path,
                &file_path_on_disk(&file.relative_path, !file.enabled),
            )
            .await?;
        if opposite.metadata().await?.is_some() {
            return Ok(InstanceFileStatus::Conflict);
        }
        let place = self
            .instance_place(&instance.path, &content_file_path(file))
            .await?;
        let sha512 = &binding.blob_sha512;
        if use_cached_hash {
            let most = self.size_of(sha512).await?;
            let content =
                place.content_cached(most, &self.verified_files).await?;
            return Ok(content.status(sha512));
        }
        self.check_place(&place, sha512).await
    }

    /// Whether the file at `place` is the one with this hash.
    pub(in crate::content_store) async fn check_place(
        &self,
        place: &InstancePlace,
        sha512: &str,
    ) -> Result<InstanceFileStatus, StoreError> {
        let most = self.size_of(sha512).await?;
        Ok(place.content(most).await?.status(sha512))
    }

    /// The size of the file with this hash, or the largest it can have when the store lost it.
    async fn size_of(&self, sha512: &str) -> Result<u64, StoreError> {
        let stored = self.library.get(sha512.parse()?).await?;
        Ok(stored.map_or(LARGEST_HASHED, |stored| stored.size))
    }

    pub async fn restore_instance_files(
        &self,
        instance: &Instance,
        files: &[InstanceFile],
        bindings: &[InstanceFileStorage],
        missing_file_ids: &std::collections::HashSet<String>,
        copied_files: &HashMap<String, String>,
    ) -> Result<(), StoreError> {
        let files: HashMap<_, _> =
            files.iter().map(|file| (file.id.as_str(), file)).collect();
        let mut restored = Vec::new();
        for binding in bindings {
            let file = files.get(binding.file_id.as_str()).ok_or(
                StoreError::Broken(
                    "rollback content reference has no file record",
                ),
            )?;
            if missing_file_ids.contains(&binding.file_id) {
                restored.push((
                    &binding.file_id,
                    &binding.blob_sha512,
                    binding.storage_kind,
                ));
                continue;
            }
            if copied_files.contains_key(&binding.file_id) {
                restored.push((
                    &binding.file_id,
                    &binding.blob_sha512,
                    FileStorageKind::Copy,
                ));
                continue;
            }
            let place = self
                .instance_place(&instance.path, &content_file_path(file))
                .await?;
            match self.check_place(&place, &binding.blob_sha512).await? {
                InstanceFileStatus::Healthy => {
                    restored.push((
                        &binding.file_id,
                        &binding.blob_sha512,
                        binding.storage_kind,
                    ));
                    continue;
                }
                InstanceFileStatus::Missing => {}
                InstanceFileStatus::Conflict => {
                    return Err(StoreError::ChangedOutside(
                        "rollback destination contains different content"
                            .into(),
                    ));
                }
            }
            let stored_file = self
                .lookup(&binding.blob_sha512)
                .await?
                .ok_or(StoreError::Damaged("rollback content".into()))?;
            let storage_kind = self.place_file(&stored_file, &place).await?;
            restored.push((
                &binding.file_id,
                &binding.blob_sha512,
                storage_kind,
            ));
        }
        self.pool
            .with_transaction(async |tx| {
                for (id, stored_file, storage_kind) in restored {
                    catalog::set_file_storage(
                        &mut *tx,
                        id,
                        stored_file,
                        storage_kind,
                    )
                    .await?;
                }
                Ok::<_, StoreError>(())
            })
            .await?;
        Ok(())
    }

    pub async fn instance_file_matches(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        sha512: &str,
    ) -> Result<bool, StoreError> {
        let place = self
            .instance_place(&instance.path, &content_file_path(file))
            .await?;
        Ok(self.check_place(&place, sha512).await?
            == InstanceFileStatus::Healthy)
    }

    /// Writes a copy of `stored_file` to `place`, unless something is there.
    pub(in crate::content_store) async fn place_file(
        &self,
        stored_file: &StoredFileHandle,
        place: &InstancePlace,
    ) -> Result<FileStorageKind, StoreError> {
        if place.metadata().await?.is_some() {
            return Err(StoreError::DestinationExists);
        }
        self.library
            .place(&stored_file.stored, &place.folder, &place.path)
            .await?;
        Ok(FileStorageKind::Copy)
    }

    /// Writes a copy of `stored_file` to `target`, in a folder only Amberite changes.
    pub async fn copy_out(
        &self,
        stored_file: &StoredFileHandle,
        target: &Path,
    ) -> Result<(), StoreError> {
        let (Some(parent), Some(name)) = (
            target.parent(),
            target.file_name().and_then(|name| name.to_str()),
        ) else {
            return Err(StoreError::Broken("invalid content destination"));
        };
        tokio::fs::create_dir_all(parent).await?;
        if symlink_metadata_if_exists(target).await?.is_some() {
            return Err(StoreError::DestinationExists);
        }
        let folder = Arc::new(Folder::open(parent)?);
        self.library
            .place(&stored_file.stored, &folder, name)
            .await?;
        Ok(())
    }
}
