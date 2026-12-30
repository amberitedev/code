use crate::content::{Checked, Sha512};
use copal_files::{Folder, StagedFile};
use rsfx::platform_error::PlatformError;
use rsfx::sql::{SqlError, Transaction};
use rsfx_sql_sqlite::sqlite_client::{self, SqliteClient, SqliteClientConfig};
use rsfx_sql_sqlite::sqlite_migrator::{self, MigratorError, MigratorOptions};
use sqlx::Sqlite;
use std::collections::{HashMap, HashSet};
use std::fs::{File, TryLockError};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, Weak};

const FILES: &str = "files";
/// Files on their way in. Emptied when the library opens.
const STAGING: &str = "staging";
/// Copies that turned out not to be what their name says.
const DAMAGED: &str = "damaged";

/// What a copy of a library's folder can leave out: the library makes it again. With the database
/// go the owners.
pub const REBUILT: [&str; 5] = [
    "library.db",
    "library.db-shm",
    "library.db-wal",
    "library.lock",
    STAGING,
];

/// `used` counts up: the higher, the later the file was added or let go of.
const SCHEMA: &str = "
CREATE TABLE blobs (
    sha512 TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    used INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX blobs_used ON blobs (used);
CREATE TABLE refs (
    owner TEXT NOT NULL,
    sha512 TEXT NOT NULL,
    PRIMARY KEY (owner, sha512)
) STRICT, WITHOUT ROWID;
CREATE INDEX refs_sha512 ON refs (sha512);
";

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error("another program is using the library at {}", .0.display())]
    InUse(PathBuf),
    #[error("{0:?} is not a SHA-512")]
    NotSha512(String),
    #[error("the content is {found}, not {expected}")]
    WrongContent { expected: Sha512, found: Sha512 },
    /// Add its content again to repair it.
    #[error("the library's copy of {0} is damaged or gone")]
    Damaged(Sha512),
    #[error(transparent)]
    Disk(#[from] PlatformError),
    #[error(transparent)]
    Database(#[from] SqlError),
    #[error(transparent)]
    Schema(#[from] MigratorError),
}

/// A folder of files, each kept once. A file is kept while an owner has it, and after that until
/// [`collect`](Self::collect) needs the room.
///
/// An owner is any name the caller picks. The library's database is its own, so record an owner
/// before what makes it one, and let go only once that is gone: a crash in between keeps a file
/// too long and never loses one.
pub struct Library {
    root: PathBuf,
    folder: Arc<Folder>,
    sql: SqliteClient,
    /// Held while a file is put in, handed out, given an owner or deleted, so none is deleted as
    /// it is handed out.
    turn: Arc<tokio::sync::Mutex<()>>,
    handed_out: Mutex<HashMap<Sha512, Weak<()>>>,
    _lock: File,
}

/// A file in the library, not deleted while this or a clone of it is held.
#[derive(Clone, Debug)]
pub struct Stored {
    pub sha512: Sha512,
    pub size: u64,
    /// For reading only.
    pub path: PathBuf,
    _held: Arc<()>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Usage {
    pub files: u64,
    pub bytes: u64,
}

/// What [`Library::collect`] deleted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Collected {
    pub files: u64,
    pub bytes: u64,
}

impl Library {
    /// Open the library in `root`, creating it when missing. One program has it open at a time.
    pub async fn open(root: &Path) -> Result<Self, LibraryError> {
        let root = root.to_owned();
        let (root, folder, lock) = blocking(move || {
            let lock = lock(&root)?;
            let folder = prepare(&root).map_err(disk("open"))?;
            Ok::<_, LibraryError>((root, folder, lock))
        })
        .await?;
        let sql = sqlite_client::make(SqliteClientConfig {
            filename: root.join("library.db"),
            ..SqliteClientConfig::default()
        })
        .await?;
        let schema = sqlite_migrator::from_record([("1_init", SCHEMA)]);
        sqlite_migrator::run(&sql, MigratorOptions::new(schema)).await?;
        let library = Self {
            root,
            folder: Arc::new(folder),
            sql,
            turn: Arc::default(),
            handed_out: Mutex::default(),
            _lock: lock,
        };
        library.take_up_unknown_files().await?;
        Ok(library)
    }

    /// The files of a library whose database was lost, or that something else put there: some are
    /// perhaps nowhere else.
    async fn take_up_unknown_files(&self) -> Result<(), LibraryError> {
        let folder = Arc::clone(&self.folder);
        let found = blocking(move || files_in(&folder))
            .await
            .map_err(disk("open"))?;
        let known: HashSet<String> =
            sqlx::query_scalar("SELECT sha512 FROM blobs")
                .fetch_all(&self.sql)
                .await
                .map_err(SqlError::from)?
                .into_iter()
                .collect();
        self.sql
            .with_transaction(async |tx| {
                for (sha512, size) in found {
                    if !known.contains(&sha512.to_string()) {
                        save(tx, sha512, size).await?;
                    }
                }
                Ok::<_, SqlError>(())
            })
            .await?;
        Ok(())
    }

    /// The file with this content, or `None` when the library does not have it. A file whose size
    /// changed counts as not there. Its bytes are checked when it is placed, and from then on a
    /// damaged one counts as not there either.
    pub async fn get(
        &self,
        sha512: Sha512,
    ) -> Result<Option<Stored>, LibraryError> {
        let _turn = self.turn.lock().await;
        let size: Option<i64> =
            sqlx::query_scalar("SELECT size FROM blobs WHERE sha512 = ?")
                .bind(sha512.to_string())
                .fetch_optional(&self.sql)
                .await
                .map_err(SqlError::from)?;
        let Some(size) = size.map(i64::cast_unsigned) else {
            return Ok(None);
        };
        let folder = Arc::clone(&self.folder);
        let found = blocking(move || folder.metadata(&path_of(sha512))).await;
        Ok(match found {
            Ok(found) if found.is_file() && found.len() == size => {
                Some(self.hand_out(sha512, size))
            }
            Ok(_) => None,
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(disk("get")(error)),
        })
    }

    /// Like [`get`](Self::get), but reads the whole file first, for whoever is about to delete
    /// another copy of it.
    pub async fn get_checked(
        &self,
        sha512: Sha512,
    ) -> Result<Option<Stored>, LibraryError> {
        let Some(stored) = self.get(sha512).await? else {
            return Ok(None);
        };
        let folder = Arc::clone(&self.folder);
        let good = blocking(move || holds(&folder, &path_of(sha512), sha512))
            .await
            .map_err(disk("get_checked"))?;
        if good {
            return Ok(Some(stored));
        }
        self.set_aside(sha512).await?;
        self.get(sha512).await
    }

    /// Put `content` in the library, or find that it is already there. Content that is not
    /// `expected` is refused. A damaged copy is replaced by this one.
    pub async fn add(
        &self,
        content: impl Read + Send + 'static,
        expected: Option<Sha512>,
    ) -> Result<Stored, LibraryError> {
        let staged = Staged {
            folder: Arc::clone(&self.folder),
            path: format!("{STAGING}/{}", uuid::Uuid::new_v4().simple()),
        };
        let (staged, size, sha512) = blocking(move || {
            let (file, size, sha512) =
                stage_checked(&staged.folder, &staged.path, content, expected)?;
            file.place().map_err(disk("add"))?;
            Ok::<_, LibraryError>((staged, size, sha512))
        })
        .await?;
        self.keep(staged, size, sha512).await
    }

    /// Where to write a file for [`take`](Self::take).
    pub fn staging(&self) -> PathBuf {
        self.root.join(STAGING)
    }

    /// Like [`add`](Self::add), for a file already written and synced as `name` in
    /// [`staging`](Self::staging): it is moved in, not copied. It is gone from there afterwards.
    pub async fn take(
        &self,
        name: &str,
        expected: Option<Sha512>,
    ) -> Result<Stored, LibraryError> {
        let staged = Staged {
            folder: Arc::clone(&self.folder),
            path: format!("{STAGING}/{name}"),
        };
        let (staged, size, sha512) = blocking(move || {
            let file = staged
                .folder
                .open_file(&staged.path)
                .and_then(|file| file.ok_or(io::ErrorKind::NotFound.into()))
                .map_err(disk("take"))?;
            let mut content = Checked::new(file, expected);
            let read = io::copy(&mut content, &mut io::sink());
            let size = checked(read, "take", &content, expected)?;
            Ok::<_, LibraryError>((staged, size, content.sha512()))
        })
        .await?;
        self.keep(staged, size, sha512).await
    }

    async fn keep(
        &self,
        staged: Staged,
        size: u64,
        sha512: Sha512,
    ) -> Result<Stored, LibraryError> {
        let turn = Arc::clone(&self.turn).lock_owned().await;
        // The row goes first. A crash after it leaves a row without a file, which counts as not
        // there. The other way round leaves a file that nothing knows of.
        self.sql
            .with_transaction(async |tx| save(tx, sha512, size).await)
            .await?;
        let turn = blocking(move || {
            let (folder, path) = (&staged.folder, path_of(sha512));
            if !holds(folder, &path, sha512).unwrap_or(false) {
                folder.rename(&staged.path, &path)?;
                folder.sync_beside(&path)?;
            }
            Ok::<_, io::Error>(turn)
        })
        .await
        .map_err(disk("add"))?;
        let stored = self.hand_out(sha512, size);
        drop(turn);
        Ok(stored)
    }

    /// Write a copy of `stored` to `path` in `folder`, over what is there. When the library's copy
    /// is damaged, what is there stays. `path` is one that [`copal_files::clean`] returned.
    /// Cancelled, it does not place it any more.
    pub async fn place(
        &self,
        stored: &Stored,
        folder: &Arc<Folder>,
        path: &str,
    ) -> Result<(), LibraryError> {
        let (from, to) = (Arc::clone(&self.folder), Arc::clone(folder));
        let (sha512, target) = (stored.sha512, path.to_owned());
        let placed = blocking(move || {
            let file = from
                .open_file(&path_of(sha512))
                .map_err(disk("place"))?
                .ok_or(LibraryError::Damaged(sha512))?;
            match stage_checked(&to, &target, file, Some(sha512)) {
                Ok((staged, ..)) => Ok(staged),
                Err(LibraryError::WrongContent { .. }) => {
                    Err(LibraryError::Damaged(sha512))
                }
                Err(error) => Err(error),
            }
        })
        .await;
        if let Err(LibraryError::Damaged(_)) = placed {
            self.set_aside(sha512).await?;
        }
        // On this task: after a cancel another thread would still place it.
        placed?.place().map_err(disk("place"))?;
        let (folder, path) = (Arc::clone(folder), path.to_owned());
        blocking(move || folder.sync_beside(&path))
            .await
            .map_err(disk("place"))
    }

    /// Moves a damaged copy aside, so that whoever needs the file gets its content anew.
    async fn set_aside(&self, sha512: Sha512) -> Result<(), LibraryError> {
        let turn = Arc::clone(&self.turn).lock_owned().await;
        let folder = Arc::clone(&self.folder);
        let (_turn, damaged) = blocking(move || {
            let path = path_of(sha512);
            let damaged = !holds(&folder, &path, sha512)?;
            if damaged && folder.exists(&path) {
                folder.rename(&path, &format!("{DAMAGED}/{sha512}"))?;
            }
            Ok::<_, io::Error>((turn, damaged))
        })
        .await
        .map_err(disk("set_aside"))?;
        if damaged {
            self.forget(sha512).await?;
        }
        Ok(())
    }

    async fn forget(&self, sha512: Sha512) -> Result<(), LibraryError> {
        sqlx::query("DELETE FROM blobs WHERE sha512 = ?")
            .bind(sha512.to_string())
            .execute(&self.sql)
            .await
            .map_err(SqlError::from)?;
        Ok(())
    }

    /// Make `owner` an owner of `files` too. Hold their [`Stored`] until this is done.
    pub async fn retain(
        &self,
        owner: &str,
        files: &[Sha512],
    ) -> Result<(), LibraryError> {
        let _turn = self.turn.lock().await;
        self.sql
            .with_transaction(async |tx| {
                for sha512 in files {
                    add_owner(tx, owner, *sha512).await?;
                }
                Ok::<_, SqlError>(())
            })
            .await?;
        Ok(())
    }

    /// `owner` no longer uses `files`.
    pub async fn release(
        &self,
        owner: &str,
        files: &[Sha512],
    ) -> Result<(), LibraryError> {
        let _turn = self.turn.lock().await;
        self.sql
            .with_transaction(async |tx| {
                for sha512 in files {
                    remove_owner(tx, owner, *sha512).await?;
                }
                Ok::<_, SqlError>(())
            })
            .await?;
        Ok(())
    }

    /// Make `files` all that `owner` uses. With none, the owner is gone. Hold the [`Stored`] of
    /// those that are new until this is done.
    pub async fn replace(
        &self,
        owner: &str,
        files: &HashSet<Sha512>,
    ) -> Result<(), LibraryError> {
        let _turn = self.turn.lock().await;
        self.sql
            .with_transaction(async |tx| {
                let had: Vec<String> = sqlx::query_scalar(
                    "SELECT sha512 FROM refs WHERE owner = ?",
                )
                .bind(owner)
                .fetch_all(&mut *tx)
                .await
                .map_err(SqlError::from)?;
                let had = had
                    .iter()
                    .map(|sha512| sha512.parse())
                    .collect::<Result<HashSet<Sha512>, _>>()?;
                for sha512 in had.difference(files) {
                    remove_owner(tx, owner, *sha512).await?;
                }
                for sha512 in files.difference(&had) {
                    add_owner(tx, owner, *sha512).await?;
                }
                Ok::<_, LibraryError>(())
            })
            .await
    }

    /// Everyone who uses a file, to let go of those a crash left behind. Do that, and
    /// [`replace`](Self::replace) what the others use, before anything else: later, an owner may be
    /// one whose own record is still to come, and a library that lost its database has no owners.
    pub async fn owners(&self) -> Result<Vec<String>, LibraryError> {
        let owners = sqlx::query_scalar(
            "SELECT DISTINCT owner FROM refs ORDER BY owner",
        )
        .fetch_all(&self.sql)
        .await
        .map_err(SqlError::from)?;
        Ok(owners)
    }

    pub async fn usage(&self) -> Result<Usage, LibraryError> {
        let (files, bytes): (i64, i64) = sqlx::query_as(
            "SELECT count(*), coalesce(sum(size), 0) FROM blobs",
        )
        .fetch_one(&self.sql)
        .await
        .map_err(SqlError::from)?;
        Ok(Usage {
            files: files.cast_unsigned(),
            bytes: bytes.cast_unsigned(),
        })
    }

    /// The files without an owner and their sizes, the longest unused first.
    pub async fn unused(&self) -> Result<Vec<(Sha512, u64)>, LibraryError> {
        let unused: Vec<(String, i64)> = sqlx::query_as(
            "SELECT sha512, size FROM blobs
            WHERE NOT EXISTS (SELECT 1 FROM refs WHERE refs.sha512 = blobs.sha512)
            ORDER BY used",
        )
        .fetch_all(&self.sql)
        .await
        .map_err(SqlError::from)?;
        unused
            .into_iter()
            .map(|(sha512, size)| Ok((sha512.parse()?, size.cast_unsigned())))
            .collect()
    }

    /// Delete files without an owner, the longest unused first, until at most `keep_bytes` of those
    /// that can be deleted are left.
    ///
    /// The library's copy may be the last one there is, so only files that `can_download` returns
    /// are deleted. It is asked once, and only when there may be something to delete. When it
    /// cannot find out, it returns none.
    pub async fn collect(
        &self,
        keep_bytes: u64,
        can_download: impl AsyncFnOnce(Vec<Sha512>) -> HashSet<Sha512>,
    ) -> Result<Collected, LibraryError> {
        let mut unused = self.unused().await?;
        let bytes = |files: &[(Sha512, u64)]| -> u64 {
            files.iter().map(|(_, size)| size).sum()
        };
        let mut collected = Collected::default();
        if bytes(&unused) <= keep_bytes {
            return Ok(collected);
        }
        let asked = unused.iter().map(|(sha512, _)| *sha512).collect();
        let downloadable = can_download(asked).await;
        unused.retain(|(sha512, _)| downloadable.contains(sha512));
        let mut left = bytes(&unused);
        for (sha512, size) in unused {
            if left <= keep_bytes {
                break;
            }
            if self.delete_unused(sha512).await? {
                left -= size;
                collected.files += 1;
                collected.bytes += size;
            }
        }
        Ok(collected)
    }

    /// Whether it was deleted: someone may have started to use it, or another program has it open.
    async fn delete_unused(
        &self,
        sha512: Sha512,
    ) -> Result<bool, LibraryError> {
        let turn = Arc::clone(&self.turn).lock_owned().await;
        if self.is_handed_out(sha512) {
            return Ok(false);
        }
        let unused: bool = sqlx::query_scalar(
            "SELECT NOT EXISTS (SELECT 1 FROM refs WHERE sha512 = ?)",
        )
        .bind(sha512.to_string())
        .fetch_one(&self.sql)
        .await
        .map_err(SqlError::from)?;
        if !unused {
            return Ok(false);
        }
        let folder = Arc::clone(&self.folder);
        let removed = blocking(move || {
            let path = path_of(sha512);
            folder.remove(&path)?;
            folder.sync_beside(&path)?;
            Ok::<_, io::Error>(turn)
        })
        .await;
        let _turn = match removed {
            Ok(turn) => turn,
            Err(error) => {
                tracing::warn!(%sha512, %error, "An unused file could not be deleted");
                return Ok(false);
            }
        };
        self.forget(sha512).await?;
        Ok(true)
    }

    fn hand_out(&self, sha512: Sha512, size: u64) -> Stored {
        let mut handed_out = self
            .handed_out
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        handed_out.retain(|_, held| held.strong_count() > 0);
        let held = handed_out
            .get(&sha512)
            .and_then(Weak::upgrade)
            .unwrap_or_default();
        handed_out.insert(sha512, Arc::downgrade(&held));
        Stored {
            sha512,
            size,
            path: self.root.join(path_of(sha512)),
            _held: held,
        }
    }

    fn is_handed_out(&self, sha512: Sha512) -> bool {
        self.handed_out
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&sha512)
            .is_some_and(|held| held.strong_count() > 0)
    }
}

/// A file on its way in, which goes away again when it gets no further.
struct Staged {
    folder: Arc<Folder>,
    path: String,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = self.folder.remove(&self.path);
    }
}

