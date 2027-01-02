//! Getting one file from the internet and putting it in its place.

use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};

use copal_files::{Folder, is_held_elsewhere};
use serde::de::DeserializeOwned;
use tempfile::TempPath;

use crate::InstallError;
use crate::meta::util::Sha1;

/// What went wrong in the program that uses this crate.
pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// How the program downloads a file. It decides how many run at once and how often one is tried
/// again.
pub trait Downloads: Sync {
    /// Downloads `source` to a new file in `folder`, which exists. The file has the hash and the
    /// size `source` asks for, is written to the disk in full, and goes away when it is dropped.
    /// `progress` gets the bytes that are there so far. Dropping the future stops the download.
    fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        progress: &(dyn Fn(u64) + Send + Sync),
    ) -> impl Future<Output = Result<TempPath, DownloadError>> + Send;
}

#[derive(Clone, Debug)]
pub struct Source {
    pub url: String,
    pub hash: Hash,
    /// A download that gets larger than this is stopped.
    pub max_bytes: Option<u64>,
}

/// What a download is checked against.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hash {
    Sha1(Sha1),
    Sha256([u8; 32]),
    /// Whoever serves the file publishes no hash of it, so what arrives is taken as it is.
    NotPublished,
}

#[derive(Debug, thiserror::Error)]
pub enum DownloadError {
    /// Nothing answered, the connection broke, or the answer was an error.
    #[error("could not download {url}")]
    NoAnswer { url: String, source: BoxError },
    #[error(
        "{url} is not the file it should be: its hash is {found}, not {expected}"
    )]
    WrongHash {
        url: String,
        expected: String,
        found: String,
    },
    #[error("{url} is larger than {} MiB", max_bytes / 1024 / 1024)]
    TooLarge { url: String, max_bytes: u64 },
    #[error("the disk is full")]
    DiskFull(#[source] io::Error),
    #[error("could not read or write {}", path.display())]
    Disk { path: PathBuf, source: io::Error },
    /// Windows lets nobody replace a file that Java runs from.
    #[error(
        "could not read or replace {}, because another program has it open. Close the games and servers that use it and try again",
        path.display()
    )]
    InUse { path: PathBuf, source: io::Error },
    /// The program is closing.
    #[error("the download was stopped")]
    Stopped,
}

impl DownloadError {
    /// `source` happened while reading or writing `path`.
    pub fn disk(path: &Path, source: io::Error) -> Self {
        match source.kind() {
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => {
                Self::DiskFull(source)
            }
            _ if is_held_elsewhere(&source) => Self::InUse {
                path: path.to_owned(),
                source,
            },
            _ => Self::Disk {
                path: path.to_owned(),
                source,
            },
        }
    }
}

/// What happens to a file that is already where a download goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Existing {
    /// It stays as it is, even when it is not the file that was downloaded.
    Keep,
    /// The download takes its place, such as in a repair. A file with the right SHA-1 stays.
    Replace,
}

