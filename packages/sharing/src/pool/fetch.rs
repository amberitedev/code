use std::future::Future;
use std::time::Duration;

use futures::TryStreamExt;
use rsfx::schedule::{Options, Schedule};
use shared::Hash;
use sharing_storage::client::{StoreClient, StoreError};
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;

use super::PoolFile;
use crate::backend::Backend;
use crate::crypto::{DecryptError, Decryptor};
use crate::{FaultKind, StoreHost, backend_rpcs};

const PIPE_SIZE: usize = 256 * 1024;
/// Further tries at one holder after a dropped connection, each from where the last stopped.
const RESUME_ATTEMPTS: u32 = 2;
/// Waits at one holder that answered it is busy (every fetch slot taken), with the wait doubling
/// up to [`BUSY_MAX_WAIT`]: about two minutes in all, and as long again after a dropped connection.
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
            let decryptor = Decryptor::new(&file.key, file.object, file.plain);
            // One attempt at a time holds it, and the next goes on where that one stopped.
            let progress = Mutex::new((decryptor, writer));
            with_retries(|| async {
                let (decryptor, writer) = &mut *progress.lock().await;
                fetch_once(
                    store, core, file, object, decryptor, writer, downloaded,
                )
                .await
            })
            .await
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

/// Runs `attempt` again while the holder is busy, and after a dropped connection.
async fn with_retries<F>(attempt: impl Fn() -> F) -> Result<(), AttemptError>
where
    F: Future<Output = Result<(), AttemptError>>,
{
    let attempt = &attempt;
    let waited = || {
        let waits = Schedule::exponential(Duration::from_secs(1))
            .min(Schedule::spaced(BUSY_MAX_WAIT))
            .max(Schedule::recurs(BUSY_WAITS));
        let busy = Options::new().schedule(waits).r#while(|error| {
            matches!(error, AttemptError::Store(StoreError::Busy(_)))
        });
        rsfx::retry(attempt, busy)
    };
    let dropped = Options::new().times(RESUME_ATTEMPTS).r#while(is_transient);
    rsfx::retry(waited, dropped).await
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

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;

    /// How many attempts are made at a holder that fails with `errors` in turn and then serves
    /// the file, and how it ended.
    async fn attempts(
        errors: impl IntoIterator<Item = StoreError>,
    ) -> (usize, Result<(), AttemptError>) {
        let errors =
            std::sync::Mutex::new(errors.into_iter().collect::<VecDeque<_>>());
        let made = std::sync::atomic::AtomicUsize::new(0);
        let result = with_retries(|| async {
            made.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            match errors.lock().unwrap().pop_front() {
                Some(error) => Err(error.into()),
                None => Ok(()),
            }
        })
        .await;
        (made.into_inner(), result)
    }

    fn dropped() -> StoreError {
        StoreError::Unreachable(String::new())
    }

    fn busy() -> StoreError {
        StoreError::Busy(String::new())
    }

    #[tokio::test(start_paused = true)]
    async fn a_busy_holder_is_waited_for_and_a_dropped_connection_resumed() {
        let (made, result) =
            attempts([dropped(), busy(), busy(), dropped(), busy()]).await;
        assert!(result.is_ok(), "{result:?}");
        assert_eq!(made, 6);
    }

    #[tokio::test(start_paused = true)]
    async fn a_holder_is_given_up_on() {
        let (made, result) =
            attempts(std::iter::repeat_with(busy).take(20)).await;
        assert!(result.is_err());
        assert_eq!(made, 1 + BUSY_WAITS as usize);

        let (made, result) =
            attempts(std::iter::repeat_with(dropped).take(20)).await;
        assert!(result.is_err());
        assert_eq!(made, 1 + RESUME_ATTEMPTS as usize);

        let (made, result) = attempts([StoreError::EgressSpent]).await;
        assert!(result.is_err());
        assert_eq!(made, 1);
    }
}