/// Where a file is, below the library's folder.
fn path_of(sha512: Sha512) -> String {
    let name = sha512.to_string();
    format!("{FILES}/{}/{name}", &name[..2])
}

fn lock(root: &Path) -> Result<File, LibraryError> {
    let file = std::fs::create_dir_all(root)
        .and_then(|()| {
            File::options()
                .create(true)
                .truncate(false)
                .write(true)
                .open(root.join("library.lock"))
        })
        .map_err(disk("open"))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => {
            Err(LibraryError::InUse(root.to_owned()))
        }
        Err(TryLockError::Error(error)) => Err(disk("open")(error)),
    }
}

fn prepare(root: &Path) -> io::Result<Folder> {
    let folder = Folder::open(root)?;
    if let Err(error) = folder.remove(STAGING) {
        tracing::warn!(%error, "Some files that were on their way in could not be deleted");
    }
    folder.create_dir_all(STAGING)?;
    folder.create_dir_all(FILES)?;
    folder.create_dir_all(DAMAGED)?;
    Ok(folder)
}

fn files_in(folder: &Folder) -> io::Result<Vec<(Sha512, u64)>> {
    let mut found = Vec::new();
    for group in folder.open_dir(Some(FILES))?.entries()? {
        let group = group?;
        if !group.file_type()?.is_dir() {
            continue;
        }
        let files = match group.open_dir().and_then(|group| group.entries()) {
            Ok(files) => files,
            // The others are still good, and those of this one too when it can be read again.
            Err(error) => {
                tracing::warn!(?group, %error, "Some of the library's files could not be looked at");
                continue;
            }
        };
        for file in files {
            let (name, metadata) = match file
                .and_then(|file| Ok((file.file_name(), file.metadata()?)))
            {
                Ok(file) => file,
                Err(error) => {
                    tracing::warn!(?group, %error, "One of the library's files could not be looked at");
                    continue;
                }
            };
            let sha512 = name.to_str().and_then(|name| name.parse().ok());
            if let Some(sha512) = sha512
                && metadata.is_file()
            {
                found.push((sha512, metadata.len()));
            }
        }
    }
    Ok(found)
}

