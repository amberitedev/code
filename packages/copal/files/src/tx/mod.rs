//! Several changes to a folder that all happen or none do, also through a crash. See [`open`] for
//! how it is kept on disk.

mod disk;
mod open;
mod plan;
#[cfg(test)]
mod tests;

use std::{fmt, future::Future, io::Read, pin::Pin, str::FromStr, sync::Arc};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::sync::{Mutex, OwnedMutexGuard};

use self::{
    disk::{Disk, Lock},
    open::{Open, Phase, bad_argument},
    plan::Again,
};
use crate::{Cause, Folder, PlatformError, SystemErrorTag};

/// Where the transactions of a folder keep their files. Gone while none runs.
const HOME: &str = ".copal-tx";

/// One transaction, for the host to store with its rows. See [`Transaction::apply`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TxId(uuid::Uuid);

impl TxId {
    fn new() -> Self {
        Self(uuid::Uuid::new_v4())
    }
}

impl fmt::Display for TxId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.simple().fmt(f)
    }
}

impl FromStr for TxId {
    type Err = uuid::Error;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        uuid::Uuid::parse_str(text).map(Self)
    }
}

/// How a file that a change takes away comes back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Compensation<Id> {
    /// It is moved aside, then moved back.
    Restore,
    /// It is not kept but got again. The change is refused when that gives nothing, or another file
    /// than the one there.
    Acquire(Id),
}

/// The id of a [`TxFileSystem`] made without [`Builder::acquire`]. It has no value, so such a file
/// system takes no [`Compensation::Acquire`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum NoAcquire {}

#[derive(Debug, thiserror::Error)]
pub enum TxError<Id> {
    #[error(transparent)]
    Platform(PlatformError),
    /// Someone changed `path` meanwhile. Their file stays. Where ours cannot go back to its place,
    /// it is beside it as `<path>.old`.
    #[error("{path} was changed by someone else meanwhile")]
    Conflict { path: String },
    /// The file `id` names could not be got again. When going back, the folder keeps the changes
    /// and the next transaction tries again.
    #[error("{id:?} could not be got again: {cause}")]
    AcquireFailed { id: Id, cause: Cause },
}

/// Where the host stores the ids of the transactions it committed.
pub trait TransactionLog: Send + Sync + 'static {
    /// Whether `id` was stored. An error leaves the transaction as it is for a later try.
    fn is_committed(
        &self,
        id: TxId,
    ) -> impl Future<Output = Result<bool, Cause>> + Send;
}

impl<F, R> TransactionLog for F
where
    F: Fn(TxId) -> R + Send + Sync + 'static,
    R: Future<Output = Result<bool, Cause>> + Send,
{
    fn is_committed(
        &self,
        id: TxId,
    ) -> impl Future<Output = Result<bool, Cause>> + Send {
        self(id)
    }
}

type Reader = Box<dyn Read + Send>;
type Task<T> = Pin<Box<dyn Future<Output = T> + Send>>;

struct Host<Id> {
    acquire: Box<dyn Fn(Id) -> Task<Result<Reader, Cause>> + Send + Sync>,
    log: Option<Box<dyn Fn(TxId) -> Task<Result<bool, Cause>> + Send + Sync>>,
}

pub struct Builder<Id> {
    disk: Disk,
    host: Host<Id>,
}

/// Changes one folder in transactions, one at a time, across processes too.
pub struct TxFileSystem<Id = NoAcquire> {
    disk: Arc<Disk>,
    host: Arc<Host<Id>>,
}

impl<Id> Clone for TxFileSystem<Id> {
    fn clone(&self) -> Self {
        Self {
            disk: Arc::clone(&self.disk),
            host: Arc::clone(&self.host),
        }
    }
}

impl TxFileSystem {
    pub fn builder(folder: Folder) -> Builder<NoAcquire> {
        Builder {
            disk: Disk {
                folder,
                #[cfg(test)]
                power: tests::Power::default(),
            },
            host: Host {
                acquire: Box::new(|id| match id {}),
                log: None,
            },
        }
    }
}

