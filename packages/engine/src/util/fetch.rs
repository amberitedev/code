//! Functions for fetching information from the Internet

mod fence;
mod pack;
mod rate_limit;

pub(crate) use self::pack::{PackHash, fetch_pack_file, pack_client};
pub(crate) use self::rate_limit::wait_for_local_api_rate_limit;

use self::fence::GLOBAL_FETCH_FENCE;
use self::rate_limit::{
    GLOBAL_API_RATE_LIMIT, LOCAL_API_RATE_LIMIT_WAIT,
    WAIT_FOR_LOCAL_API_RATE_LIMIT,
};
use crate::feeds::LoadingBarId;
use crate::feeds::emit_loading;
use crate::state::Sessions;
use crate::{ErrorKind, LabrinthError};
use ::instances::{
    content_hash::{
        ContentHasher, sha1_async, sha1_file_async, temporary_file,
    },
    content_store::{ContentStore, GetFileResult, StoreError},
    io::{self, IoSemaphore},
};
use anyhow::{Context, bail};
use bytes::Bytes;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant, SystemTime};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;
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

#[derive(Debug, Clone)]
pub struct FetchSemaphore(pub Arc<Semaphore>);

fn reqwest_client_builder_with_timeout() -> reqwest::ClientBuilder {
    reqwest_client_builder().read_timeout(Duration::from_secs(30))
}

fn reqwest_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Some(Duration::from_secs(10)))
        .user_agent(crate::launcher_user_agent())
}

pub static INSECURE_REQWEST_CLIENT: LazyLock<reqwest::Client> =
    LazyLock::new(|| {
        reqwest_client_builder_with_timeout()
            .build()
            .expect("client configuration should be valid")
    });

// The engine's own tests serve downloads from a plain local server; every build ships https only.
pub static REQWEST_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest_client_builder_with_timeout()
        .https_only(!cfg!(test))
        .build()
        .expect("client configuration should be valid")
});

