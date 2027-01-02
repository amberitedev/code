//! Downloads for `copal-install`, with the engine's limits, retries and accounts.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;

use anyhow::bail;
use copal_install::download::{DownloadError, Downloads, Hash, Source};
use sha2::{Digest, Sha256};
use tempfile::TempPath;
use tokio::fs::File;
use tokio::io::{BufReader, copy_buf};
use tokio_util::io::InspectReader;

use crate::ErrorKind;
use crate::state::Sessions;
use crate::util::fetch::{FetchSemaphore, fetch_file};

pub(crate) struct LimitedDownloads {
    pub semaphore: FetchSemaphore,
    pub sessions: Sessions,
}

impl Downloads for LimitedDownloads {
    async fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<TempPath, DownloadError> {
        fetch(self, source, folder, progress)
            .await
            .map_err(|error| download_error(error, source, folder))
    }
}

async fn fetch(
    downloads: &LimitedDownloads,
    source: &Source,
    folder: &Path,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> crate::Result<TempPath> {
    let sha1 = match source.hash {
        Hash::Sha1(sha1) => Some(sha1.to_string()),
        Hash::Sha256(_) | Hash::NotPublished => None,
    };
    let mut received =
        |bytes: u64,
         total: u64|
         -> Pin<Box<dyn Future<Output = crate::Result<()>> + Send>> {
            let too_large = source
                .max_bytes
                .filter(|max_bytes| bytes.max(total) > *max_bytes)
                .map(|max_bytes| DownloadError::TooLarge {
                    url: source.url.clone(),
                    max_bytes,
                });
            progress(bytes);
            Box::pin(std::future::ready(
                too_large.map_or(Ok(()), |error| Err(error.into())),
            ))
        };
    let file = fetch_file(
        &source.url,
        sha1.as_deref(),
        None,
        None,
        &downloads.semaphore,
        &downloads.sessions,
        Some(&mut received),
        folder,
    )
    .await?
    .into_temporary()?;
    if let Hash::Sha256(expected) = source.hash {
        let mut hasher = Sha256::new();
        let reader = InspectReader::new(File::open(&file).await?, |bytes| {
            hasher.update(bytes);
        });
        let mut reader = BufReader::with_capacity(256 * 1024, reader);
        copy_buf(&mut reader, &mut tokio::io::sink()).await?;
        drop(reader);
        let found = hasher.finalize();
        if found[..] != expected {
            bail!(ErrorKind::HashError(
                hex::encode(expected),
                hex::encode(found),
            ));
        }
    }
    Ok(file)
}

fn download_error(
    error: crate::Error,
    source: &Source,
    folder: &Path,
) -> DownloadError {
    let error = match error.downcast::<DownloadError>() {
        Ok(error) => return error,
        Err(error) => error,
    };
    if let Some(ErrorKind::HashError(expected, found)) = error.downcast_ref() {
        return DownloadError::WrongHash {
            url: source.url.clone(),
            expected: expected.clone(),
            found: found.clone(),
        };
    }
    if error.is::<tokio::sync::AcquireError>()
        || error.is::<tokio::task::JoinError>()
    {
        return DownloadError::Stopped;
    }
    // A broken connection has an `io::Error` in it too.
    if !error.chain().any(|cause| cause.is::<reqwest::Error>())
        && let Some(io) = error
            .chain()
            .find_map(|cause| cause.downcast_ref::<std::io::Error>())
    {
        let io = std::io::Error::new(io.kind(), format!("{error:#}"));
        return DownloadError::disk(folder, io);
    }
    let status = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<reqwest::Error>()?.status());
    if status == Some(reqwest::StatusCode::NOT_FOUND) {
        return DownloadError::NotFound {
            url: source.url.clone(),
        };
    }
    DownloadError::NoAnswer {
        url: source.url.clone(),
        source: error.into(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use copal_install::meta::util::Sha1;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
    use tokio::sync::Semaphore;

    use super::*;

    const BODY: &[u8] = b"paper";

    /// Answers every request with [`BODY`], and with a 404 at `/gone`.
    async fn serve() -> String {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let mut stream = BufReader::new(stream);
                let mut request = String::new();
                stream.read_line(&mut request).await.unwrap();
                let mut header = String::new();
                while stream.read_line(&mut header).await.unwrap() > 2 {
                    header.clear();
                }
                let status = if request.contains("/gone") {
                    "404 Not Found"
                } else {
                    "200 OK"
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n",
                    BODY.len()
                );
                stream.write_all(head.as_bytes()).await.unwrap();
                stream.write_all(BODY).await.unwrap();
            }
        });
        url
    }

    #[tokio::test]
    async fn a_download_is_checked_or_says_what_went_wrong() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let downloads = LimitedDownloads {
            semaphore: FetchSemaphore(Arc::new(Semaphore::new(1))),
            sessions: Sessions::new(None),
        };
        let folder = dir.path().join("files");
        std::fs::create_dir(&folder).unwrap();
        let url = serve().await;
        let get = async |path: &str, hash, max_bytes| {
            let source = Source {
                url: format!("{url}/{path}"),
                hash,
                max_bytes,
            };
            downloads.fetch(&source, &folder, &|_| ()).await
        };
        let sha256 = Hash::Sha256(Sha256::digest(BODY).into());

        let file = get("jar", sha256, Some(5)).await.unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), BODY);
        drop(file);

        for hash in [Hash::Sha256([0; 32]), Hash::Sha1(Sha1([0; 20]))] {
            assert!(matches!(
                get("jar", hash, None).await,
                Err(DownloadError::WrongHash { .. })
            ));
        }
        assert!(matches!(
            get("jar", sha256, Some(4)).await,
            Err(DownloadError::TooLarge { max_bytes: 4, .. })
        ));
        assert!(matches!(
            get("gone", sha256, None).await,
            Err(DownloadError::NotFound { .. })
        ));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
    }
}