/// Whether the file at `path` is what its name says. Failing to read it, as when another program
/// holds it, says nothing about that and is an error.
fn holds(folder: &Folder, path: &str, sha512: Sha512) -> io::Result<bool> {
    let file = match folder.open_file(path) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(false),
        // Something else than a plain file.
        Err(error) if error.kind() == io::ErrorKind::InvalidInput => {
            return Ok(false);
        }
        Err(error) => return Err(error),
    };
    let mut content = Checked::new(file, Some(sha512));
    match io::copy(&mut content, &mut io::sink()) {
        Ok(_) => Ok(true),
        Err(_) if content.wrong().is_some() => Ok(false),
        Err(error) => Err(error),
    }
}

/// Write `content` whole beside `path`, and nothing when it is not `expected`.
fn stage_checked(
    folder: &Folder,
    path: &str,
    content: impl Read,
    expected: Option<Sha512>,
) -> Result<(StagedFile, u64, Sha512), LibraryError> {
    let mut content = Checked::new(content, expected);
    let staged = folder.stage(path, &mut content);
    let (staged, size) = checked(staged, "write", &content, expected)?;
    Ok((staged, size, content.sha512()))
}

/// What came of reading all of `content`, unless it was not `expected`.
fn checked<R: Read, T>(
    read: io::Result<T>,
    method: &'static str,
    content: &Checked<R>,
    expected: Option<Sha512>,
) -> Result<T, LibraryError> {
    if let (Some(expected), Some(found)) = (expected, content.wrong()) {
        return Err(LibraryError::WrongContent { expected, found });
    }
    read.map_err(disk(method))
}

