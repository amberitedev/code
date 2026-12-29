//! The client for Cores' stores (`StoreApi`), used by an owner's App to store a version, by
//! members' Apps and Cores to fetch its files, and by a store to pull a version from another Core.
//!
//! A Core serves HTTPS with a certificate it made itself, so each Core gets a client that trusts
//! only the certificate whose SHA-256 the backend handed out. Only `https://ip:port` addresses are
//! used, so a ticket never leaves over plain HTTP, and no proxy is used.

use std::{
    collections::HashMap,
    future::Future,
    io,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use bytes::Bytes;
use connect::{CoreAddress, tls};
use futures::{Stream, StreamExt, TryStreamExt, stream::BoxStream};
use rsfx::http::http::{
    HeaderValue, Request, Response, StatusCode, header::USER_AGENT,
};
use rsfx::{
    http::HttpClient,
    http_api::{Body, ClientError, HttpApiClient, WithHeaders},
};
use shared::Hash;
use tokio::io::AsyncReadExt;

use crate::{
    EgressSpent, InvalidUpload, MAX_VERSION_LIST_BYTES, NotHeld, PullFailed,
    RangeNotSatisfiable, StoreApi, StoreBusy, StoreFailed, StoreFull,
    StoreHost, TicketRefused, UploadAbandoned, UploadStatus, VersionList,
    objects::ObjectExt,
    store_api::{
        Client, GetObjectError, GetObjectHeaders, GetObjectParams,
        ListVersionError, ListVersionHeaders, ListVersionParams,
        MissingObjectsError, MissingObjectsHeaders, MissingObjectsParams,
        MissingObjectsPayload, UploadVersionError, UploadVersionHeaders,
        UploadVersionParams,
    },
};

/// How long a call waits for the answer to start. An upload has no such limit: its answer comes
/// only after the whole body.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(30);
/// How long an answer's body waits for its next bytes.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("the Core's storage is full")]
    DiskFull,
    #[error("the Core has used up today's transfer allowance")]
    EgressSpent,
    /// Every download slot is taken, or the caller's address was refused too often.
    #[error("the Core is busy: {0}")]
    Busy(String),
    #[error("the Core refused the ticket: {0}")]
    Ticket(String),
    #[error("the Core does not have this")]
    NotHeld,
    #[error("the Core refused: {0}")]
    Refused(String),
    #[error("could not reach the Core: {0}")]
    Unreachable(String),
}

impl From<TicketRefused> for StoreError {
    fn from(error: TicketRefused) -> Self {
        Self::Ticket(error.message)
    }
}

impl From<StoreBusy> for StoreError {
    fn from(error: StoreBusy) -> Self {
        Self::Busy(error.message)
    }
}

impl From<EgressSpent> for StoreError {
    fn from(_: EgressSpent) -> Self {
        Self::EgressSpent
    }
}

impl From<NotHeld> for StoreError {
    fn from(_: NotHeld) -> Self {
        Self::NotHeld
    }
}

impl From<RangeNotSatisfiable> for StoreError {
    fn from(error: RangeNotSatisfiable) -> Self {
        Self::Refused(format!("the object has only {} bytes", error.size))
    }
}

impl From<InvalidUpload> for StoreError {
    fn from(error: InvalidUpload) -> Self {
        Self::Refused(error.message)
    }
}

impl From<StoreFull> for StoreError {
    fn from(_: StoreFull) -> Self {
        Self::DiskFull
    }
}

impl From<UploadAbandoned> for StoreError {
    fn from(_: UploadAbandoned) -> Self {
        Self::Refused("the upload was abandoned".into())
    }
}

impl From<PullFailed> for StoreError {
    fn from(error: PullFailed) -> Self {
        Self::Refused(error.message)
    }
}

impl From<StoreFailed> for StoreError {
    fn from(_: StoreFailed) -> Self {
        Self::Refused("the store failed".into())
    }
}

/// A route's failures as [`StoreError`]s.
macro_rules! store_errors {
    ($($error:ident { $($variant:ident),* })*) => {$(
        impl From<ClientError<$error>> for StoreError {
            fn from(error: ClientError<$error>) -> Self {
                match error {
                    ClientError::Failure(failure) => match failure {
                        $($error::$variant(error) => error.into(),)*
                    },
                    ClientError::Transport(error) => Self::Unreachable(error.to_string()),
                    other => Self::Refused(other.to_string()),
                }
            }
        }
    )*};
}

