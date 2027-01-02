use crate::InstanceFile;
use crate::content_store::adapters::filesystem::validate_parent_directories;
use crate::content_store::adapters::instance_place::InstancePlace;
use crate::content_store::adapters::sqlite as catalog;
use crate::content_store::{
    ContentStore, FileContent, InstanceFileStorage, ReadableContent,
    StoreError, StoredFileHandle, content_file_path, validate_digest,
    validate_instance_path, validate_relative,
};
use copal_files::Folder;
use copal_library::Stored;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::OwnedRwLockReadGuard;
impl ContentStore {
    pub(in crate::content_store) fn handle(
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
    ) -> Result<Option<StoredFileHandle>, StoreError> {
        let sha512 = sha512.parse()?;
        let guard = self.lease().await;
        let stored = self.library.get(sha512).await?;
        Ok(stored.map(|stored| Self::handle(stored, guard)))
    }

    /// Like [`lookup`](Self::lookup), but reads the whole file first: a damaged one is not there.
    /// For whoever is about to delete another copy of it.
    pub async fn lookup_checked(
        &self,
        sha512: &str,
    ) -> Result<Option<StoredFileHandle>, StoreError> {
        let sha512 = sha512.parse()?;
        let guard = self.lease().await;
        let stored = self.library.get_checked(sha512).await?;
        Ok(stored.map(|stored| Self::handle(stored, guard)))
    }

    /// Like [`lookup_checked`](Self::lookup_checked), for whoever has the content or can get it:
    /// one that cannot be read counts as not there, and storing the content again replaces it.
    pub async fn lookup_replaceable(
        &self,
        sha512: &str,
    ) -> Option<StoredFileHandle> {
        self.lookup_checked(sha512).await.unwrap_or_else(|error| {
            tracing::warn!(%sha512, "A stored file could not be looked up: {error}");
            None
        })
    }

    /// The stored file that `path` is itself.
    pub async fn find_file_by_path(
        &self,
        path: &Path,
    ) -> Result<Option<StoredFileHandle>, StoreError> {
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
    ) -> Result<FileContent, StoreError> {
        let Some(binding) = catalog::file_storage(&self.pool, &file.id).await?
        else {
            return Ok(FileContent::Unmanaged);
        };
        self.file_content_with_binding(binding).await
    }

    pub async fn file_content_with_binding(
        &self,
        binding: InstanceFileStorage,
    ) -> Result<FileContent, StoreError> {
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
    ) -> Result<ReadableContent, StoreError> {
        match self.file_content(file).await? {
            FileContent::Stored { stored_file, .. } => {
                return Ok(ReadableContent::Stored(stored_file));
            }
            FileContent::Damaged(_) => {
                return Err(StoreError::Damaged(file.relative_path.clone()));
            }
            FileContent::Unmanaged => {}
        }
        validate_instance_path(instance_path)?;
        let relative_path = content_file_path(file);
        validate_relative(&relative_path)?;
        Ok(ReadableContent::Local {
            root: self.profiles.join(instance_path),
            path: relative_path,
        })
    }

    /// The place of a file in an instance's folder, which may not be there yet. A link or a file
    /// in place of a folder above it is refused here with its name.
    pub(crate) async fn instance_place(
        &self,
        instance_path: &str,
        relative_path: &str,
    ) -> Result<InstancePlace, StoreError> {
        validate_relative(relative_path)?;
        self.instance_path(instance_path, relative_path).await?;
        Ok(InstancePlace {
            folder: Arc::new(Folder::open(&self.profiles)?),
            path: format!("{instance_path}/{relative_path}"),
        })
    }

    /// A path by name, checked only now. For a file the game or server can change meanwhile, use
    /// [`instance_place`](Self::instance_place).
    pub async fn instance_path(
        &self,
        instance_path: &str,
        relative_path: &str,
    ) -> Result<PathBuf, StoreError> {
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
