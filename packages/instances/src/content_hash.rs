use super::io::{IOError, open_plain_file};
use bytes::Bytes;
use copal_files::can_be_hashed;
use sha2::{Digest, Sha512};
use std::path::Path;
use tokio::fs::File;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, BufReader, copy_buf};
use tokio_util::io::InspectReader;

#[derive(Debug, Eq, PartialEq)]
pub struct FileHashes {
    pub sha512: String,
    pub size: u64,
}

#[derive(Default)]
pub struct ContentHasher {
    sha512: Sha512,
}

impl ContentHasher {
    pub fn update(&mut self, bytes: &[u8]) {
        self.sha512.update(bytes);
    }

    pub fn finish(self, size: u64) -> FileHashes {
        FileHashes {
            sha512: encode_hex(self.sha512.finalize().as_slice()),
            size,
        }
    }
}

pub async fn temporary_file(
    directory: Option<&Path>,
) -> std::io::Result<(File, tempfile::TempPath)> {
    let directory = directory.map(Path::to_path_buf);
    let (file, path) = tokio::task::spawn_blocking(move || {
        match directory {
            Some(directory) => tempfile::NamedTempFile::new_in(directory),
            None => tempfile::NamedTempFile::new(),
        }
        .map(tempfile::NamedTempFile::into_parts)
    })
    .await
    .map_err(std::io::Error::from)??;
    Ok((File::from_std(file), path))
}

pub async fn hash_file(path: &Path) -> std::io::Result<FileHashes> {
    hash_file_with_progress(path, &|_| {}).await
}

/// Like [`hash_file`], for a file that a game or server may have put in place of ours: not a pipe, and
/// not one that would take hours.
pub async fn hash_changed_file(path: &Path) -> std::io::Result<FileHashes> {
    let file = open_plain_file(path).await?;
    let size = file.metadata().await?.len();
    can_be_hashed(size, &path.to_string_lossy())?;
    copy_and_hash(file.take(size), &mut tokio::io::sink(), &|_| {}).await
}

pub async fn hash_file_with_progress(
    path: &Path,
    on_read: &(dyn Fn(u64) + Send + Sync),
) -> std::io::Result<FileHashes> {
    let file = File::open(path).await?;
    copy_and_hash(file, &mut tokio::io::sink(), on_read).await
}

pub async fn copy_and_hash(
    input: impl AsyncRead + Unpin,
    output: &mut (impl AsyncWrite + Unpin),
    on_read: &(dyn Fn(u64) + Send + Sync),
) -> std::io::Result<FileHashes> {
    let mut hashes = ContentHasher::default();
    let size = {
        let reader = InspectReader::new(input, |bytes| {
            hashes.update(bytes);
            on_read(bytes.len() as u64);
        });
        let mut reader = BufReader::with_capacity(256 * 1024, reader);
        copy_buf(&mut reader, output).await?
    };
    Ok(hashes.finish(size))
}

pub fn encode_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub async fn sha1_async(bytes: Bytes) -> std::io::Result<String> {
    let hash = tokio::task::spawn_blocking(move || {
        sha1_smol::Sha1::from(bytes).hexdigest()
    })
    .await?;

    Ok(hash)
}

pub async fn sha1_file_async(
    path: impl AsRef<Path>,
) -> Result<(u64, String), IOError> {
    sha1_file_async_with_progress(path, |_, _| Ok(())).await
}

pub async fn sha1_file_async_with_progress<E: From<IOError>>(
    path: impl AsRef<Path>,
    progress: impl FnMut(u64, u64) -> Result<(), E>,
) -> Result<(u64, String), E> {
    let path = path.as_ref();
    // Local files can be multi-gigabyte .mrpacks, so hash them without materializing bytes.
    let mut file = File::open(path)
        .await
        .map_err(|e| IOError::with_path(e, path))?;
    sha1_open_file(&mut file, path, progress).await
}

/// Like [`sha1_file_async_with_progress`], for a file already opened at `path`.
pub async fn sha1_open_file<E: From<IOError>>(
    file: &mut File,
    path: &Path,
    mut progress: impl FnMut(u64, u64) -> Result<(), E>,
) -> Result<(u64, String), E> {
    let total = file
        .metadata()
        .await
        .map_err(|e| IOError::with_path(e, path))?
        .len();
    let mut hasher = sha1_smol::Sha1::new();
    let mut size = 0;
    let mut buffer = vec![0; 262144];

    loop {
        let bytes_read = file
            .read(&mut buffer)
            .await
            .map_err(|e| IOError::with_path(e, path))?;
        if bytes_read == 0 {
            break;
        }

        hasher.update(&buffer[..bytes_read]);
        size += bytes_read as u64;
        progress(size, total)?;
    }

    Ok((size, hasher.digest().to_string()))
}
