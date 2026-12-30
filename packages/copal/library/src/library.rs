use crate::content::{Checked, Sha512};
use copal_files::Folder;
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
    /// The part of `bytes` that has no owner.
    pub unused_bytes: u64,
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

    /// The files of a library whose database was lost are still there, some perhaps nowhere else.
    async fn take_up_unknown_files(&self) -> Result<(), LibraryError> {
        let known: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM blobs)")
                .fetch_one(&self.sql)
                .await
                .map_err(SqlError::from)?;
        if known {
            return Ok(());
        }
        let folder = Arc::clone(&self.folder);
        let found = blocking(move || files_in(&folder))
            .await
            .map_err(disk("open"))?;
        self.sql
            .with_transaction(async |tx| {
                for (sha512, size) in found {
                    save(tx, sha512, size).await?;
                }
                Ok::<_, SqlError>(())
            })
            .await?;
        Ok(())
    }

    /// The file with this content, or `None` when the library does not have it. A file whose size
    /// changed counts as not there. Its bytes are checked when it is placed.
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
            let (size, sha512) =
                write_checked(&staged.folder, &staged.path, content, expected)?;
            Ok::<_, LibraryError>((staged, size, sha512))
        })
        .await?;

        let turn = Arc::clone(&self.turn).lock_owned().await;
        // The row goes first. A crash after it leaves a row without a file, which counts as not
        // there. The other way round leaves a file that nothing knows of.
        self.sql
            .with_transaction(async |tx| save(tx, sha512, size).await)
            .await?;
        let turn = blocking(move || {
            let (folder, path) = (&staged.folder, path_of(sha512));
            if !holds(folder, &path, sha512) {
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
    pub async fn place(
        &self,
        stored: &Stored,
        folder: &Arc<Folder>,
        path: &str,
    ) -> Result<(), LibraryError> {
        let (from, to) = (Arc::clone(&self.folder), Arc::clone(folder));
        let (sha512, path) = (stored.sha512, path.to_owned());
        blocking(move || {
            let file = from
                .open_file(&path_of(sha512))
                .map_err(disk("place"))?
                .ok_or(LibraryError::Damaged(sha512))?;
            match write_checked(&to, &path, file, Some(sha512)) {
                Ok(_) => Ok(()),
                Err(LibraryError::WrongContent { .. }) => {
                    Err(LibraryError::Damaged(sha512))
                }
                Err(error) => Err(error),
            }
        })
        .await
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
                for sha512 in had {
                    let sha512: Sha512 = sha512.parse()?;
                    if !files.contains(&sha512) {
                        remove_owner(tx, owner, sha512).await?;
                    }
                }
                for sha512 in files {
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
        let (files, bytes, unused): (i64, i64, i64) = sqlx::query_as(
            "SELECT count(*), coalesce(sum(size), 0), coalesce(sum(size) FILTER (
                WHERE NOT EXISTS (SELECT 1 FROM refs WHERE refs.sha512 = blobs.sha512)
            ), 0) FROM blobs",
        )
        .fetch_one(&self.sql)
        .await
        .map_err(SqlError::from)?;
        Ok(Usage {
            files: files.cast_unsigned(),
            bytes: bytes.cast_unsigned(),
            unused_bytes: unused.cast_unsigned(),
        })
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
        let unused: Vec<(String, i64)> = sqlx::query_as(
            "SELECT sha512, size FROM blobs
            WHERE NOT EXISTS (SELECT 1 FROM refs WHERE refs.sha512 = blobs.sha512)
            ORDER BY used",
        )
        .fetch_all(&self.sql)
        .await
        .map_err(SqlError::from)?;
        let mut unused = unused
            .into_iter()
            .map(|(sha512, size)| {
                Ok((sha512.parse::<Sha512>()?, size.cast_unsigned()))
            })
            .collect::<Result<Vec<_>, LibraryError>>()?;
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
        sqlx::query("DELETE FROM blobs WHERE sha512 = ?")
            .bind(sha512.to_string())
            .execute(&self.sql)
            .await
            .map_err(SqlError::from)?;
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
    folder.remove(STAGING)?;
    folder.create_dir_all(STAGING)?;
    folder.create_dir_all(FILES)?;
    Ok(folder)
}

fn files_in(folder: &Folder) -> io::Result<Vec<(Sha512, u64)>> {
    let mut found = Vec::new();
    for group in folder.open_dir(Some(FILES))?.entries()? {
        let group = group?;
        if !group.file_type()?.is_dir() {
            continue;
        }
        for file in group.open_dir()?.entries()? {
            let file = file?;
            let Some(sha512) = file
                .file_name()
                .to_str()
                .and_then(|name| name.parse::<Sha512>().ok())
            else {
                continue;
            };
            let metadata = file.metadata()?;
            if metadata.is_file() {
                found.push((sha512, metadata.len()));
            }
        }
    }
    Ok(found)
}

fn holds(folder: &Folder, path: &str, sha512: Sha512) -> bool {
    let Ok(Some(file)) = folder.open_file(path) else {
        return false;
    };
    let mut content = Checked::new(file, Some(sha512));
    io::copy(&mut content, &mut io::sink()).is_ok()
}

/// Write `content` whole to `path`, and nothing when it is not `expected`.
fn write_checked(
    folder: &Folder,
    path: &str,
    content: impl Read,
    expected: Option<Sha512>,
) -> Result<(u64, Sha512), LibraryError> {
    let mut content = Checked::new(content, expected);
    let written = folder.write(path, &mut content);
    if let (Some(expected), Some(found)) = (expected, content.wrong()) {
        return Err(LibraryError::WrongContent { expected, found });
    }
    Ok((written.map_err(disk("write"))?, content.sha512()))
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