/// Downloads `source` to `path`. The file there is always whole: the old one, the new one, or none.
pub async fn download(
    downloads: &impl Downloads,
    source: &Source,
    path: &Path,
    existing: Existing,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> Result<(), DownloadError> {
    if existing == Existing::Replace && is_right(source, path).await? {
        return Ok(());
    }
    let folder = folder_of(path).await?;
    let file = downloads.fetch(source, folder, progress).await?;
    place(file, path, existing).await
}

/// Whether the file at `path` has the hash of `source`, so a repair leaves it alone. Fails when it
/// does not and cannot be replaced now.
pub(crate) async fn is_right(
    source: &Source,
    path: &Path,
) -> Result<bool, DownloadError> {
    let Hash::Sha1(expected) = source.hash else {
        return Ok(false);
    };
    let file = path.to_owned();
    blocking(path, move || {
        if sha1(&file) == Some(expected.to_string()) {
            return Ok(true);
        }
        in_use(&file).map_or(Ok(false), Err)
    })
    .await
}

/// The SHA-1 of the file at `path`, or `None` when it cannot be read.
fn sha1(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    Folder::open(path.parent()?).ok()?.sha1(name).ok()?
}

/// The error of replacing the file at `path` while a program keeps it from being replaced.
fn in_use(path: &Path) -> Option<io::Error> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        /// The right to delete or rename it, which every program that has it open must share.
        const DELETE: u32 = 0x0001_0000;
        let opened = std::fs::OpenOptions::new().access_mode(DELETE).open(path);
        opened.err().filter(is_held_elsewhere)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Reads the JSON at `url`, whose hash nobody publishes. It is in `folder` until it is read.
pub(crate) async fn json<T: DeserializeOwned>(
    downloads: &impl Downloads,
    url: String,
    folder: &Path,
) -> Result<T, InstallError> {
    let bytes = bytes(downloads, url.clone(), folder).await?;
    serde_json::from_slice(&bytes)
        .map_err(|source| InstallError::Answer { url, source })
}

/// Reads the text at `url`, such as the hash a maven publishes beside a file, as [`json`] does.
pub(crate) async fn text(
    downloads: &impl Downloads,
    url: String,
    folder: &Path,
) -> Result<String, DownloadError> {
    let bytes = bytes(downloads, url, folder).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn bytes(
    downloads: &impl Downloads,
    url: String,
    folder: &Path,
) -> Result<Vec<u8>, DownloadError> {
    let source = Source {
        url,
        hash: Hash::NotPublished,
        max_bytes: Some(32 * 1024 * 1024),
    };
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|error| DownloadError::disk(folder, error))?;
    let file = downloads.fetch(&source, folder, &|_| ()).await?;
    tokio::fs::read(&file)
        .await
        .map_err(|error| DownloadError::disk(&file, error))
}

/// Writes `bytes` to `to` in place of what is there, as whole as [`download`] does.
pub(crate) async fn save(
    bytes: Vec<u8>,
    to: &Path,
) -> Result<(), DownloadError> {
    write(io::Cursor::new(bytes), to, Existing::Replace).await
}

/// Copies `from` to `to`, as whole as [`download`] does.
pub(crate) async fn copy(
    from: &Path,
    to: &Path,
    existing: Existing,
) -> Result<(), DownloadError> {
    let opened = from.to_owned();
    let file = blocking(from, move || std::fs::File::open(opened)).await?;
    write(file, to, existing).await
}

/// Writes what `from` holds to `to`, as whole as [`download`] does.
pub(crate) async fn write(
    mut from: impl io::Read + Send + 'static,
    to: &Path,
    existing: Existing,
) -> Result<(), DownloadError> {
    let folder = folder_of(to).await?.to_owned();
    let file = blocking(to, move || on_disk(&mut from, &folder)).await?;
    place(file, to, existing).await
}

/// [`write`] in place of what is there, for a thread that may wait.
pub(crate) fn write_now(from: &mut impl io::Read, to: &Path) -> io::Result<()> {
    let folder = to.parent().unwrap_or(to);
    std::fs::create_dir_all(folder)?;
    replace(on_disk(from, folder)?, to)
}

/// Writes what `from` holds to a new file in `folder`.
fn on_disk(from: &mut impl io::Read, folder: &Path) -> io::Result<TempPath> {
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    io::copy(from, &mut file)?;
    file.as_file().sync_all()?;
    Ok(file.into_temp_path())
}

async fn folder_of(path: &Path) -> Result<&Path, DownloadError> {
    let folder = path.parent().unwrap_or(path);
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|error| DownloadError::disk(folder, error))?;
    Ok(folder)
}

/// A rename, so `file` has to be in the folder of `path`, and on disk.
#[expect(clippy::disallowed_methods, reason = "`file` is on disk")]
async fn place(
    file: TempPath,
    path: &Path,
    existing: Existing,
) -> Result<(), DownloadError> {
    let to = path.to_owned();
    blocking(path, move || match existing {
        Existing::Replace => replace(file, &to),
        Existing::Keep => match file.persist_noclobber(&to) {
            Ok(()) => Ok(()),
            Err(_) if to.try_exists()? => Ok(()),
            // Some drives have no rename that keeps a file.
            Err(error) => replace(error.path, &to),
        },
    })
    .await
}

/// Renames `file` over `to`. Not with `persist`, which Windows refuses while anyone reads `to`.
/// When `to` cannot be replaced but holds the same already, it stays.
fn replace(file: TempPath, to: &Path) -> io::Result<()> {
    let file = file.keep().map_err(|error| error.error)?;
    std::fs::rename(&file, to).or_else(|error| {
        let new = sha1(&file);
        let _ = std::fs::remove_file(&file);
        if new.is_some() && new == sha1(to) {
            return Ok(());
        }
        Err(in_use(to).unwrap_or(error))
    })
}

/// Runs `work`, which reads or writes `path`, away from the async threads.
pub(crate) async fn blocking<T: Send + 'static>(
    path: &Path,
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, DownloadError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| DownloadError::Stopped)?
        .map_err(|error| DownloadError::disk(path, error))
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::*;

    #[tokio::test]
    async fn a_file_is_replaced_while_it_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("1.21.1.json");
        save(b"old".to_vec(), &path).await.unwrap();
        let mut reader = std::fs::File::open(&path).unwrap();

        save(b"new".to_vec(), &path).await.unwrap();

        let mut read = String::new();
        reader.read_to_string(&mut read).unwrap();
        assert_eq!(read, "old");
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
