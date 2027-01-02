// IO error
// A wrapper around the tokio IO functions that adds the path to the error message, instead of the uninformative std::io::Error.

use copal_files::{Folder, patient};
use std::{
    collections::BTreeSet,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempPath};
use tokio::{io::AsyncWriteExt, sync::Semaphore, task::spawn_blocking};

/// How many files are written at once.
#[derive(Debug)]
pub struct IoSemaphore(pub Semaphore);

#[derive(Debug, thiserror::Error)]
pub enum IOError {
    #[error("{source}, path: {path}")]
    IOPathError {
        #[source]
        source: std::io::Error,
        path: String,
    },
    #[error(transparent)]
    IOError(#[from] std::io::Error),
}

impl IOError {
    pub fn from(source: std::io::Error) -> Self {
        Self::IOError(source)
    }
    pub fn with_path(
        source: std::io::Error,
        path: impl AsRef<std::path::Path>,
    ) -> Self {
        let path = path.as_ref();

        Self::IOPathError {
            source,
            path: path.to_string_lossy().to_string(),
        }
    }

    pub fn kind(&self) -> ErrorKind {
        match self {
            IOError::IOPathError { source, .. } => source.kind(),
            IOError::IOError(source) => source.kind(),
        }
    }
}

pub fn canonicalize(
    path: impl AsRef<std::path::Path>,
) -> Result<std::path::PathBuf, IOError> {
    let path = path.as_ref();
    dunce::canonicalize(path).map_err(|e| IOError::IOPathError {
        source: e,
        path: path.to_string_lossy().to_string(),
    })
}

/// An instance's own folder. A player can keep it elsewhere behind a link, which is followed. A
/// link inside it, which the game or server could have made, is not.
pub fn open_instance_folder(root: &Path) -> std::io::Result<Folder> {
    Folder::open(&dunce::canonicalize(root)?)
}

/// Opens the plain file at `path`, following links, as a player can keep a mod elsewhere. A pipe the
/// game put there is refused, where opening it the usual way waits for its other end.
pub async fn open_plain_file(path: &Path) -> std::io::Result<tokio::fs::File> {
    let mut options = tokio::fs::File::options();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits().cast_signed());
    let file = options.open(path).await?;
    if !file.metadata().await?.is_file() {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            format!("{} is not a plain file", path.display()),
        ));
    }
    Ok(file)
}

/// Called before each change to the disk: the test that stops every workflow there ends the process.
pub fn before_change() {
    #[cfg(feature = "crash-test")]
    copal_files::crash_test::step();
}