store_errors! {
    ListVersionError { TicketRefused, StoreBusy, NotHeld, StoreFailed }
    UploadVersionError { TicketRefused, InvalidUpload, StoreFull, UploadAbandoned, StoreFailed }
    MissingObjectsError { TicketRefused, StoreFailed }
    GetObjectError { TicketRefused, StoreBusy, EgressSpent, NotHeld, RangeNotSatisfiable, StoreFailed }
}

/// Reaches Cores' stores. Keep one for the life of the process (the App, the Core and the store
/// each hold one): it reuses a connection per Core and remembers which of a Core's addresses last
/// connected.
pub struct StoreClient {
    user_agent: HeaderValue,
    /// One client per pinned certificate.
    clients: Mutex<HashMap<[u8; 32], HttpClient>>,
    /// The address that last connected, per Core id.
    addresses: Mutex<HashMap<String, String>>,
}

impl StoreClient {
    pub fn new(user_agent: &str) -> Self {
        Self {
            user_agent: HeaderValue::from_str(user_agent)
                .expect("a user agent is a header"),
            clients: Mutex::default(),
            addresses: Mutex::default(),
        }
    }

    /// The client pinned to `core`'s certificate.
    fn http(&self, core: &StoreHost) -> Result<HttpClient, StoreError> {
        let fingerprint = tls::parse_fingerprint(&core.cert_fingerprint)
            .ok_or_else(|| {
                StoreError::Refused("the Core's fingerprint is invalid".into())
            })?;
        let mut clients = self.clients.lock().expect("not poisoned");
        if let Some(client) = clients.get(&fingerprint) {
            return Ok(client.clone());
        }
        let config = tls::pinned_config(fingerprint)
            .map_err(|error| StoreError::Refused(error.to_string()))?;
        let user_agent = self.user_agent.clone();
        let pinned = HttpClient::with_tls(Arc::new(config)).map_request(
            move |mut request| {
                request.headers_mut().insert(USER_AGENT, user_agent.clone());
                request
            },
        );
        let client = HttpClient::make(move |request: Request<Body>| {
            let pinned = pinned.clone();
            async move { Ok(guarded(pinned.execute(request).await?)) }
        });
        clients.insert(fingerprint, client.clone());
        Ok(client)
    }

    /// The addresses to try, the one that last worked first. Only `https://ip:port` ones.
    fn addresses(&self, core: &StoreHost) -> Vec<String> {
        let remembered = self
            .addresses
            .lock()
            .expect("not poisoned")
            .get(&core.id)
            .cloned();
        let mut addresses = Vec::with_capacity(3);
        for address in remembered
            .into_iter()
            .chain([core.address.clone()])
            .chain(core.public_address.clone())
        {
            let Ok(address) = CoreAddress::parse(&address) else {
                continue;
            };
            let address = address.to_string();
            if !addresses.contains(&address) {
                addresses.push(address);
            }
        }
        addresses
    }

    /// Makes a call that can be repeated, at each of `core`'s addresses until one answers.
    async fn send<T, Fut>(
        &self,
        core: &StoreHost,
        call: impl Fn(Client) -> Fut,
    ) -> Result<T, StoreError>
    where
        Fut: Future<Output = Result<T, StoreError>>,
    {
        let http = self.http(core)?.timeout(ANSWER_TIMEOUT);
        let mut unreachable = None;
        for address in self.addresses(core) {
            let client = StoreApi::client(HttpApiClient::with_http_client(
                address.clone(),
                http.clone(),
            ));
            match call(client).await {
                Err(StoreError::Unreachable(error)) => {
                    unreachable = Some(error);
                }
                result => {
                    self.addresses
                        .lock()
                        .expect("not poisoned")
                        .insert(core.id.clone(), address);
                    return result;
                }
            }
        }
        Err(StoreError::Unreachable(
            unreachable
                .unwrap_or_else(|| "the Core has no usable address".into()),
        ))
    }

    /// Which of `objects` the Core lacks for the version `root`.
    pub async fn have(
        &self,
        core: &StoreHost,
        ticket: &str,
        root: Hash,
        objects: &[Hash],
    ) -> Result<UploadStatus, StoreError> {
        self.send(core, |client| async move {
            Ok(client
                .missing_objects(
                    MissingObjectsParams { root: root.into() },
                    MissingObjectsHeaders {
                        authorization: Some(bearer(ticket)),
                        x_forwarded_for: None,
                    },
                    MissingObjectsPayload {
                        objects: objects
                            .iter()
                            .map(|&hash| hash.into())
                            .collect(),
                    },
                )
                .await?)
        })
        .await
    }

