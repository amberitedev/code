use super::{
    InstanceFileStorage, StoreError, adapters::verified_files::VerifiedFiles,
};
use crate::state::DirectoryInfo;
use crate::util::io::open_instance_folder;
use copal_library::{Library, Stored};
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
    /// The files, each kept once. Who uses them is in the engine's own database, in the same
    /// transactions as what uses them, and the library hears it before anything is deleted.
    pub(super) library: Library,
    pub(crate) profiles: PathBuf,
    pub(crate) pool: SqliteClient,
    pub(super) cleanup_lock: Arc<RwLock<()>>,
    /// Held by a clean-up, so that another waits for it. The engine starts one by itself.
    pub(super) cleaning: Mutex<()>,
    /// Held while the library is told who uses what, so that an older list never comes last.
    pub(super) settling: Mutex<()>,
    pub(crate) runtime_cache_lock: RwLock<()>,
    pub(super) download_locks: [Mutex<()>; 64],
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
    ) -> Result<File, StoreError> {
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
                return Err(StoreError::InUse);
            }
            Err(fs4::TryLockError::Error(error)) => return Err(error.into()),
        }
        Ok(file)
    }

    pub(crate) async fn new(
        dirs: &DirectoryInfo,
        pool: SqliteClient,
        process_lock: File,
    ) -> Result<Self, StoreError> {
        fs::create_dir_all(dirs.content_store_dir()).await?;
        fs::create_dir_all(dirs.instances_dir()).await?;
        let root = dunce::canonicalize(dirs.content_store_dir())?;
        // Where the files were before the library kept them, some perhaps nowhere else.
        let (before, files) = (root.join("objects"), root.join("files"));
        if fs::try_exists(&before).await? {
            if fs::try_exists(&files).await? {
                tracing::warn!(path = %before.display(), "The files in here are not used any more");
            } else {
                fs::rename(before, files).await?;
            }
        }
        Ok(Self {
            library: Library::open(&root).await?,
            profiles: fs::canonicalize(dirs.instances_dir()).await?,
            pool,
            cleanup_lock: Arc::new(RwLock::new(())),
            cleaning: Mutex::new(()),
            settling: Mutex::new(()),
            runtime_cache_lock: RwLock::new(()),
            download_locks: std::array::from_fn(|_| Mutex::new(())),
            files_lock: Semaphore::new(1),
            verified_files: VerifiedFiles::default(),
            _process_lock: process_lock,
        })
    }

    pub async fn lease(&self) -> Arc<OwnedRwLockReadGuard<()>> {
        Arc::new(self.cleanup_lock.clone().read_owned().await)
    }

    pub(super) fn download_lock(&self, key: &str) -> &Mutex<()> {
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        &self.download_locks
            [hasher.finish() as usize % self.download_locks.len()]
    }
}

/// A file in the store. While one is held, cleanup deletes nothing.
#[derive(Clone, Debug)]
pub struct StoredFileHandle {
    pub sha512: String,
    pub(super) stored: Stored,
    pub(super) _guard: Arc<OwnedRwLockReadGuard<()>>,
}

impl StoredFileHandle {
    pub fn path(&self) -> &Path {
        &self.stored.path
    }

    pub fn size(&self) -> u64 {
        self.stored.size
    }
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
    /// The file at `path` in the instance folder `root`, where the game or server writes too.
    Local {
        root: PathBuf,
        path: String,
    },
    Stored(StoredFileHandle),
}

impl ReadableContent {
    /// Opens it without following a link the game or server put in its place.
    pub fn open(&self) -> std::io::Result<std::fs::File> {
        match self {
            Self::Local { root, path } => open_instance_folder(root)?
                .open_file(path)?
                .map(cap_std::fs::File::into_std)
                .ok_or_else(|| std::io::ErrorKind::NotFound.into()),
            Self::Stored(stored_file) => {
                std::fs::File::open(stored_file.path())
            }
        }
    }
}

pub struct GetFileResult {
    pub stored_file: StoredFileHandle,
    pub reused: bool,
}
