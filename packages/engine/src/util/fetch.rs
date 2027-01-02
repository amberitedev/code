//! Functions for fetching information from the Internet

mod error;
mod pack;

pub use self::error::FetchError;
pub(crate) use self::pack::{PackHash, fetch_pack_file, pack_client};
use crate::state::Sessions;
use crate::{ErrorKind, LabrinthError};
use ::instances::{
    content_hash::{
        ContentHasher, sha1_async, sha1_file_async, temporary_file,
    },
    content_store::{ContentStore, GetFileResult, StoreError},
    io::{self, IoSemaphore},
};
use anyhow::bail;
use bytes::Bytes;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Semaphore, SemaphorePermit};
use tracing::warn;

pub const DOWNLOAD_META_HEADER: &str = "modrinth-download-meta";

#[derive(Debug, derive_more::Display, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[display(rename_all = "snake_case")]
pub enum DownloadReason {
    Standalone,
    Dependency,
    Modpack,
    Update,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadMeta {
    pub reason: DownloadReason,
    pub game_version: String,
    pub loader: String,
    pub dependent_on: Option<String>,
}

impl DownloadMeta {
    pub fn to_header_value(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .read_timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Some(Duration::from_secs(10)))
        .user_agent(crate::launcher_user_agent())
}

pub static INSECURE_REQWEST_CLIENT: LazyLock<reqwest::Client> =
    LazyLock::new(|| {
        client_builder()
            .build()
            .expect("client configuration should be valid")
    });

// The engine's own tests serve downloads from a plain local server; every build ships https only.
pub static REQWEST_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    client_builder()
        .https_only(!cfg!(test))
        .build()
        .expect("client configuration should be valid")
});

const FETCH_ATTEMPTS: usize = 2;

/// For a server that gets too many requests and does not say when it takes more.
const RETRY_AFTER_FALLBACK: Duration = Duration::from_secs(10);
/// A server that wants to be left alone for longer than this fails the download.
const LONGEST_WAIT: Duration = Duration::from_secs(60);

/// How long a server that got too many requests wants to be left alone.
fn asked_to_wait(response: &reqwest::Response) -> Option<Duration> {
    if response.status() != reqwest::StatusCode::TOO_MANY_REQUESTS {
        return None;
    }
    let wait = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_retry_after(value, SystemTime::now()))
        .unwrap_or(RETRY_AFTER_FALLBACK);
    Some(wait.max(Duration::from_secs(1)))
}

/// Waits `retry_in` after the 1-based `attempt`, or fails when nothing would come of it.
async fn wait_for_turn(
    retry_in: Duration,
    attempt: usize,
) -> crate::Result<()> {
    if attempt > FETCH_ATTEMPTS || retry_in > LONGEST_WAIT {
        bail!(ErrorKind::RateLimited { retry_in });
    }
    tokio::time::sleep(retry_in).await;
    Ok(())
}

fn parse_retry_after(value: &str, now: SystemTime) -> Option<Duration> {
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }

    let retry_at = httpdate::parse_http_date(value).ok()?;
    Some(retry_at.duration_since(now).unwrap_or(Duration::ZERO))
}

pub type FetchProgressFn<'a> = dyn FnMut(
        u64,
        u64,
    ) -> Pin<Box<dyn Future<Output = crate::Result<()>> + Send + 'a>>
    + Send
    + 'a;

#[derive(Clone, Debug)]
pub struct DownloadedFile {
    path: DownloadedFilePath,
    pub size: u64,
    pub sha512: String,
    pub reused: bool,
}

#[derive(Clone, Debug)]
enum DownloadedFilePath {
    Temporary(Arc<tempfile::TempPath>),
    Stored(::instances::content_store::StoredFileHandle),
}

impl DownloadedFile {
    pub fn path(&self) -> &Path {
        match &self.path {
            DownloadedFilePath::Temporary(path) => path.as_ref().as_ref(),
            DownloadedFilePath::Stored(stored_file) => stored_file.path(),
        }
    }