/// What a [`TxFileSystem`] can name a file by that it gets again. The journal stores it.
pub trait AcquireId:
    fmt::Debug + Clone + Serialize + DeserializeOwned + Send + Sync + 'static
{
}

impl<Id> AcquireId for Id where
    Id: fmt::Debug
        + Clone
        + Serialize
        + DeserializeOwned
        + Send
        + Sync
        + 'static
{
}

impl<Id: AcquireId> Builder<Id> {
    /// How the file an id names is got again.
    pub fn acquire<New, R, F>(
        self,
        acquire: impl Fn(New) -> F + Send + Sync + 'static,
    ) -> Builder<New>
    where
        New: AcquireId,
        R: Read + Send + 'static,
        F: Future<Output = Result<R, Cause>> + Send + 'static,
    {
        Builder {
            disk: self.disk,
            host: Host {
                acquire: Box::new(move |id| {
                    let acquired = acquire(id);
                    Box::pin(async move {
                        acquired.await.map(|reader| Box::new(reader) as Reader)
                    })
                }),
                log: self.host.log,
            },
        }
    }

    /// Ask `log` whether a transaction that was cut short was committed. Without one it goes back.
    pub fn verify_commit(mut self, log: impl TransactionLog) -> Self {
        let log = Arc::new(log);
        self.host.log = Some(Box::new(move |id| {
            let log = Arc::clone(&log);
            Box::pin(async move { log.is_committed(id).await })
        }));
        self
    }

    /// Also ends what a crash left half done. After a [`TxError::Conflict`] the folder is settled,
    /// and making it again succeeds.
    pub async fn make(self) -> Result<TxFileSystem<Id>, TxError<Id>> {
        let fs = TxFileSystem {
            disk: Arc::new(self.disk),
            host: Arc::new(self.host),
        };
        fs.settled().await?;
        Ok(fs)
    }
}

