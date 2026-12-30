use crate::ErrorKind;
use crate::state::InstanceFile;
use crate::state::content_store::adapters::filesystem::validate_parent_directories;
use crate::state::content_store::adapters::sqlite as catalog;
use crate::state::content_store::{
    ContentStore, FileContent, InstanceFileStorage, ReadableContent,
    StoredFileHandle, content_file_path, validate_digest,
    validate_instance_path, validate_relative,
};
use anyhow::bail;
use copal_library::Stored;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::OwnedRwLockReadGuard;
impl ContentStore {
    pub(in crate::state::content_store) fn handle(
        stored: Stored,
        guard: Arc<OwnedRwLockReadGuard<()>>,
    ) -> StoredFileHandle {
        StoredFileHandle {
            sha512: stored.sha512.to_string(),
            stored,
            _guard: guard,
        }
    }

    pub async fn lookup(
        &self,
        sha512: &str,
    ) -> crate::Result<Option<StoredFileHandle>> {
        let sha512 = sha512.parse()?;
        let guard = self.lease().await;
        let stored = self.library.get(sha512).await?;
        Ok(stored.map(|stored| Self::handle(stored, guard)))
    }

    /// Like [`lookup`](Self::lookup), but reads the whole file first: a damaged one is not there.
    /// For whoever is about to delete another copy of it.
    pub(crate) async fn lookup_checked(
        &self,
        sha512: &str,
    ) -> crate::Result<Option<StoredFileHandle>> {
        let sha512 = sha512.parse()?;
        let guard = self.lease().await;
        let stored = self.library.get_checked(sha512).await?;
        Ok(stored.map(|stored| Self::handle(stored, guard)))
    }

    /// Like [`lookup_checked`](Self::lookup_checked), for whoever has the content or can get it:
    /// one that cannot be read counts as not there, and storing the content again replaces it.
    pub(crate) async fn lookup_replaceable(
        &self,
        sha512: &str,
    ) -> Option<StoredFileHandle> {
        self.lookup_checked(sha512).await.unwrap_or_else(|error| {
            tracing::warn!(%sha512, "A stored file could not be looked up: {error}");
            None
        })
    }

    /// The stored file that `path` is itself.
    pub(crate) async fn find_file_by_path(
        &self,
        path: &Path,
    ) -> crate::Result<Option<StoredFileHandle>> {
        let Some(sha512) = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| validate_digest(name, 128).is_ok())
        else {
            return Ok(None);
        };
        let Some(stored_file) = self.lookup(sha512).await? else {
            return Ok(None);
        };
        let same = dunce::canonicalize(path)? == stored_file.path();
        Ok(same.then_some(stored_file))
    }

    pub async fn file_content(
        &self,
        file: &InstanceFile,
    ) -> crate::Result<FileContent> {
        let Some(binding) = catalog::file_storage(&self.pool, &file.id).await?
        else {
            return Ok(FileContent::Unmanaged);
        };
        self.file_content_with_binding(binding).await
    }

    pub(crate) async fn file_content_with_binding(
        &self,
        binding: InstanceFileStorage,
    ) -> crate::Result<FileContent> {
        let stored_file = self.lookup(&binding.blob_sha512).await?;
        Ok(match stored_file {
            Some(stored_file) => FileContent::Stored {
                storage: binding,
                stored_file,
            },
            None => FileContent::Damaged(binding),
        })
    }

    pub async fn read_path(
        &self,
        file: &InstanceFile,
        instance_path: &str,
    ) -> crate::Result<ReadableContent> {
        match self.file_content(file).await? {
            FileContent::Stored { stored_file, .. } => {
                return Ok(ReadableContent::Stored(stored_file));
            }
            FileContent::Damaged(_) => {
                bail!(ErrorKind::ContentStoreError(format!(
                    "{} needs repair or re-import",
                    file.relative_path
                )));
            }
            FileContent::Unmanaged => {}
        }
        validate_instance_path(instance_path)?;
        let relative_path = content_file_path(file);
        validate_relative(&relative_path)?;
        let path = self.instance_path(instance_path, &relative_path).await?;
        if !tokio::fs::symlink_metadata(&path).await?.is_file() {
            bail!(ErrorKind::ContentStoreError(
                "only regular content files can be read".into()
            ));
        }
        Ok(ReadableContent::Local(path))
    }

    pub(crate) async fn instance_path(
        &self,
        instance_path: &str,
        relative_path: &str,
    ) -> crate::Result<PathBuf> {
        validate_instance_path(instance_path)?;
        if !relative_path.is_empty() {
            validate_relative(relative_path)?;
        }
        let base = self.profiles.join(instance_path);
        let destination = base.join(relative_path);
        validate_parent_directories(&self.profiles, &destination).await?;
        Ok(destination)
    }
}