pub static NO_TIMEOUT_REQWEST_CLIENT: LazyLock<reqwest::Client> =
    LazyLock::new(|| {
        reqwest_client_builder()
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

/// Downloads and verifies a temporary file, which is removed when its last owner is dropped.
pub async fn fetch_file(
    url: &str,
    sha1: Option<&str>,
    download_meta: Option<&DownloadMeta>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    progress: Option<&mut FetchProgressFn<'_>>,
    staging: &Path,
) -> crate::Result<DownloadedFile> {
    let body = fetch_advanced_with_target(
        Method::GET,
        url,
        sha1,
        None,
        None,
        None,
        download_meta,
        None,
        uri_path,
        semaphore,
        sessions,
        &INSECURE_REQWEST_CLIENT,
        progress,
        true,
        Some(staging),
    )
    .await?;
    match body {
        FetchBody::File(file) => Ok(file),
        FetchBody::Memory(_) => unreachable!("requested a file download"),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn fetch_file_mirrors_in(
    mirrors: &[&str],
    sha1: Option<&str>,
    download_meta: Option<&DownloadMeta>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    mut progress: Option<&mut FetchProgressFn<'_>>,
    staging: Option<&Path>,
) -> crate::Result<DownloadedFile> {
    if mirrors.is_empty() {
        bail!(ErrorKind::InputError("no mirrors provided".to_string()));
    }
    for (index, mirror) in mirrors.iter().enumerate() {
        let body = fetch_advanced_with_target(
            Method::GET,
            mirror,
            sha1,
            None,
            None,
            None,
            download_meta,
            None,
            uri_path,
            semaphore,
            sessions,
            &REQWEST_CLIENT,
            progress.as_deref_mut(),
            true,
            staging,
        )
        .await;
        match body {
            Ok(FetchBody::File(file)) => return Ok(file),
            Ok(FetchBody::Memory(_)) => {
                unreachable!("requested a file download")
            }
            Err(error) if index + 1 == mirrors.len() => return Err(error),
            Err(_) => {}
        }
    }
    unreachable!()
}

async fn read_file_response(
    response: reqwest::Response,
    mut progress: Option<&mut FetchProgressFn<'_>>,
    staging: Option<&Path>,
) -> crate::Result<DownloadedFile> {
    use futures::StreamExt;
    let (mut file, path) = temporary_file(staging).await?;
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

/// The file at `mirrors`, from the store or else downloaded into it.
pub async fn download_to_store(
    store: &ContentStore,
    mirrors: &[&str],
    sha512: Option<&str>,
    size: Option<u64>,
    download_meta: Option<&DownloadMeta>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<GetFileResult> {
    let sha512 = sha512.ok_or(StoreError::NoHash)?;
    store
        .get_or_download(sha512, async {
            let download = fetch_file_mirrors_in(
                mirrors,
                None,
                download_meta,
                None,
                semaphore,
                sessions,
                progress,
                Some(&store.staging()),
            )
            .await?;
            if let Some(expected_size) = size
                && expected_size != download.size
            {
                tracing::warn!(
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

pub async fn fetch_content_file(
    state: &crate::Engine,
    mirrors: &[&str],
    sha512: Option<&str>,
    size: Option<u64>,
    download_meta: Option<&DownloadMeta>,
    progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<DownloadedFile> {
    let acquired = download_to_store(
        &state.content_store,
        mirrors,
        sha512,
        size,
        download_meta,
        &state.fetch_semaphore,
        &state.sessions,
        progress,
    )
    .await?;
    Ok(DownloadedFile::from_stored_file(
        acquired.stored_file,
        acquired.reused,
    ))
}

async fn read_memory_response(
    response: reqwest::Response,
    url: &str,
    loading_bar: Option<(&LoadingBarId, f64)>,
    mut progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<Bytes> {
    let total_size = response.content_length();
    if ((loading_bar.is_none() && progress.is_none()) || total_size.is_none())
        && !crate::install::control::is_install()
    {
        return response.bytes().await.with_context(|| {
            format!("failed to read response body from {url}")
        });
    }
    use futures::StreamExt;
    let total_size = total_size.unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.with_context(|| {
            format!("failed to read response body from {url}")
        })?;
        bytes.extend_from_slice(&chunk);
        if let Some((bar, total)) = loading_bar
            && total_size > 0
        {
            emit_loading(
                bar,
                chunk.len() as f64 / total_size as f64 * total,
                None,
            )?;
        }
        if let Some(progress) = progress.as_mut() {
            progress(bytes.len() as u64, total_size).await?;
        }
    }
    Ok(Bytes::from(bytes))
}

#[tracing::instrument(skip(semaphore, sessions))]
pub async fn fetch(
    url: &str,
    sha1: Option<&str>,
    download_meta: Option<&DownloadMeta>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<Bytes> {
    fetch_advanced(
        Method::GET,
        url,
        sha1,
        None,
        None,
        download_meta,
        None,
        uri_path,
        semaphore,
        sessions,
    )
    .await
}

#[tracing::instrument(skip(semaphore, sessions))]
pub async fn fetch_with_client(
    url: &str,
    sha1: Option<&str>,
    download_meta: Option<&DownloadMeta>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    client: &reqwest::Client,
) -> crate::Result<Bytes> {
    fetch_advanced_with_client(
        Method::GET,
        url,
        sha1,
        None,
        None,
        download_meta,
        None,
        uri_path,
        semaphore,
        sessions,
        client,
    )
    .await
}

#[tracing::instrument(skip(json_body, semaphore, sessions))]
pub async fn fetch_json<T>(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<T>
where
    T: DeserializeOwned,
{
    let result = fetch_advanced(
        method, url, sha1, json_body, None, None, None, uri_path, semaphore,
        sessions,
    )
    .await?;
    let value = serde_json::from_slice(&result)?;
    Ok(value)
}

/// Downloads a file with retry and checksum functionality, and a specific
/// [`reqwest::Client`].
#[tracing::instrument(skip(json_body, semaphore, sessions, header))]
#[allow(clippy::too_many_arguments)]
pub async fn fetch_advanced(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    header: Option<(&str, &str)>,
    download_meta: Option<&DownloadMeta>,
    loading_bar: Option<(&LoadingBarId, f64)>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<Bytes> {
    fetch_advanced_with_client(
        method,
        url,
        sha1,
        json_body,
        header,
        download_meta,
        loading_bar,
        uri_path,
        semaphore,
        sessions,
        &INSECURE_REQWEST_CLIENT,
    )
    .await
}

#[tracing::instrument(skip(json_body, semaphore, sessions, progress, header))]
#[allow(clippy::too_many_arguments)]
pub async fn fetch_advanced_with_progress(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    header: Option<(&str, &str)>,
    download_meta: Option<&DownloadMeta>,
    loading_bar: Option<(&LoadingBarId, f64)>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<Bytes> {
    fetch_advanced_with_client_and_progress(
        method,
        url,
        sha1,
        json_body,
        None,
        header,
        download_meta,
        loading_bar,
        uri_path,
        semaphore,
        sessions,
        &INSECURE_REQWEST_CLIENT,
        progress,
    )
    .await
}

/// Downloads a file with retry and checksum functionality
#[tracing::instrument(skip(json_body, semaphore, sessions, header))]
#[allow(clippy::too_many_arguments)]
pub async fn fetch_advanced_with_client(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    header: Option<(&str, &str)>,
    download_meta: Option<&DownloadMeta>,
    loading_bar: Option<(&LoadingBarId, f64)>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    client: &reqwest::Client,
) -> crate::Result<Bytes> {
    fetch_advanced_with_client_and_progress(
        method,
        url,
        sha1,
        json_body,
        None,
        header,
        download_meta,
        loading_bar,
        uri_path,
        semaphore,
        sessions,
        client,
        None,
    )
    .await
}

#[tracing::instrument(skip(
    json_body, bytes_body, semaphore, sessions, client, progress, header
))]
#[allow(clippy::too_many_arguments)]
async fn fetch_advanced_with_client_and_progress(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    bytes_body: Option<Bytes>,
    header: Option<(&str, &str)>,
    download_meta: Option<&DownloadMeta>,
    loading_bar: Option<(&LoadingBarId, f64)>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    client: &reqwest::Client,
    progress: Option<&mut FetchProgressFn<'_>>,
) -> crate::Result<Bytes> {
    let body = fetch_advanced_with_target(
        method,
        url,
        sha1,
        json_body,
        bytes_body,
        header,
        download_meta,
        loading_bar,
        uri_path,
        semaphore,
        sessions,
        client,
        progress,
        false,
        None,
    )
    .await?;
    match body {
        FetchBody::Memory(bytes) => Ok(bytes),
        FetchBody::File(_) => unreachable!("requested an in-memory response"),
    }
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

async fn fetch_advanced_with_target(
    method: Method,
    url: &str,
    sha1: Option<&str>,
    json_body: Option<serde_json::Value>,
    bytes_body: Option<Bytes>,
    header: Option<(&str, &str)>,
    download_meta: Option<&DownloadMeta>,
    loading_bar: Option<(&LoadingBarId, f64)>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
    client: &reqwest::Client,
    mut progress: Option<&mut FetchProgressFn<'_>>,
    to_file: bool,
    file_staging: Option<&Path>,
) -> crate::Result<FetchBody> {
    let header = header.filter(|(name, _)| {
        !name.eq_ignore_ascii_case("authorization")
            || crate::self_hosted::accounts::may_send_credentials(sessions, url)
    });
    let is_api_url = url.starts_with(env!("MODRINTH_API_URL"))
        || url.starts_with(env!("MODRINTH_API_URL_V3"));
    let fence_key = if is_api_url { uri_path } else { None };
    let wait_for_local_rate_limit = is_api_url
        && (crate::install::control::is_install()
            || WAIT_FOR_LOCAL_API_RATE_LIMIT.try_with(|_| ()).is_ok());
    let mut rate_limit_deadline = None;

    let creds = if header
        .as_ref()
        .is_none_or(|x| &*x.0.to_lowercase() != "authorization")
    {
        sessions.modrinth_token(url)
    } else {
        None
    };

    let download_meta_header = download_meta
        .map(|m| (DOWNLOAD_META_HEADER.to_string(), m.to_header_value()));

    for attempt in 1..=(FETCH_ATTEMPTS + 1) {
        if let Some(fence_key) = fence_key
            && GLOBAL_FETCH_FENCE.is_blocked(fence_key)
        {
            bail!(ErrorKind::ApiIsDownError(
                GLOBAL_FETCH_FENCE.latest_block_minutes(),
            ));
        }

        let permit = loop {
            let permit = semaphore.0.acquire().await?;
            if is_api_url && let Err(error) = GLOBAL_API_RATE_LIMIT.check() {
                let retry_after =
                    GLOBAL_API_RATE_LIMIT.retry_in().unwrap_or_default();
                if wait_for_local_rate_limit {
                    let deadline =
                        rate_limit_deadline.get_or_insert_with(|| {
                            Instant::now() + LOCAL_API_RATE_LIMIT_WAIT
                        });
                    if retry_after
                        <= deadline.saturating_duration_since(Instant::now())
                    {
                        drop(permit);
                        tokio::time::sleep(retry_after).await;
                        continue;
                    }
                }
                warn!(
                    request_path = %url.split('?').next().unwrap_or(url),
                    ?uri_path,
                    attempt,
                    error = %error,
                    "Modrinth API request blocked by local rate limiter"
                );
                return Err(error);
            }
            if let Some(fence_key) = fence_key
                && GLOBAL_FETCH_FENCE.is_blocked(fence_key)
            {
                bail!(ErrorKind::ApiIsDownError(
                    GLOBAL_FETCH_FENCE.latest_block_minutes(),
                ));
            }
            break permit;
        };

        let mut req = client.request(method.clone(), url);

        if let Some(body) = &json_body {
            req = req.json(body);
        } else if let Some(body) = bytes_body.clone() {
            req = req.body(body);
        }

        if let Some(header) = header {
            req = req.header(header.0, header.1);
        }

        if let Some(ref creds) = creds {
            req = req.header("Authorization", creds);
        }

        if let Some((name, value)) = &download_meta_header {
            tracing::debug!("Sending download analytics: {value}");
            req = req.header(name.as_str(), value.as_str());
        }

        let result = Box::pin(async {
            if let Some(fence_key) = fence_key
                && GLOBAL_FETCH_FENCE.is_blocked(fence_key)
            {
                bail!(ErrorKind::ApiIsDownError(
                    GLOBAL_FETCH_FENCE.latest_block_minutes(),
                ));
            }
            Ok::<_, crate::Error>(req.send().await)
        })
        .await?;
        match result {
            Ok(resp) => {
                if is_api_url
                    && let Some(error) =
                        GLOBAL_API_RATE_LIMIT.handle_response(&resp)
                {
                    warn!(
                        request_path = %url.split('?').next().unwrap_or(url),
                        ?uri_path,
                        attempt,
                        retry_after = ?resp.headers().get(reqwest::header::RETRY_AFTER),
                        error = %error,
                        "Modrinth API returned HTTP 429"
                    );
                    return Err(error.into());
                }

                if let Some(retry_in) = asked_to_wait(&resp) {
                    warn!(url, ?retry_in, "A server got too many requests");
                    drop((resp, permit));
                    wait_for_turn(retry_in, attempt).await?;
                    continue;
                }

                if resp.status().is_server_error() {
                    if let Some(fence_key) = fence_key {
                        GLOBAL_FETCH_FENCE.record_fail(fence_key);
                    }

                    if attempt <= FETCH_ATTEMPTS {
                        continue;
                    }
                }

                if resp.status().is_client_error()
                    || resp.status().is_server_error()
                {
                    let status = resp.status();
                    let backup_error = resp.error_for_status_ref().unwrap_err();
                    if let Ok(mut error) = resp.json::<LabrinthError>().await {
                        error.status = Some(status.as_u16());
                        error.method = Some(method.as_str().to_string());
                        error.url = Some(url.to_string());
                        error.route = uri_path.map(str::to_string);
                        return Err(error.into());
                    }
                    return Err(backup_error.into());
                }

                let bytes = if to_file {
                    read_file_response(
                        resp,
                        progress.as_deref_mut(),
                        file_staging,
                    )
                    .await
                    .map(FetchBody::File)
                } else {
                    read_memory_response(
                        resp,
                        url,
                        loading_bar,
                        progress.as_deref_mut(),
                    )
                    .await
                    .map(FetchBody::Memory)
                };

                if let Ok(bytes) = bytes {
                    if let Some(sha1) = sha1 {
                        let hash = match &bytes {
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
                            } else {
                                bail!(ErrorKind::HashError(
                                    sha1.to_string(),
                                    hash,
                                ));
                            }
                        }
                    }

                    tracing::trace!("Done downloading URL {url}");

                    if let Some(fence_key) = fence_key {
                        GLOBAL_FETCH_FENCE.record_ok(fence_key);
                    }

                    return Ok(bytes);
                } else if attempt <= FETCH_ATTEMPTS
                    && bytes
                        .as_ref()
                        .is_err_and(anyhow::Error::is::<reqwest::Error>)
                {
                    continue;
                } else {
                    bytes?;
                }
            }
            Err(_) if attempt <= FETCH_ATTEMPTS => continue,
            Err(err) => {
                return Err(err.into());
            }
        }
    }

    unreachable!()
}

/// Downloads a file from specified mirrors
#[tracing::instrument(skip(semaphore, sessions))]
pub async fn fetch_mirrors(
    mirrors: &[&str],
    sha1: Option<&str>,
    download_meta: Option<&DownloadMeta>,
    uri_path: Option<&'static str>,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<Bytes> {
    if mirrors.is_empty() {
        bail!(ErrorKind::InputError("no mirrors provided".to_string()));
    }

    for (index, mirror) in mirrors.iter().enumerate() {
        let result = fetch_with_client(
            mirror,
            sha1,
            download_meta,
            uri_path,
            semaphore,
            sessions,
            &REQWEST_CLIENT,
        )
        .await;

        if result.is_ok() || (result.is_err() && index == (mirrors.len() - 1)) {
            return result;
        }
    }

    unreachable!()
}

/// Posts a JSON to a URL
#[tracing::instrument(skip(json_body, semaphore, sessions))]
pub async fn post_json(
    url: &str,
    json_body: serde_json::Value,
    semaphore: &FetchSemaphore,
    sessions: &Sessions,
) -> crate::Result<()> {
    let _permit = semaphore.0.acquire().await?;

    let mut req = INSECURE_REQWEST_CLIENT.post(url).json(&json_body);

    if let Some(creds) = sessions.modrinth_token(url) {
        req = req.header("Authorization", creds);
    }

    req.send().await?.error_for_status()?;
    Ok(())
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
    use super::*;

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
