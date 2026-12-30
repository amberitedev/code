use crate::ErrorKind;
use crate::state::content_store::adapters::filesystem;
use crate::state::content_store::adapters::filesystem::symlink_metadata_if_exists;
use crate::state::content_store::adapters::sqlite as catalog;
use crate::state::content_store::model::InstancePathContent;
use crate::state::content_store::{
    ContentStore, FileStorageKind, InstanceFileStatus, InstanceFileStorage,
    StoredFileHandle, content_file_path, file_path_on_disk,
};
use crate::state::{Instance, InstanceFile};
use anyhow::bail;
use copal_files::Folder;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

impl ContentStore {
    pub(crate) async fn check_instance_file(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
    ) -> crate::Result<InstanceFileStatus> {
        self.check_instance_file_inner(instance, file, binding, false)
            .await
    }

    pub(crate) async fn check_instance_file_cached(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
    ) -> crate::Result<InstanceFileStatus> {
        self.check_instance_file_inner(instance, file, binding, true)
            .await
    }

    async fn check_instance_file_inner(
        &self,
        instance: &Instance,
        file: &InstanceFile,
        binding: &InstanceFileStorage,
        use_cached_hash: bool,
    ) -> crate::Result<InstanceFileStatus> {
        let opposite = self
            .instance_path(
                &instance.path,
                &file_path_on_disk(&file.relative_path, !file.enabled),
            )
            .await?;
        if symlink_metadata_if_exists(&opposite).await?.is_some() {
            return Ok(InstanceFileStatus::Conflict);
        }
        let path = self
            .instance_path(&instance.path, &content_file_path(file))
            .await?;
        if use_cached_hash {
            let content = match symlink_metadata_if_exists(&path).await? {
                None => InstancePathContent::Missing,
                Some(metadata) if metadata.is_file() => {
                    InstancePathContent::File(
                        self.verified_files.hash_file(&path).await?,
                    )
                }
                Some(_) => InstancePathContent::Conflict,
            };
            return Ok(content.status(&binding.blob_sha512));
        }
        self.check_instance_path(&path, &binding.blob_sha512).await
    }

    pub(crate) async fn restore_instance_files(
        &self,
        instance: &Instance,
        files: &[InstanceFile],
        bindings: &[InstanceFileStorage],
        missing_file_ids: &std::collections::HashSet<String>,
        copied_files: &HashMap<String, String>,
    ) -> crate::Result<()> {
        let files: HashMap<_, _> =
            files.iter().map(|file| (file.id.as_str(), file)).collect();
        let mut restored = Vec::new();
        for binding in bindings {
            let file =
                files.get(binding.file_id.as_str()).ok_or_else(|| {
                    ErrorKind::ContentStoreError(
                        "rollback content reference has no file record".into(),
                    )
                })?;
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
            let path = self
                .instance_path(&instance.path, &content_file_path(file))
                .await?;
            match self
                .check_instance_path(&path, &binding.blob_sha512)
                .await?
            {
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
                    bail!(ErrorKind::ContentStoreError(
                        "rollback destination contains different content"
                            .into(),
                    ));
                }
            }
            let stored_file =
                self.lookup(&binding.blob_sha512).await?.ok_or_else(|| {
                    ErrorKind::ContentStoreError(
                        "rollback content needs repair or re-import".into(),
                    )
                })?;
            let storage_kind =
                self.create_instance_file(&stored_file, &path).await?;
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
                Ok::<_, crate::Error>(())
            })
            .await?;
        Ok(())
    }

    pub async fn instance_file_matches(
        &self,
        path: &Path,
        sha512: &str,
    ) -> crate::Result<bool> {
        Ok(self.check_instance_path(path, sha512).await?
            == InstanceFileStatus::Healthy)
    }

    pub(in crate::state::content_store) async fn check_instance_path(
        &self,
        path: &Path,
        sha512: &str,
    ) -> crate::Result<InstanceFileStatus> {
        Ok(self.inspect_instance_path(path).await?.status(sha512))
    }

    pub(crate) async fn create_instance_file(
        &self,
        stored_file: &StoredFileHandle,
        target: &Path,
    ) -> crate::Result<FileStorageKind> {
        let (Some(parent), Some(name)) = (
            target.parent(),
            target.file_name().and_then(|name| name.to_str()),
        ) else {
            bail!(ErrorKind::ContentStoreError(
                "invalid content destination".into()
            ));
        };
        tokio::fs::create_dir_all(parent).await?;
        if symlink_metadata_if_exists(target).await?.is_some() {
            bail!(ErrorKind::ContentStoreError(
                "content destination already exists".into()
            ));
        }
        let folder = Arc::new(Folder::open(parent)?);
        self.library
            .place(&stored_file.stored, &folder, name)
            .await?;
        Ok(FileStorageKind::Copy)
    }

    pub(in crate::state::content_store) async fn inspect_instance_path(
        &self,
        path: &Path,
    ) -> crate::Result<InstancePathContent> {
        filesystem::inspect_instance_path(path).await
    }
    pub(in crate::state::content_store) async fn any_instance_running(
        &self,
        processes: &crate::state::ProcessManager,
    ) -> crate::Result<bool> {
        for instance in
            crate::state::instances::load_instance_rows(&self.pool).await?
        {
            if processes.is_running(&instance.id).await? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