    /// Streams the version's list and the given objects to the Core as one tar. `objects` are
    /// `(object hash, object file)` pairs; their sizes come from `list`. `uploaded` counts object
    /// bytes sent.
    pub async fn upload(
        &self,
        core: &StoreHost,
        ticket: &str,
        root: Hash,
        list: &VersionList,
        objects: impl IntoIterator<Item = (Hash, PathBuf)>,
        uploaded: Arc<AtomicU64>,
    ) -> Result<UploadStatus, StoreError> {
        let sizes = list
            .objects
            .iter()
            .map(|object| (object.parsed(), object.size))
            .collect::<HashMap<_, _>>();
        let entries = objects
            .into_iter()
            .filter_map(|(hash, path)| {
                let size = *sizes.get(&hash)?;
                Some((hash.to_string(), path, size))
            })
            .collect::<Vec<_>>();
        let list = serde_json::to_vec(list)
            .map_err(|error| StoreError::Refused(error.to_string()))?;
        // The body streams once, so it goes to the address `have` just reached.
        let Some(address) = self.addresses(core).into_iter().next() else {
            return Err(StoreError::Unreachable(
                "the Core has no usable address".into(),
            ));
        };
        let client = StoreApi::client(HttpApiClient::with_http_client(
            address,
            self.http(core)?,
        ));
        Ok(client
            .upload_version(
                UploadVersionParams { root: root.into() },
                UploadVersionHeaders {
                    authorization: Some(bearer(ticket)),
                    x_forwarded_for: None,
                },
                Body::stream(tar_body(list, entries, uploaded)),
            )
            .await?)
    }

    /// The list of version `root` as the Core stored it.
    pub async fn version_list(
        &self,
        core: &StoreHost,
        ticket: &str,
        root: Hash,
    ) -> Result<VersionList, StoreError> {
        self.send(core, |client| async move {
            Ok(client
                .list_version(
                    ListVersionParams { root: root.into() },
                    ListVersionHeaders {
                        authorization: Some(bearer(ticket)),
                        x_forwarded_for: None,
                    },
                )
                .await?)
        })
        .await
    }

    /// `object` of version `root`, from byte `from` on, unchecked: the caller checks the bytes
    /// against `object` and stops reading at its size. A download that stalls fails.
    pub async fn object(
        &self,
        core: &StoreHost,
        ticket: &str,
        root: Hash,
        object: Hash,
        from: u64,
    ) -> Result<BoxStream<'static, io::Result<Bytes>>, StoreError> {
        let WithHeaders { body, headers } = self
            .send(core, |client| async move {
                Ok(client
                    .get_object(
                        GetObjectParams {
                            root: root.into(),
                            object: object.into(),
                        },
                        GetObjectHeaders {
                            authorization: Some(bearer(ticket)),
                            x_forwarded_for: None,
                            range: format!("bytes={from}-"),
                        },
                    )
                    .await?)
            })
            .await?;
        if !headers.content_range.starts_with(&format!("bytes {from}-")) {
            return Err(StoreError::Refused(format!(
                "the Core sent {} for bytes {from}-",
                headers.content_range
            )));
        }
        Ok(chunks(body).boxed())
    }
}

/// `response` with a body that fails once it stalls, and, but for an object's bytes (206), once
/// it passes [`MAX_VERSION_LIST_BYTES`]: no other answer is larger than a version list.
fn guarded(response: Response<Body>) -> Response<Body> {
    let streams = response.status() == StatusCode::PARTIAL_CONTENT;
    response.map(|body| {
        let body = stalls_fail(chunks(body));
        if streams {
            return Body::stream(body);
        }
        let mut read = 0;
        Body::stream(body.map(move |chunk| {
            let chunk = chunk?;
            read += chunk.len() as u64;
            if read > MAX_VERSION_LIST_BYTES as u64 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the Core's answer is too large",
                ));
            }
            Ok(chunk)
        }))
    })
}

fn bearer(ticket: &str) -> String {
    format!("Bearer {ticket}")
}

/// The bytes of `body` as they arrive.
pub(crate) fn chunks(
    body: Body,
) -> impl Stream<Item = io::Result<Bytes>> + Send + Unpin + 'static {
    Box::pin(futures::stream::unfold(body, |mut body| async move {
        let chunk = body.chunk().await?;
        Some((chunk.map_err(io::Error::other), body))
    }))
}

