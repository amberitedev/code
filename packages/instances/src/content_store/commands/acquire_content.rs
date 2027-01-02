use crate::content_hash::{FileHashes, copy_and_hash, temporary_file};
use crate::content_store::adapters::instance_place::InstancePlace;
use crate::content_store::{
    ContentStore, GetFileResult, StoreError, StoredFileHandle,
};
use copal_files::{Folder, can_be_hashed};
use copal_library::{LibraryError, Sha512};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tempfile::TempPath;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

impl ContentStore {
    /// The file with this hash, from the store or else from `download`, which puts it in
    /// [`staging`](Self::staging). One file is downloaded once at a time.
    pub async fn get_or_download<E: From<StoreError>>(
        &self,
        sha512: &str,
        download: impl Future<Output = Result<TempPath, E>> + Send,
    ) -> Result<GetFileResult, E> {
        let expected = sha512.parse().map_err(StoreError::from)?;
        let _acquisition = self.download_lock(sha512).lock().await;
        if let Some(stored_file) = self.lookup_replaceable(sha512).await {
            return Ok(GetFileResult {
                stored_file,
                reused: true,
            });
        }
        let file = download.await?;
        Ok(GetFileResult {
            stored_file: self.take(file, expected).await?,
            reused: false,
        })
    }

    /// Moves in a file of [`staging`](Self::staging), if it is the expected one.
    async fn take(
        &self,
        file: TempPath,
        expected: Sha512,
    ) -> Result<StoredFileHandle, StoreError> {
        let guard = self.lease().await;
        // Kept, so it is a plain file from here on. The library deletes what it does not take in.
        let staged = file.keep().map_err(|error| error.error)?;
        let name = staged
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(StoreError::Broken("invalid staging path"))?;
        let stored = self.library.take(name, Some(expected)).await?;
        Ok(Self::handle(stored, guard))
    }

    /// Where a file waits before it goes into the store, on the same disk.
    pub fn staging(&self) -> PathBuf {
        self.library.staging()
    }

    pub async fn store_file(
        &self,
        source: &Path,
    ) -> Result<StoredFileHandle, StoreError> {
        if let Some(stored_file) = self.find_file_by_path(source).await? {
            return Ok(stored_file);
        }
        let file = File::open(source).await?;
        let size = file.metadata().await?.len();
        self.store_open_file(file, size).await
    }

    /// Like [`store_file`](Self::store_file), for a file of an instance.
    pub(crate) async fn store_instance_file(
        &self,
        place: &InstancePlace,
    ) -> Result<StoredFileHandle, StoreError> {
        let file = place.open().await?;
        let size = file.metadata()?.len();
        can_be_hashed(size, &place.path)?;
        self.store_open_file(File::from_std(file), size).await
    }

    /// Like [`store_file`](Self::store_file), for the file at `path` in the open `folder` of an
    /// instance.
    pub(crate) async fn store_file_in(
        &self,
        folder: &Arc<Folder>,
        path: &str,
    ) -> Result<StoredFileHandle, StoreError> {
        let (folder, path) = (Arc::clone(folder), path.to_owned());
        self.store_instance_file(&InstancePlace { folder, path })
            .await
    }

    async fn store_open_file(
        &self,
        mut file: File,
        size: u64,
    ) -> Result<StoredFileHandle, StoreError> {
        let hashes = hash_open_file(&mut file, size).await?;
        if let Some(stored_file) = self.lookup_replaceable(&hashes.sha512).await
        {
            return Ok(stored_file);
        }
        self.add_file(file, &hashes).await
    }

    /// Like [`store_file`](Self::store_file), but reads the store's copy when there is one, and
    /// repairs it when it is damaged.
    pub async fn import_file(
        &self,
        source: &Path,
    ) -> Result<StoredFileHandle, StoreError> {
        let mut file = File::open(source).await?;
        let size = file.metadata().await?.len();
        let hashes = hash_open_file(&mut file, size).await?;
        self.add_file(file, &hashes).await
    }

    async fn add_file(
        &self,
        file: File,
        hashes: &FileHashes,
    ) -> Result<StoredFileHandle, StoreError> {
        self.require_staging_space(hashes.size)?;
        let file = file.into_std().await.take(hashes.size);
        let guard = self.lease().await;
        match self.library.add(file, Some(hashes.sha512.parse()?)).await {
            Ok(stored) => Ok(Self::handle(stored, guard)),
            Err(LibraryError::WrongContent { .. }) => {
                Err(StoreError::ChangedOutside("content changed while it was being imported; try again after closing the instance".into()))
            }
            Err(error) => Err(error.into()),
        }
    }

    pub async fn store_bytes(
        &self,
        bytes: impl AsRef<[u8]> + Send + 'static,
    ) -> Result<StoredFileHandle, StoreError> {
        let guard = self.lease().await;
        let stored = self.library.add(Cursor::new(bytes), None).await?;
        Ok(Self::handle(stored, guard))
    }

    /// A file next to the store, for what is on its way in.
    pub async fn temporary(&self) -> Result<(File, TempPath), StoreError> {
        Ok(temporary_file(Some(&self.staging())).await?)
    }

    pub fn require_staging_space(&self, size: u64) -> Result<(), StoreError> {
        if fs4::available_space(self.staging())?
            < size.saturating_add(64 * 1024 * 1024)
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::StorageFull,
                "there is not enough space to import this file into the shared content store",
            )
            .into());
        }
        Ok(())
    }
}

/// Hashes the file as large as it was when it was checked, and goes back to its start.
async fn hash_open_file(
    file: &mut File,
    size: u64,
) -> std::io::Result<FileHashes> {
    let now = (&mut *file).take(size);
    let hashes = copy_and_hash(now, &mut tokio::io::sink(), &|_| {}).await?;
    file.rewind().await?;
    Ok(hashes)
}