/// Run `work` on the blocking pool.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> T {
    match tokio::task::spawn_blocking(work).await {
        Ok(done) => done,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

/// Run `work` to its end, also when the caller stops waiting.
async fn to_the_end<T: Send + 'static>(
    work: impl Future<Output = T> + Send + 'static,
) -> T {
    match tokio::spawn(work).await {
        Ok(done) => done,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

impl<Id: AcquireId> TxFileSystem<Id> {
    /// Run `body`, whose changes stay when it returns `Ok`. On `Err`, or when this is dropped, the
    /// folder goes back to how it was, unless the log says that the transaction was committed.
    ///
    /// Do not start another one on this folder inside `body`: it waits for this one.
    pub async fn with_transaction<A, E>(
        &self,
        body: impl AsyncFnOnce(&mut Transaction<Id>) -> Result<A, E>,
    ) -> Result<A, E>
    where
        E: From<TxError<Id>>,
    {
        let lock = self.settled().await?;
        let open = Open::new(Arc::clone(&self.disk), lock, TxId::new());
        let mut transaction = Transaction {
            open: Some(Arc::new(Mutex::new(open))),
            host: Arc::clone(&self.host),
        };
        on(transaction.open().await, |open| open.start()).await.1?;
        let result = body(&mut transaction).await;
        let open = transaction.open.take().expect("only its end takes it");
        let host = Arc::clone(&self.host);
        let keep = result.is_ok();
        to_the_end(
            async move { end(open.lock_owned().await, &host, keep).await },
        )
        .await?;
        result
    }

    /// The folder's lock, with every transaction before it ended.
    async fn settled(&self) -> Result<Arc<Lock>, TxError<Id>> {
        let disk = Arc::clone(&self.disk);
        let host = Arc::clone(&self.host);
        to_the_end(async move {
            let (left, lock) = blocking(move || {
                let lock = Arc::clone(&disk)
                    .lock()
                    .map(Arc::new)
                    .map_err(|error| platform("lock", error))?;
                Ok::<_, TxError<Id>>((Open::left(&disk, &lock)?, lock))
            })
            .await?;
            let mut conflict = None;
            for open in left {
                let open = Arc::new(Mutex::new(open)).lock_owned().await;
                match end(open, &host, false).await {
                    // The rest can still end.
                    Err(error @ TxError::Conflict { .. }) => {
                        conflict.get_or_insert(error);
                    }
                    result => result?,
                }
            }
            conflict.map_or(Ok(lock), Err)
        })
        .await
    }
}

/// Do blocking `work` on the open transaction.
async fn on<Id: AcquireId, T: Send + 'static>(
    mut open: OwnedMutexGuard<Open<Id>>,
    work: impl FnOnce(&mut Open<Id>) -> T + Send + 'static,
) -> (OwnedMutexGuard<Open<Id>>, T) {
    blocking(move || {
        let done = work(&mut open);
        (open, done)
    })
    .await
}

fn asked_in_vain<Id>(cause: Cause) -> TxError<Id> {
    TxError::Platform(
        PlatformError::system_error(
            SystemErrorTag::Unknown,
            "TxFileSystem",
            "isCommitted",
            cause.to_string(),
        )
        .with_cause(cause),
    )
}

/// End a transaction: with its changes when `keep`, and otherwise, or when that fails, without.
async fn end<Id: AcquireId>(
    open: OwnedMutexGuard<Open<Id>>,
    host: &Host<Id>,
    keep: bool,
) -> Result<(), TxError<Id>> {
    if !keep {
        return go_back(open, host).await;
    }
    let (open, kept) = on(open, |open| {
        match open.phase {
            Phase::Planning => open.apply()?,
            Phase::Placed => {}
            Phase::Ended
            | Phase::Taking
            | Phase::Placing
            | Phase::Committed => {
                return Err(bad_argument(
                    "withTransaction",
                    "the changes were not applied, so they cannot stay",
                ));
            }
        }
        open.commit()?;
        open.discard();
        Ok(())
    })
    .await;
    if let Err(error) = kept {
        go_back(open, host).await?;
        return Err(error);
    }
    Ok(())
}

/// Undo a transaction, unless it turns out to be committed.
async fn go_back<Id: AcquireId>(
    open: OwnedMutexGuard<Open<Id>>,
    host: &Host<Id>,
) -> Result<(), TxError<Id>> {
    let stays = match (&host.log, open.phase) {
        (_, Phase::Ended) => return Ok(()),
        (_, Phase::Planning | Phase::Committed) => true,
        // Only a host that has the id can have stored it, and it gets it once all is placed.
        (Some(log), Phase::Placed) => {
            log(open.id).await.map_err(asked_in_vain)?
        }
        _ => false,
    };
    if stays {
        return on(open, |open| {
            if open.phase == Phase::Placed {
                open.commit()?;
            }
            open.discard();
            Ok(())
        })
        .await
        .1;
    }
    let (mut open, dropped) = on(open, |open| open.dropped()).await;
    for (slot, path, again) in
        dropped.map_err(|error| platform("goBack", error))?
    {
        let failed = |cause| TxError::AcquireFailed {
            id: again.id.clone(),
            cause,
        };
        let mut reader =
            (host.acquire)(again.id.clone()).await.map_err(failed)?;
        let expected = again.clone();
        let refilled;
        (open, refilled) =
            on(open, move |open| open.refill(&slot, &mut reader, &expected))
                .await;
        if !refilled.map_err(|error| platform("goBack", error))? {
            return Err(failed(another_file(&path)));
        }
    }
    on(open, |open| open.go_back()).await.1
}

fn platform<Id>(method: &'static str, error: std::io::Error) -> TxError<Id> {
    TxError::Platform(PlatformError::from_io("TxFileSystem", method, error))
}

fn another_file(path: &str) -> Cause {
    Arc::new(std::io::Error::other(format!(
        "it is not the file that is at {path}"
    )))
}

/// The changes of one transaction. They are planned as they are called, and each sees the ones
/// before it, but nothing in the folder moves until [`Self::apply`] or the end of the body.
///
/// Paths are relative to the folder, with `/` between their parts.
pub struct Transaction<Id: AcquireId = NoAcquire> {
    /// `None` once it has ended.
    open: Option<Arc<Mutex<Open<Id>>>>,
    host: Arc<Host<Id>>,
}

impl<Id: AcquireId> Transaction<Id> {
    async fn open(&self) -> OwnedMutexGuard<Open<Id>> {
        let open = self.open.as_ref().expect("the body runs before its end");
        Arc::clone(open).lock_owned().await
    }

    /// Write a file whole, and make the folders above it that are missing. `compensation` is for
    /// the file it replaces, if there is one.
    pub async fn write_file(
        &mut self,
        path: &str,
        mut data: impl Read + Send + 'static,
        compensation: Compensation<Id>,
    ) -> Result<(), TxError<Id>> {
        let (open, again) = self.again("writeFile", path, compensation).await?;
        let path = path.to_owned();
        on(open, move |open| open.write_file(&path, &mut data, again))
            .await
            .1
    }

    /// Remove a file, a link, or a folder with everything in it. Nothing there is an error.
    pub async fn remove(
        &mut self,
        path: &str,
        compensation: Compensation<Id>,
    ) -> Result<(), TxError<Id>> {
        let (open, again) = self.again("remove", path, compensation).await?;
        let path = path.to_owned();
        on(open, move |open| open.remove(&path, again)).await.1
    }

    /// Move a file or folder, and make the folders above `to` that are missing. Something at `to`
    /// is an error: remove it first, which says how it comes back.
    pub async fn rename(
        &mut self,
        from: &str,
        to: &str,
    ) -> Result<(), TxError<Id>> {
        let (from, to) = (from.to_owned(), to.to_owned());
        on(self.open().await, move |open| open.rename(&from, &to))
            .await
            .1
    }

    /// Make a folder and those above it that are missing. One that is there already is fine.
    pub async fn make_directory(
        &mut self,
        path: &str,
    ) -> Result<(), TxError<Id>> {
        let path = path.to_owned();
        on(self.open().await, move |open| open.make_directory(&path))
            .await
            .1
    }

    /// Put every change in place now, and return the id to store in the same database transaction
    /// as the rows that go with them. Store it last: from then on, after a crash,
    /// [`Builder::verify_commit`] keeps the changes. No change can be added after this.
    ///
    /// Only for a host with a log. The end of the body does this by itself.
    pub async fn apply(&mut self) -> Result<TxId, TxError<Id>> {
        on(self.open().await, |open| {
            if open.phase != Phase::Planning {
                return Err(bad_argument(
                    "apply",
                    "the changes are applied already",
                ));
            }
            open.apply()?;
            Ok(open.id)
        })
        .await
        .1
    }

    /// Make sure now that the file at `path` can be got again, and is then the same one.
    async fn again(
        &self,
        method: &'static str,
        path: &str,
        compensation: Compensation<Id>,
    ) -> Result<(OwnedMutexGuard<Open<Id>>, Option<Again<Id>>), TxError<Id>>
    {
        let open = self.open().await;
        let Compensation::Acquire(id) = compensation else {
            return Ok((open, None));
        };
        let named = path.to_owned();
        let (open, original) =
            on(open, move |open| open.original(method, &named)).await;
        let Some(sha256) = original? else {
            return Ok((open, None));
        };
        let failed = |cause| TxError::AcquireFailed {
            id: id.clone(),
            cause,
        };
        let mut reader =
            (self.host.acquire)(id.clone()).await.map_err(failed)?;
        let acquired = blocking(move || {
            disk::copy_hashed(&mut reader, &mut std::io::sink())
        })
        .await
        .map_err(|error| failed(Arc::new(error)))?;
        if acquired != sha256 {
            return Err(failed(another_file(path)));
        }
        Ok((open, Some(Again { id, sha256 })))
    }
}

impl<Id: AcquireId> Drop for Transaction<Id> {
    fn drop(&mut self) {
        let Some(open) = self.open.take() else {
            return;
        };
        // Without a runtime this process is ending: the next one finds the journal.
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let host = Arc::clone(&self.host);
        runtime.spawn(async move {
            // A change that still runs has the lock, and ends first.
            if let Err(error) = end(open.lock_owned().await, &host, false).await
            {
                tracing::warn!("a dropped transaction: {error}");
            }
        });
    }
}