/// `body`, failing once its next bytes take longer than [`STALL_TIMEOUT`].
fn stalls_fail(
    body: impl Stream<Item = io::Result<Bytes>> + Send + Unpin + 'static,
) -> impl Stream<Item = io::Result<Bytes>> + Send + 'static {
    futures::stream::unfold(Some(body), |body| async move {
        let mut body = body?;
        match tokio::time::timeout(STALL_TIMEOUT, body.next()).await {
            Ok(Some(chunk)) => Some((chunk, Some(body))),
            Ok(None) => None,
            Err(_) => Some((
                Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "the Core stopped sending",
                )),
                None,
            )),
        }
    })
}

const TAR_BLOCK: u64 = 512;
static TAR_END: [u8; 1024] = [0; 1024];

fn tar_header(name: &str, size: u64) -> io::Result<Bytes> {
    let mut header = tar::Header::new_ustar();
    header.set_path(name)?;
    header.set_size(size);
    header.set_mode(0o644);
    header.set_mtime(0);
    header.set_entry_type(tar::EntryType::Regular);
    header.set_cksum();
    Ok(Bytes::copy_from_slice(header.as_bytes()))
}

fn tar_padding(size: u64) -> Bytes {
    Bytes::from(vec![
        0;
        ((TAR_BLOCK - size % TAR_BLOCK) % TAR_BLOCK) as usize
    ])
}

/// An uncompressed ustar stream: `version.json` first, then each object named by its hash.
fn tar_body(
    list: Vec<u8>,
    entries: Vec<(String, PathBuf, u64)>,
    uploaded: Arc<AtomicU64>,
) -> impl Stream<Item = io::Result<Bytes>> + Send + 'static {
    fn once(bytes: io::Result<Bytes>) -> BoxStream<'static, io::Result<Bytes>> {
        futures::stream::once(futures::future::ready(bytes)).boxed()
    }

    let list_size = list.len() as u64;
    let mut parts = vec![
        once(tar_header("version.json", list_size)),
        once(Ok(Bytes::from(list))),
        once(Ok(tar_padding(list_size))),
    ];
    for (hash, path, size) in entries {
        let uploaded = Arc::clone(&uploaded);
        parts.push(once(tar_header(&hash, size)));
        parts.push(
            futures::stream::once(tokio::fs::File::open(path))
                .map_ok(move |file| {
                    tokio_util::io::ReaderStream::with_capacity(
                        file.take(size),
                        64 * 1024,
                    )
                })
                .try_flatten()
                .inspect_ok(move |chunk| {
                    uploaded.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                })
                .boxed(),
        );
        parts.push(once(Ok(tar_padding(size))));
    }
    parts.push(once(Ok(Bytes::from_static(&TAR_END))));
    futures::stream::iter(parts).flatten()
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::*;

    #[tokio::test]
    async fn only_an_objects_answer_may_pass_a_version_list() {
        let big = vec![0; MAX_VERSION_LIST_BYTES as usize + 1];
        for (status, fails) in [(200, true), (206, false)] {
            let response = Response::builder()
                .status(status)
                .body(Body::full(big.clone()))
                .unwrap();
            let read = guarded(response).into_body().bytes().await;
            assert_eq!(read.is_err(), fails, "status {status}");
        }
    }

    #[tokio::test]
    async fn tar_body_round_trips_names_and_sizes() {
        let directory = tempfile::tempdir().unwrap();
        let objects = [("a".repeat(64), 0_usize), ("b".repeat(64), 513)];
        let mut entries = Vec::new();
        for (hash, size) in &objects {
            let path = directory.path().join(hash);
            tokio::fs::write(&path, vec![1; *size]).await.unwrap();
            entries.push((hash.clone(), path, *size as u64));
        }
        let list = br#"{"objects":[]}"#.to_vec();
        let uploaded = Arc::new(AtomicU64::new(0));
        let body = tar_body(list.clone(), entries, Arc::clone(&uploaded))
            .try_fold(Vec::new(), |mut body, chunk| async move {
                body.extend_from_slice(&chunk);
                Ok(body)
            })
            .await
            .unwrap();
        assert_eq!(uploaded.load(Ordering::Relaxed), 513);

        let mut archive = tar::Archive::new(&body[..]);
        let mut read = Vec::new();
        for entry in archive.entries().unwrap() {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().to_string_lossy().into_owned();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            read.push((name, bytes));
        }
        assert_eq!(read.len(), 3);
        assert_eq!(read[0], ("version.json".to_string(), list));
        assert_eq!(read[1], (objects[0].0.clone(), Vec::new()));
        assert_eq!(read[2], (objects[1].0.clone(), vec![1; 513]));
    }
}
