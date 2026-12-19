use std::future::Future;
use std::time::Duration;

use futures::TryStreamExt;
use shared::Hash;
use sharing_storage::client::{StoreClient, StoreError};
use tokio::io::AsyncReadExt;

use super::PoolFile;
use crate::sharing::backend::Backend;
use crate::sharing::crypto::{DecryptError, Decryptor};
use crate::{FaultKind, StoreHost, backend_rpcs};

const PIPE_SIZE: usize = 256 * 1024;
/// Further tries at one holder after a dropped connection, each from where the last stopped.
const RESUME_ATTEMPTS: usize = 2;
/// Waits at one holder that answered it is busy (every fetch slot taken), with the wait doubling
/// up to [`BUSY_MAX_WAIT`]: about three minutes in all.
const BUSY_WAITS: u32 = 8;
const BUSY_MAX_WAIT: Duration = Duration::from_secs(30);

/// One file of a version, as a member fetches it: where the version is, and the names and key
/// that check and decrypt the object.
pub struct PoolObject<'a> {
    /// The version's hash.
    pub root: Hash,
    pub holders: &'a [StoreHost],
    /// The fetch ticket for `root`.
    pub ticket: &'a str,
    /// The SHA-256 of the encrypted object.
    pub object: [u8; 32],
    pub object_size: u64,
    /// The SHA-256 of the plain bytes.
    pub plain: [u8; 32],
    pub key: [u8; 32],
}

/// A holder that served bad bytes during a fetch, for the caller to report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fault {
    pub core: String,
    pub kind: FaultKind,
}

#[derive(Debug, thiserror::Error)]
pub enum FetchError<E> {
    /// The file decrypts to another file than the manifest names. Every holder has the same
    /// bytes, so only a new push fixes it.
    #[error("the shared file does not match its manifest")]
    Broken,
    /// No holder served the file.
    #[error("no Core holding the shared file could serve it")]
    Unavailable,
    /// The sink failed on its own.
    #[error(transparent)]
    Sink(E),
}