pub async fn read_dir(
    path: impl AsRef<std::path::Path>,
) -> Result<tokio::fs::ReadDir, IOError> {
    let path = path.as_ref();
    tokio::fs::read_dir(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

pub async fn create_dir_all(
    path: impl AsRef<std::path::Path>,
) -> Result<(), IOError> {
    let path = path.as_ref();
    before_change();
    tokio::fs::create_dir_all(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

pub async fn remove_dir_all(
    path: impl AsRef<std::path::Path>,
) -> Result<(), IOError> {
    let path = path.as_ref();
    before_change();
    tokio::fs::remove_dir_all(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

/// Reads a text file to a string, automatically detecting its encoding and
/// substituting any invalid characters with the Unicode replacement character.
///
/// This function is best suited for reading Minecraft instance files, whose
/// encoding may vary depending on the platform, launchers, client versions
/// (older Minecraft versions tended to rely on the system's default codepage
/// more on Windows platforms), and mods used, while not being highly sensitive
/// to occasional occurrences of mojibake or character replacements.
pub async fn read_any_encoding_to_string(
    path: impl AsRef<std::path::Path>,
) -> Result<(String, &'static encoding_rs::Encoding), IOError> {
    let path = path.as_ref();
    let file_bytes =
        tokio::fs::read(path)
            .await
            .map_err(|e| IOError::IOPathError {
                source: e,
                path: path.to_string_lossy().to_string(),
            })?;

    let file_encoding = {
        let mut encoding_detector = chardetng::EncodingDetector::new(
            chardetng::Iso2022JpDetection::Allow,
        );
        encoding_detector.feed(&file_bytes, true);
        encoding_detector.guess(None, chardetng::Utf8Detection::Allow)
    };

    let (file_string, actual_file_encoding, _) =
        file_encoding.decode(&file_bytes);
    Ok((file_string.to_string(), actual_file_encoding))
}

pub async fn read(
    path: impl AsRef<std::path::Path>,
) -> Result<Vec<u8>, IOError> {
    let path = path.as_ref();
    tokio::fs::read(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpenMode {
    Read,
    /// Empties the file, and opens it for appending.
    Truncate,
}

/// Opens a file in a folder which can be modified by the game, such as an instance.
///
/// The game could have replaced the file, or the folders that it's in, with a link to
/// something that it can't access itself. To prevent this, nothing in `path` is allowed
/// to be a link. `folder` can be a link, so the game must not be able to replace it.
///
/// Folders in `path` are created if necessary, unless the file is opened for reading.
#[cfg(unix)]
pub fn open_no_follow(
    folder: &Path,
    path: &Path,
    mode: OpenMode,
) -> std::io::Result<std::fs::File> {
    use rustix::{
        fs::{Mode, OFlags, mkdirat, openat},
        io::Errno,
    };
    use std::{fs::File, os::fd::OwnedFd, path::Component};

    // Without NONBLOCK, opening a pipe would wait for the other end
    const COMMON_FLAGS: OFlags = OFlags::NOFOLLOW
        .union(OFlags::NONBLOCK)
        .union(OFlags::CLOEXEC);
    const FOLDER_FLAGS: OFlags =
        COMMON_FLAGS.union(OFlags::RDONLY).union(OFlags::DIRECTORY);

    let invalid_path =
        || std::io::Error::new(ErrorKind::InvalidInput, "invalid path");
    let names = path
        .components()
        .map(|component| match component {
            Component::Normal(name) => Ok(name),
            _ => Err(invalid_path()),
        })
        .collect::<std::io::Result<Vec<_>>>()?;
    let (file_name, folder_names) =
        names.split_last().ok_or_else(invalid_path)?;

    let (flags, create_mode) = match mode {
        OpenMode::Read => (OFlags::RDONLY, Mode::empty()),
        OpenMode::Truncate => (
            OFlags::WRONLY | OFlags::APPEND | OFlags::CREATE,
            Mode::from_raw_mode(0o666),
        ),
    };
    let flags = COMMON_FLAGS | flags;

    let mut folder: OwnedFd = File::open(folder)?.into();
    let file = if let Some(file) =
        try_openat2(&folder, path, flags, create_mode)?
    {
        file
    } else {
        // Open each folder in order, creating it if it doesn't exist
        for name in folder_names {
            let mut child = openat(&folder, *name, FOLDER_FLAGS, Mode::empty());
            if mode != OpenMode::Read && matches!(child, Err(Errno::NOENT)) {
                match mkdirat(&folder, *name, Mode::from_raw_mode(0o777)) {
                    Ok(()) | Err(Errno::EXIST) => {}
                    Err(err) => return Err(err.into()),
                }
                child = openat(&folder, *name, FOLDER_FLAGS, Mode::empty());
            }
            folder = child?;
        }
        openat(&folder, *file_name, flags, create_mode)?
    };

    let file = File::from(file);
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    if mode == OpenMode::Truncate {
        file.set_len(0)?;
    }
    Ok(file)
}

/// Returns `None` if the path can't be opened this way, or if one of the folders that
/// it's in may need to be created.
#[cfg(target_os = "linux")]
fn try_openat2(
    folder: &std::os::fd::OwnedFd,
    path: &Path,
    flags: rustix::fs::OFlags,
    create_mode: rustix::fs::Mode,
) -> std::io::Result<Option<std::os::fd::OwnedFd>> {
    use rustix::{
        fs::{OFlags, ResolveFlags, openat2},
        io::Errno,
    };
    use std::sync::atomic::{AtomicBool, Ordering};

    static SUPPORTS_OPENAT2: AtomicBool = AtomicBool::new(true);
    if !SUPPORTS_OPENAT2.load(Ordering::Relaxed) {
        return Ok(None);
    }

    // Retry up to 3 times if receiving EAGAIN
    for _ in 0..3 {
        let result = openat2(
            folder,
            path,
            flags,
            create_mode,
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
        );
        match result {
            Ok(file) => return Ok(Some(file)),
            Err(Errno::AGAIN) => {}
            Err(Errno::NOENT) if flags.contains(OFlags::CREATE) => {
                return Ok(None);
            }
            Err(Errno::NOSYS | Errno::PERM) => {
                SUPPORTS_OPENAT2.store(false, Ordering::Relaxed);
                return Ok(None);
            }
            Err(err) => return Err(err.into()),
        }
    }
    Ok(None)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn try_openat2(
    _folder: &std::os::fd::OwnedFd,
    _path: &Path,
    _flags: rustix::fs::OFlags,
    _create_mode: rustix::fs::Mode,
) -> std::io::Result<Option<std::os::fd::OwnedFd>> {
    Ok(None)
}

/// The sandbox can't create links on Windows, other than to folders that it can
/// already write to, so we don't need any special logic here.
#[cfg(not(unix))]
#[expect(clippy::disallowed_methods, reason = "a log, emptied on purpose")]
pub fn open_no_follow(
    folder: &Path,
    path: &Path,
    mode: OpenMode,
) -> std::io::Result<std::fs::File> {
    let path = folder.join(path);
    match mode {
        OpenMode::Read => std::fs::File::open(path),
        OpenMode::Truncate => {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            // A file opened for appending can't be truncated on Windows
            std::fs::File::create(&path)?;
            std::fs::OpenOptions::new().append(true).open(path)
        }
    }
}

/// Reads a file in a folder which can be modified by the game, see [`open_no_follow`].
pub async fn read_no_follow(
    folder: &Path,
    path: &Path,
) -> Result<Vec<u8>, IOError> {
    let full_path = folder.join(path);
    let folder = folder.to_owned();
    let path = path.to_owned();
    spawn_blocking(move || {
        let mut contents = Vec::new();
        open_no_follow(&folder, &path, OpenMode::Read)?
            .read_to_end(&mut contents)?;
        std::io::Result::Ok(contents)
    })
    .await
    .map_err(|_| std::io::Error::other("background task failed"))?
    .map_err(|e| IOError::with_path(e, full_path))
}

/// Writes a file whole: into a temporary file beside it, renamed over it once its bytes are on
/// disk, so a power cut leaves the old file or the new one. The rename is on this task: another
/// thread would still replace the file after a cancel, while the undo puts it back.
pub async fn write(
    path: impl AsRef<std::path::Path>,
    data: impl AsRef<[u8]>,
) -> Result<(), IOError> {
    let path = path.as_ref();
    let (folder, data) =
        (folder_of(path)?.to_owned(), data.as_ref().to_owned());
    let written = spawn_blocking(move || {
        let mut file = NamedTempFile::new_in(folder)?;
        file.write_all(&data)?;
        file.as_file().sync_all()?;
        std::io::Result::Ok(file.into_temp_path())
    });
    let written = written
        .await
        .map_err(|_| std::io::Error::other("background task failed"))?
        .map_err(|error| IOError::with_path(error, path))?;
    place(written, path).await
}

/// Renames `made`, which is beside `path` and on disk, over it.
#[expect(clippy::disallowed_methods, reason = "`made` is on disk")]
pub async fn place(made: TempPath, path: &Path) -> Result<(), IOError> {
    before_change();
    let mut made = Some(made);
    patient(&path.to_string_lossy(), || {
        let beside = made.take().expect("a failed rename gives it back");
        beside.persist(path).map_err(|failed| {
            made = Some(failed.path);
            failed.error
        })
    })
    .map_err(|error| IOError::with_path(error, path))?;
    let folder = folder_of(path)?.to_owned();
    spawn_blocking(move || sync_dir(&folder))
        .await
        .map_err(|_| std::io::Error::other("background task failed"))?
        .map_err(|error| IOError::with_path(error, path))
}

fn folder_of(path: &Path) -> Result<&Path, IOError> {
    path.parent().ok_or_else(|| {
        IOError::with_path(std::io::Error::other("it is in no folder"), path)
    })
}

/// Puts what `make` makes at the path it gets, a file or a link, over what is at `path`, as whole
/// as [`write`] does. `make` waits for the disk itself.
pub async fn replace<R: Send + 'static>(
    path: impl AsRef<Path>,
    make: impl Fn(&Path) -> std::io::Result<R> + Send + 'static,
) -> Result<R, IOError> {
    let path = path.as_ref();
    let folder = folder_of(path)?.to_owned();
    let (made, beside) = spawn_blocking(move || {
        tempfile::Builder::new()
            .make_in(folder, |new| {
                make(new).inspect_err(|error| {
                    // `make_in` tries another name when there is something at this one.
                    if error.kind() != ErrorKind::AlreadyExists {
                        let _ = std::fs::remove_file(new);
                    }
                })
            })
            .map(NamedTempFile::into_parts)
    })
    .await
    .map_err(|_| std::io::Error::other("background task failed"))?
    .map_err(|error| IOError::with_path(error, path))?;
    place(beside, path).await?;
    Ok(made)
}

/// Copies a file as whole as [`write`] writes one. The copy can be changed also when `from` is
/// read-only.
pub async fn copy_whole(
    from: impl AsRef<Path>,
    to: impl AsRef<Path>,
) -> Result<(), IOError> {
    let from = from.as_ref().to_owned();
    replace(to, move |new| copy_to_disk(&from, new)).await
}

/// Copies a file to `new`, where nothing is, and waits until it is on disk.
pub fn copy_to_disk(from: &Path, new: &Path) -> std::io::Result<()> {
    let mut from = std::fs::File::open(from)?;
    let mut to = std::fs::File::create_new(new)?;
    std::io::copy(&mut from, &mut to)?;
    to.set_modified(from.metadata()?.modified()?)?;
    to.sync_all()
}

/// Moves a file, also to another disk: there it is a whole copy before this one goes.
pub async fn move_file(
    from: impl AsRef<Path>,
    to: impl AsRef<Path>,
) -> Result<(), IOError> {
    before_change();
    let from = from.as_ref();
    let moved = match std::fs::rename(from, &to) {
        Err(error) if error.kind() == ErrorKind::CrossesDevices => {
            copy_whole(from, to).await?;
            std::fs::remove_file(from)
        }
        moved => moved,
    };
    moved.map_err(|error| IOError::with_path(error, from))
}

/// Waits until the names in a folder are on disk: files made in it, renamed into it or removed.
/// Windows cannot sync a folder; NTFS journals the rename itself.
pub fn sync_dir(folder: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    std::fs::File::open(folder)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = folder;
    Ok(())
}

/// Puts what was written to `file` on disk. A tokio file reports a failed write only at the next
/// write or flush, so `sync_all` alone calls a cut-off file whole.
pub async fn finish(file: &mut tokio::fs::File) -> std::io::Result<()> {
    file.flush().await?;
    file.sync_all().await
}

/// Waits until everything at each of `paths` is on disk, and their names up to `root`. For one that
/// is gone, that is its folder. Goes on past what fails, and returns the first error.
pub fn sync_files(root: &Path, paths: &[PathBuf]) -> std::io::Result<()> {
    let mut result = Ok(());
    let mut folders = BTreeSet::new();
    for path in paths {
        result = result.and(unless_gone(sync_tree(path)));
        folders.extend(path.parent());
        let above = path.ancestors().skip(1);
        folders.extend(above.take_while(|folder| folder.starts_with(root)));
    }
    for folder in folders {
        result = result.and(unless_gone(sync_dir(folder)));
    }
    result
}

fn unless_gone(result: std::io::Result<()>) -> std::io::Result<()> {
    match result {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn sync_tree(path: &Path) -> std::io::Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    let mut result = Ok(());
    if metadata.is_dir() {
        for entry in std::fs::read_dir(path)? {
            result = result.and(unless_gone(sync_tree(&entry?.path())));
        }
    } else if !metadata.is_file() {
        // A link may lead out of the folder, or nowhere.
        return Ok(());
    }
    result.and(patient(&path.to_string_lossy(), || flush_path(path)))
}

/// Puts one file or folder on disk:
///
/// - Linux and other Unix: `fsync`, the same as `sync_all`.
/// - macOS: `fsync`, as `sync_all` is a slow `F_FULLFSYNC` that flushes the
///   drive's cache. Issue that once after every path is flushed.
/// - Windows: `sync_all` (`FlushFileBuffers`) on files. Directories can't be
///   flushed there and are skipped.
pub fn flush_path(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        let file = std::fs::File::open(path)?;
        rustix::fs::fsync(&file)?;
        Ok(())
    }
    #[cfg(windows)]
    {
        let metadata = std::fs::metadata(path)?;
        if metadata.is_dir() {
            return Ok(());
        }
        let permissions = metadata.permissions();
        if permissions.readonly() {
            let mut writable = permissions.clone();
            #[allow(clippy::permissions_set_readonly_false)]
            writable.set_readonly(false);
            std::fs::set_permissions(path, writable)?;
        }
        let result = std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|file| file.sync_all());
        if permissions.readonly() {
            std::fs::set_permissions(path, permissions)?;
        }
        result
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "the caller waits for the disk once, after all its files"
)]
pub async fn copy(
    from: impl AsRef<std::path::Path>,
    to: impl AsRef<std::path::Path>,
) -> Result<u64, IOError> {
    let from: &Path = from.as_ref();
    let to = to.as_ref();
    before_change();
    tokio::fs::copy(from, to)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: from.to_string_lossy().to_string(),
        })
}

pub async fn remove_file(
    path: impl AsRef<std::path::Path>,
) -> Result<(), IOError> {
    let path = path.as_ref();
    before_change();
    tokio::fs::remove_file(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

pub async fn remove_dir(
    path: impl AsRef<std::path::Path>,
) -> Result<(), IOError> {
    let path = path.as_ref();
    before_change();
    tokio::fs::remove_dir(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

pub async fn metadata(
    path: impl AsRef<std::path::Path>,
) -> Result<std::fs::Metadata, IOError> {
    let path = path.as_ref();
    tokio::fs::metadata(path)
        .await
        .map_err(|e| IOError::IOPathError {
            source: e,
            path: path.to_string_lossy().to_string(),
        })
}

pub fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KiB", "MiB", "GiB", "TiB"];
    let mut value = bytes as f64;
    let mut unit = UNITS[0];
    for next_unit in UNITS.iter().skip(1) {
        if value < 1024.0 {
            break;
        }
        value /= 1024.0;
        unit = next_unit;
    }

    if unit == "B" {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {unit}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_file_is_replaced_only_by_a_whole_one() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("options.txt");
        std::fs::write(&path, "mine").unwrap();
        let cut_off = replace(&path, |new| {
            std::fs::write(new, "ha")?;
            std::io::Result::<()>::Err(ErrorKind::StorageFull.into())
        });

        assert!(cut_off.await.is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_copy_of_a_read_only_file_can_be_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let [from, to] =
            ["stored", "kept"].map(|name| folder.path().join(name));
        std::fs::write(&from, "pack").unwrap();
        let mut read_only = std::fs::metadata(&from).unwrap().permissions();
        read_only.set_readonly(true);
        std::fs::set_permissions(&from, read_only).unwrap();

        for _ in 0..2 {
            copy_whole(&from, &to).await.unwrap();
        }
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "pack");
        std::fs::write(&to, "changed").unwrap();
    }

    #[test]
    fn a_cancelled_write_does_not_replace_the_file_later() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("options.txt");
        std::fs::write(&path, "mine").unwrap();
        // One thread for blocking work: the write waits for it until it is cancelled, and the last
        // call waits for what the write left behind.
        tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .build()
            .unwrap()
            .block_on(async {
                let (release, held) = std::sync::mpsc::channel::<()>();
                spawn_blocking(move || held.recv());
                let mut cancelled = Box::pin(write(&path, "pack"));
                assert!(futures::poll!(&mut cancelled).is_pending());
                drop(cancelled);
                drop(release);
                spawn_blocking(|| ()).await.unwrap();
            });

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_file_whose_last_write_failed_is_not_finished() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("mod.jar");
        std::fs::write(&path, "old").unwrap();
        // Opened for reading only, so the write fails and a sync works.
        let mut file = tokio::fs::File::open(&path).await.unwrap();
        file.write_all(b"new").await.unwrap();

        assert!(finish(&mut file).await.is_err());
    }
}