    pub(crate) fn from_stored_file(
        stored_file: ::instances::content_store::StoredFileHandle,
        reused: bool,
    ) -> Self {
        Self {
            reused,
            size: stored_file.size(),
            sha512: stored_file.sha512.clone(),
            path: DownloadedFilePath::Stored(stored_file),
        }
    }

    /// The file of a download that is not in the store yet.
    pub(crate) fn into_temporary(self) -> crate::Result<tempfile::TempPath> {
        let DownloadedFilePath::Temporary(path) = self.path else {
            bail!(ErrorKind::InputError(
                "stored content cannot be staged again".to_string(),
            ));
        };
        Arc::try_unwrap(path).map_err(|_| {
            ErrorKind::InputError(
                "downloaded content is still in use and cannot be published"
                    .to_string(),
            )
            .into()
        })
    }

    pub async fn store_file(
        &self,
        content_store: &ContentStore,
    ) -> crate::Result<::instances::content_store::StoredFileHandle> {
        match &self.path {
            DownloadedFilePath::Stored(stored_file) => Ok(stored_file.clone()),
            DownloadedFilePath::Temporary(_) => {
                Ok(content_store.store_file(self.path()).await?)
            }
        }
    }

    pub async fn copy_to(
        &self,
        path: &Path,
        semaphore: &IoSemaphore,
    ) -> crate::Result<()> {
        let _permit = semaphore.0.acquire().await?;
        let parent = path.parent().ok_or(ErrorKind::InputError(
            "download destination has no parent directory".to_string(),
        ))?;
        io::create_dir_all(parent).await?;
        let parent = parent.to_path_buf();
        let temporary = tokio::task::spawn_blocking(move || {
            tempfile::NamedTempFile::new_in(parent)
                .map(|file| file.into_temp_path())
        })
        .await??;
        ::instances::content_store::writable_copy(self.path(), &temporary)
            .await?;
        // On this task: after a cancel another thread would still do it, while the undo runs.
        io::place(temporary, path).await?;
        Ok(())
    }
}

enum FetchBody {
    Memory(Bytes),
    File(DownloadedFile),
}

/// One file to get, or an answer.
struct Get<'a> {
    url: &'a str,
    sha1: Option<&'a str>,
    meta: Option<&'a DownloadMeta>,
    client: &'a reqwest::Client,
    limit: &'a Semaphore,
    /// The folder a file goes to. Without one the answer stays in memory.
    folder: Option<&'a Path>,
}

/// Gets files and answers from the internet, some at a time, as who is signed in. Clones share the
/// limits.
#[derive(Clone)]
pub struct Downloads {
    files: Arc<Semaphore>,
    /// Apart from `files`, so that requests still get through while a big install downloads.
    requests: Arc<Semaphore>,
    sessions: Sessions,
}

impl Downloads {
    /// At most `at_once` files, and as many requests, at the same time.
    pub fn new(at_once: usize, sessions: Sessions) -> Self {
        Self {
            files: Arc::new(Semaphore::new(at_once)),
            requests: Arc::new(Semaphore::new(at_once)),
            sessions,
        }
    }