#[derive(Debug, thiserror::Error)]
enum AttemptError {
    #[error(transparent)]
    Decrypt(#[from] DecryptError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Fetches one file from the first holder that serves it correctly (see [`fetch_file`]), and
/// reports each holder that served bad bytes to the backend through `backend`, as the reader
/// that read the version. `sink` gets the plain bytes and is called afresh for each holder; it
/// must fail unless it reads the file's full size.
pub async fn fetch<T, E, Fut>(
    store: &StoreClient,
    backend: &Backend,
    file: &PoolFile,
    downloaded: &(dyn Fn(u64) + Sync),
    sink: impl FnMut(tokio::io::DuplexStream) -> Fut,
) -> Result<T, FetchError<E>>
where
    Fut: Future<Output = Result<T, E>>,
{
    let access = &file.access;
    let object = PoolObject {
        root: Hash(access.root),
        holders: &access.holders,
        ticket: &access.ticket,
        object: file.object,
        object_size: file.object_size,
        plain: file.sha256,
        key: file.key,
    };
    let mut faults = Vec::new();
    let result =
        fetch_file(store, &object, downloaded, &mut faults, sink).await;
    // Best effort: the read goes on either way.
    for fault in faults {
        let report = backend_rpcs::ReportVersion {
            id: access.share_id.clone(),
            version: access.version,
            core_id: fault.core.clone(),
            kind: fault.kind.clone(),
        };
        if let Err(error) = backend.call(report).await {
            tracing::warn!(
                share_id = access.share_id,
                version = access.version,
                core = fault.core,
                kind = ?fault.kind,
                %error,
                "Could not report a shared file failure"
            );
        }
    }
    result
}

/// Fetches one file from the first holder that serves it correctly, checked against the object's
/// hash and then the plain bytes'. `sink` gets the plain bytes and is called afresh for each
/// holder; only the result of a sink whose holder served the whole file correctly is returned,
/// and the last chunk reaches it only once the file checks out. A dropped connection resumes from
/// the last whole chunk, and a busy holder is waited for. Holders that served bad bytes are
/// added to `faults`.
pub async fn fetch_file<T, E, Fut>(
    store: &StoreClient,
    file: &PoolObject<'_>,
    downloaded: &(dyn Fn(u64) + Sync),
    faults: &mut Vec<Fault>,
    mut sink: impl FnMut(tokio::io::DuplexStream) -> Fut,
) -> Result<T, FetchError<E>>
where
    Fut: Future<Output = Result<T, E>>,
{
    let object = Hash(file.object);
    for core in file.holders {
        let (writer, reader) = tokio::io::duplex(PIPE_SIZE);
        let decrypt = async {
            let mut writer = writer;
            let mut decryptor =
                Decryptor::new(&file.key, file.object, file.plain);
            let mut attempt = 0;
            let mut waits = 0;
            loop {
                match fetch_once(
                    store,
                    core,
                    file,
                    object,
                    &mut decryptor,
                    &mut writer,
                    downloaded,
                )
                .await
                {
                    Err(AttemptError::Store(StoreError::Busy(_)))
                        if waits < BUSY_WAITS =>
                    {
                        tokio::time::sleep(
                            Duration::from_secs(1 << waits).min(BUSY_MAX_WAIT),
                        )
                        .await;
                        waits += 1;
                    }
                    Err(error)
                        if attempt < RESUME_ATTEMPTS
                            && is_transient(&error) =>
                    {
                        attempt += 1;
                    }
                    result => break result,
                }
            }
        };
        let (decrypted, sunk) = tokio::join!(decrypt, sink(reader));
        match decrypted {
            Ok(()) => return sunk.map_err(FetchError::Sink),
            // The sink stopped reading on its own; its error is the real one.
            Err(AttemptError::Decrypt(DecryptError::Io(error)))
                if error.kind() == std::io::ErrorKind::BrokenPipe =>
            {
                return sunk.map_err(FetchError::Sink);
            }
            Err(AttemptError::Decrypt(DecryptError::WrongContent)) => {
                // Every holder has the same bytes, so trying another cannot help.
                faults.push(Fault {
                    core: core.id.clone(),
                    kind: FaultKind::Content,
                });
                return Err(FetchError::Broken);
            }
            Err(error) => {
                tracing::warn!(
                    core = %core.id,
                    %object,
                    error = %error,
                    "Could not fetch a shared file from this Core"
                );
                if matches!(
                    error,
                    AttemptError::Decrypt(DecryptError::WrongObject)
                ) {
                    faults.push(Fault {
                        core: core.id.clone(),
                        kind: FaultKind::Object,
                    });
                }
            }
        }
    }
    Err(FetchError::Unavailable)
}

async fn fetch_once(
    store: &StoreClient,
    core: &StoreHost,
    file: &PoolObject<'_>,
    object: Hash,
    decryptor: &mut Decryptor,
    writer: &mut tokio::io::DuplexStream,
    downloaded: &(dyn Fn(u64) + Sync),
) -> Result<(), AttemptError> {
    let from = decryptor.offset();
    let body = store
        .object(core, file.ticket, file.root, object, from)
        .await?;
    // Only what the object holds is read: a holder that sends more fails the object's hash.
    let body = tokio_util::io::StreamReader::new(
        body.inspect_ok(|chunk| downloaded(chunk.len() as u64)),
    )
    .take(file.object_size.saturating_sub(from));
    Ok(decryptor.run(body, writer).await?)
}

fn is_transient(error: &AttemptError) -> bool {
    match error {
        AttemptError::Decrypt(DecryptError::Io(error)) => {
            error.kind() != std::io::ErrorKind::BrokenPipe
        }
        AttemptError::Store(StoreError::Unreachable(_)) => true,
        _ => false,
    }
}