async fn save(
    tx: &mut Transaction<Sqlite>,
    sha512: Sha512,
    size: u64,
) -> Result<(), SqlError> {
    sqlx::query(
        "INSERT INTO blobs (sha512, size, used)
        VALUES (?, ?, (SELECT coalesce(max(used), 0) + 1 FROM blobs))
        ON CONFLICT (sha512) DO UPDATE SET size = excluded.size, used = excluded.used",
    )
    .bind(sha512.to_string())
    .bind(size.cast_signed())
    .execute(&mut *tx)
    .await?;
    Ok(())
}

async fn add_owner(
    tx: &mut Transaction<Sqlite>,
    owner: &str,
    sha512: Sha512,
) -> Result<(), SqlError> {
    sqlx::query("INSERT OR IGNORE INTO refs (owner, sha512) VALUES (?, ?)")
        .bind(owner)
        .bind(sha512.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(())
}

async fn remove_owner(
    tx: &mut Transaction<Sqlite>,
    owner: &str,
    sha512: Sha512,
) -> Result<(), SqlError> {
    let sha512 = sha512.to_string();
    sqlx::query("DELETE FROM refs WHERE owner = ? AND sha512 = ?")
        .bind(owner)
        .bind(&sha512)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE blobs SET used = (SELECT max(used) + 1 FROM blobs) WHERE sha512 = ?",
    )
    .bind(&sha512)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

fn disk(method: &'static str) -> impl FnOnce(io::Error) -> LibraryError {
    move |error| PlatformError::from_io("Library", method, error).into()
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> T {
    match tokio::task::spawn_blocking(work).await {
        Ok(done) => done,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}
