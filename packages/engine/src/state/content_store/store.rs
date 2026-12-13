use super::{
    InstanceFileStorage, StoredFileMetadata,
    adapters::verified_files::VerifiedFiles,
};
use crate::ErrorKind;
use crate::state::DirectoryInfo;
use anyhow::bail;
use fs4::tokio::AsyncFileExt;
use rsfx::Semaphore;
use rsfx::sql_sqlite::SqliteClient;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs::{self, File};
use tokio::sync::{Mutex, OwnedRwLockReadGuard, RwLock};
pub struct ContentStore {
    pub(crate) root: PathBuf,
    pub(crate) staging: PathBuf,
    pub(crate) profiles: PathBuf,
    pub(crate) pool: SqliteClient,
    pub(super) cleanup_lock: Arc<RwLock<()>>,
    pub(crate) runtime_cache_lock: RwLock<()>,
    /// Per Java major, held while it installs, with the Java the last install put in place.
    pub(crate) java_installs:
        dashmap::DashMap<u32, Arc<Mutex<Option<PathBuf>>>>,
    pub(super) download_locks: [Mutex<()>; 64],
    pub(super) publish_locks: [Mutex<()>; 64],
    /// Held by content changes and launches, one at a time.
    pub(crate) files_lock: Semaphore,
    pub(super) verified_files: VerifiedFiles,
    _process_lock: File,
}

impl ContentStore {
    /// Runs `work` holding the store's files. Boxed: it is often a whole change.
    pub(crate) fn with_files<F: Future>(
        &self,
        work: F,
    ) -> impl Future<Output = F::Output> {
        self.files_lock.with_permit(Box::pin(work))
    }

    pub(crate) async fn lock_process(
        settings_dir: &Path,
    ) -> crate::Result<File> {
        fs::create_dir_all(settings_dir).await?;
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(settings_dir.join("store.lock"))
            .await?;
        match file.try_lock() {
            Ok(()) => {}
            Err(fs4::TryLockError::WouldBlock) => {
                bail!(ErrorKind::ContentStoreError(
                    "another Amberite process is using this data folder".into(),
                ));
            }
            Err(fs4::TryLockError::Error(error)) => return Err(error.into()),
        }
        Ok(file)
    }

    pub(crate) async fn new(
        dirs: &DirectoryInfo,
        pool: SqliteClient,
        process_lock: File,
    ) -> crate::Result<Self> {
        fs::create_dir_all(dirs.content_store_dir()).await?;
        fs::create_dir_all(dirs.store_staging_dir()).await?;
        fs::create_dir_all(dirs.instances_dir()).await?;
        Ok(Self {
            root: fs::canonicalize(dirs.content_store_dir()).await?,
            staging: fs::canonicalize(dirs.store_staging_dir()).await?,
            profiles: fs::canonicalize(dirs.instances_dir()).await?,
            pool,
            cleanup_lock: Arc::new(RwLock::new(())),
            runtime_cache_lock: RwLock::new(()),
            java_installs: dashmap::DashMap::default(),
            download_locks: std::array::from_fn(|_| Mutex::new(())),
            publish_locks: std::array::from_fn(|_| Mutex::new(())),
            files_lock: Semaphore::new(1),
            verified_files: VerifiedFiles::default(),
            _process_lock: process_lock,
        })
    }

    pub async fn lease(&self) -> Arc<OwnedRwLockReadGuard<()>> {
        Arc::new(self.cleanup_lock.clone().read_owned().await)
    }

    pub(super) fn download_lock(&self, key: &str) -> &Mutex<()> {
        Self::key_lock(&self.download_locks, key)
    }

    pub(super) fn publish_lock(&self, sha512: &str) -> &Mutex<()> {
        Self::key_lock(&self.publish_locks, sha512)
    }

    fn key_lock<'a>(locks: &'a [Mutex<()>], key: &str) -> &'a Mutex<()> {
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        &locks[hasher.finish() as usize % locks.len()]
    }
}

#[derive(Clone, Debug)]
pub struct StoredFileHandle {
    pub metadata: StoredFileMetadata,
    pub path: PathBuf,
    pub(super) _guard: Arc<OwnedRwLockReadGuard<()>>,
}

#[derive(Clone, Debug)]
pub(crate) struct StoredFileRecord {
    pub metadata: StoredFileMetadata,
    pub path: PathBuf,
    pub(super) _guard: Arc<OwnedRwLockReadGuard<()>>,
}

#[derive(Clone, Debug)]
pub enum FileContent {
    Unmanaged,
    Stored {
        storage: InstanceFileStorage,
        stored_file: StoredFileHandle,
    },
    Damaged(InstanceFileStorage),
}

#[derive(Clone, Debug)]
pub enum ReadableContent {
    Local(PathBuf),
    Stored(StoredFileHandle),
}

impl ReadableContent {
    pub fn path(&self) -> &Path {
        match self {
            Self::Local(path) => path,
            Self::Stored(stored_file) => &stored_file.path,
        }
    }
}

pub struct GetFileResult {
    pub stored_file: StoredFileHandle,
    pub reused: bool,
}