    /// Waits for a place among the requests, for one that is made elsewhere.
    pub(crate) async fn request_turn(
        &self,
    ) -> crate::Result<SemaphorePermit<'_>> {
        Ok(self.requests.acquire().await?)
    }

    /// A small file, such as an icon.
    pub async fn bytes(&self, url: &str) -> crate::Result<Bytes> {
        self.in_memory(Get {
            url,
            sha1: None,
            meta: None,
            client: &INSECURE_REQWEST_CLIENT,
            limit: &self.files,
            folder: None,
        })
        .await
    }

    /// The JSON at `url`, which counts as a request.
    pub async fn json<T: DeserializeOwned>(
        &self,
        url: &str,
    ) -> crate::Result<T> {
        let bytes = self
            .in_memory(Get {
                url,
                sha1: None,
                meta: None,
                client: &INSECURE_REQWEST_CLIENT,
                limit: &self.requests,
                folder: None,
            })
            .await?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    /// A small file that somebody waits for, so it counts as a request.
    pub async fn requested_bytes(
        &self,
        url: &str,
        sha1: Option<&str>,
        meta: Option<&DownloadMeta>,
    ) -> crate::Result<Bytes> {
        self.in_memory(Get {
            url,
            sha1,
            meta,
            client: &REQWEST_CLIENT,
            limit: &self.requests,
            folder: None,
        })
        .await
    }

    /// Posts JSON, which counts as a request.
    pub async fn post_json(
        &self,
        url: &str,
        body: serde_json::Value,
    ) -> crate::Result<()> {
        let _permit = self.request_turn().await?;

        let mut req = INSECURE_REQWEST_CLIENT.post(url).json(&body);

        if let Some(creds) = self.sessions.modrinth_token(url) {
            req = req.header("Authorization", creds);
        }

        req.send().await?.error_for_status()?;
        Ok(())
    }

    /// Downloads to a new file in `folder`, which is removed when its last owner is dropped.
    pub async fn file(
        &self,
        url: &str,
        sha1: Option<&str>,
        folder: &Path,
        progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedFile> {
        let get = Get {
            url,
            sha1,
            meta: None,
            client: &INSECURE_REQWEST_CLIENT,
            limit: &self.files,
            folder: Some(folder),
        };
        self.to_file(get, progress).await
    }

    /// As [`file`](Self::file), over https from the first of `mirrors` that works.
    pub(crate) async fn file_from(
        &self,
        mirrors: &[&str],
        sha1: Option<&str>,
        meta: Option<&DownloadMeta>,
        folder: &Path,
        mut progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedFile> {
        let mut last = None;
        for &url in mirrors {
            let get = Get {
                url,
                sha1,
                meta,
                client: &REQWEST_CLIENT,
                limit: &self.files,
                folder: Some(folder),
            };
            match self.to_file(get, progress.as_deref_mut()).await {
                Ok(file) => return Ok(file),
                Err(error) => last = Some(error),
            }
        }
        Err(last.unwrap_or_else(|| {
            ErrorKind::InputError("no mirrors provided".to_string()).into()
        }))
    }

    /// The file at `mirrors`, from the store or else downloaded into it.
    pub async fn to_store(
        &self,
        store: &ContentStore,
        mirrors: &[&str],
        sha512: Option<&str>,
        size: Option<u64>,
        meta: Option<&DownloadMeta>,
        progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<GetFileResult> {
        let sha512 = sha512.ok_or(StoreError::NoHash)?;
        store
            .get_or_download(sha512, async {
                let download = self
                    .file_from(mirrors, None, meta, &store.staging(), progress)
                    .await?;
                if let Some(expected_size) = size
                    && expected_size != download.size
                {
                    warn!(
                        expected_size,
                        actual_size = download.size,
                        %sha512,
                        "Downloaded content differs from the declared size"
                    );
                }
                download.into_temporary()
            })
            .await
    }

    async fn in_memory(&self, get: Get<'_>) -> crate::Result<Bytes> {
        match self.get(get, None).await? {
            FetchBody::Memory(bytes) => Ok(bytes),
            FetchBody::File(_) => unreachable!("there is no folder for a file"),
        }
    }

    async fn to_file(
        &self,
        get: Get<'_>,
        progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<DownloadedFile> {
        match self.get(get, progress).await? {
            FetchBody::File(file) => Ok(file),
            FetchBody::Memory(_) => {
                unreachable!("there is a folder for a file")
            }
        }
    }

    #[tracing::instrument(skip_all, fields(url = get.url))]
    async fn get(
        &self,
        get: Get<'_>,
        mut progress: Option<&mut FetchProgressFn<'_>>,
    ) -> crate::Result<FetchBody> {
        let Get { url, sha1, .. } = get;
        let creds = self.sessions.modrinth_token(url);
        let meta = get.meta.map(DownloadMeta::to_header_value);

        for attempt in 1..=(FETCH_ATTEMPTS + 1) {
            let permit = get.limit.acquire().await?;

            let mut req = get.client.get(url);
            if let Some(creds) = &creds {
                req = req.header("Authorization", creds);
            }
            if let Some(meta) = &meta {
                tracing::debug!("Sending download analytics: {meta}");
                req = req.header(DOWNLOAD_META_HEADER, meta);
            }

            let resp = match Box::pin(req.send()).await {
                Ok(resp) => resp,
                Err(_) if attempt <= FETCH_ATTEMPTS => continue,
                Err(error) => bail!(fetch_error(url, &error)),
            };

            if let Some(retry_in) = asked_to_wait(&resp) {
                warn!(url, ?retry_in, "A server got too many requests");
                drop((resp, permit));
                wait_for_turn(retry_in, attempt).await?;
                continue;
            }

            let status = resp.status();
            if status.is_server_error() && attempt <= FETCH_ATTEMPTS {
                continue;
            }
            if let Some(status_error) = resp.error_for_status_ref().err() {
                if let Ok(mut error) = resp.json::<LabrinthError>().await {
                    error.status = Some(status.as_u16());
                    error.method = Some("GET".to_string());
                    error.url = Some(url.to_string());
                    return Err(error.into());
                }
                bail!(fetch_error(url, &status_error));
            }

            let body = match get.folder {
                Some(folder) => {
                    read_file_response(resp, progress.as_deref_mut(), folder)
                        .await
                        .map(FetchBody::File)
                }
                None => resp
                    .bytes()
                    .await
                    .map(FetchBody::Memory)
                    .map_err(crate::Error::from),
            };
            let body = match body {
                Ok(body) => body,
                Err(error)
                    if attempt <= FETCH_ATTEMPTS
                        && error.is::<reqwest::Error>() =>
                {
                    continue;
                }
                Err(error) => match error.downcast_ref() {
                    Some(lost) => bail!(fetch_error(url, lost)),
                    None => return Err(error),
                },
            };

            if let Some(sha1) = sha1 {
                let hash = match &body {
                    FetchBody::Memory(bytes) => {
                        sha1_async(bytes.clone()).await?
                    }
                    FetchBody::File(file) => {
                        sha1_file_async(file.path()).await?.1
                    }
                };
                if &*hash != sha1 {
                    if attempt <= FETCH_ATTEMPTS {
                        continue;
                    }
                    bail!(ErrorKind::HashError(sha1.to_string(), hash));
                }
            }

            tracing::trace!("Done downloading URL {url}");
            return Ok(body);
        }

        unreachable!()
    }
}

/// What the player reads when getting `url` failed with `error`.
pub(crate) fn fetch_error(url: &str, error: &reqwest::Error) -> ErrorKind {
    FetchError::new(url, error).into()
}

async fn read_file_response(
    response: reqwest::Response,
    mut progress: Option<&mut FetchProgressFn<'_>>,
    folder: &Path,
) -> crate::Result<DownloadedFile> {
    use futures::StreamExt;
    let (mut file, path) = temporary_file(Some(folder)).await?;
    let total = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut hasher = ContentHasher::default();
    let mut size = 0_u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        file.write_all(&chunk).await?;
        hasher.update(&chunk);
        size += chunk.len() as u64;
        if let Some(progress) = progress.as_mut() {
            progress(size, total).await?;
        }
    }
    io::finish(&mut file).await?;
    drop(file);
    let hashes = hasher.finish(size);
    Ok(DownloadedFile {
        path: DownloadedFilePath::Temporary(Arc::new(path)),
        reused: false,
        size,
        sha512: hashes.sha512,
    })
}

/// The file at `mirrors` from the library, where it is downloaded to when it is not there.
pub async fn fetch_content_file(
    state: &crate::Engine,
    mirrors: &[&str],
    sha512: Option<&str>,
    size: Option<u64>,
    download_meta: Option<&DownloadMeta>,
    progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<DownloadedFile> {
    let acquired = state
        .downloads
        .to_store(
            &state.content_store,
            mirrors,
            sha512,
            size,
            download_meta,
            progress,
        )
        .await?;
    Ok(DownloadedFile::from_stored_file(
        acquired.stored_file,
        acquired.reused,
    ))
}

/// Whether `url` points at the Modrinth CDN, compared by scheme and exact
/// domain so that look-alike hosts such as `cdn.modrinth.com.example.com`
/// never receive the user's credentials.
pub(crate) fn is_modrinth_cdn_url(url: &str) -> bool {
    let url = url::Url::parse(url);

    url.is_ok_and(|url| {
        url.domain() == Some("cdn.modrinth.com") && url.scheme() == "https"
    })
}

pub async fn copy(
    src: impl AsRef<Path>,
    dest: impl AsRef<Path>,
    semaphore: &IoSemaphore,
) -> crate::Result<()> {
    let src: &Path = src.as_ref();
    let dest = dest.as_ref();

    let _permit = semaphore.0.acquire().await?;

    if let Some(parent) = dest.parent() {
        io::create_dir_all(parent).await?;
    }

    io::copy(src, dest).await?;
    tracing::trace!(
        "Done copying file {} to {}",
        src.display(),
        dest.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::net::TcpListener;

    use super::*;

    /// Answers one request with each of `answers`, a status line with headers, and then no more.
    async fn serve(answers: &'static [&'static str]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            for answer in answers {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                while stream.read_line(&mut line).await.unwrap() > 2 {
                    line.clear();
                }
                let answer = format!(
                    "HTTP/1.1 {answer}\r\nconnection: close\r\ncontent-length: 2\r\n\r\nok"
                );
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        url
    }

    async fn get(url: &str) -> crate::Result<Bytes> {
        crate::install_crypto_provider();
        Downloads::new(1, Sessions::new(None)).bytes(url).await
    }

    #[tokio::test]
    async fn a_failed_download_says_what_failed_and_what_to_do() {
        let closed = serve(&[]).await;
        let gone = serve(&["404 Not Found"]).await;
        let down = serve(&["500 Oops", "500 Oops", "500 Oops"]).await;
        for (url, says) in [
            (
                format!("{closed}/a.jar"),
                "Could not reach 127.0.0.1. Check the internet connection and try again.",
            ),
            (
                format!("{gone}/mods/a.jar?key=secret"),
                "127.0.0.1 does not give the file a.jar (error 404). It may be gone, so try another version.",
            ),
            (
                format!("{down}/a.jar"),
                "127.0.0.1 has a problem right now (error 500). Try again in a few minutes.",
            ),
        ] {
            let error = get(&url).await.unwrap_err();
            assert_eq!(format!("{error:#}"), says);
            assert_eq!(crate::error_code(&error), "network_error");
        }
    }

    #[tokio::test]
    async fn too_many_requests_waits_as_long_as_the_answer_says() {
        let busy = serve(&["429 Too Many\r\nretry-after: 1", "200 OK"]).await;
        let started = std::time::Instant::now();
        assert_eq!(get(&busy).await.unwrap(), "ok");
        assert!(started.elapsed() >= Duration::from_secs(1));

        let busy =
            serve(&["429 Too Many\r\nretry-after: 3600", "200 OK"]).await;
        assert!(matches!(
            get(&busy).await.unwrap_err().downcast_ref(),
            Some(ErrorKind::RateLimited { retry_in })
                if *retry_in == Duration::from_secs(3600)
        ));
    }

    #[test]
    fn test_modrinth_cdn_url_matches_exact_domain() {
        assert!(is_modrinth_cdn_url(
            "https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium.jar"
        ));
        assert!(is_modrinth_cdn_url("https://cdn.modrinth.com:443/data/x"));
        assert!(is_modrinth_cdn_url("https://CDN.modrinth.com/data/x"));

        assert!(!is_modrinth_cdn_url(
            "https://cdn.modrinth.com.example.com/data/x"
        ));
        assert!(!is_modrinth_cdn_url(
            "https://cdn.modrinth.com@example.com/"
        ));
        assert!(!is_modrinth_cdn_url("https://cdn.modrinth.comexample.com/"));
        assert!(!is_modrinth_cdn_url("http://cdn.modrinth.com/data/x"));
        assert!(!is_modrinth_cdn_url("not a url"));
    }
}
