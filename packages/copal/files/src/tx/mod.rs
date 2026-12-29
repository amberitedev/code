//! Several changes to a folder that all happen or none do, also through a crash. See [`open`] for
//! how it is kept on disk.

mod disk;
mod open;
mod plan;
#[cfg(test)]
mod tests;

use std::{fmt, future::Future, io::Read, pin::Pin, str::FromStr, sync::Arc};

use tokio::sync::{Mutex, OwnedMutexGuard};

use self::{
    disk::{Disk, Lock, There},
    open::{Open, Phase, bad_argument},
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
    /// As [`Self::Restore`], but the change is refused when the file cannot be got again, or
    /// when that gives another file than the one there.
    Acquire(Id),
}

/// The id of a [`TxFileSystem`] made without [`Builder::acquire`]. It has no value, so such a file
/// system takes no [`Compensation::Acquire`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoAcquire {}

#[derive(Debug, thiserror::Error)]
pub enum TxError<Id = NoAcquire> {
    /// Nothing changed.
    #[error(transparent)]
    Platform(PlatformError),
    /// Someone changed `path` meanwhile. Their file stays. Where ours cannot go back to its place,
    /// it is beside it as `<path>.old`.
    #[error("{path} was changed by someone else meanwhile")]
    Conflict { path: String },
    /// The file `id` names could not be got again, so nothing changed.
    #[error("{id:?} could not be got again: {cause}")]
    AcquireFailed { id: Id, cause: Cause },
    /// A transaction could not be ended, such as when another program holds one of its files. The
    /// folder may be half old and half new, so do not use it. [`Builder::make`] and the next
    /// transaction try again first, and fail with this until it works.
    #[error("the changes to the folder are half done: {0}")]
    Unfinished(PlatformError),
}

impl TxError {
    fn widen<Id>(self) -> TxError<Id> {
        match self {
            Self::Platform(error) => TxError::Platform(error),
            Self::Conflict { path } => TxError::Conflict { path },
            Self::AcquireFailed { id, .. } => match id {},
            Self::Unfinished(error) => TxError::Unfinished(error),
        }
    }

    /// The same error, where it stopped a transaction from ending.
    fn unfinished(self) -> Self {
        match self {
            Self::Platform(error) => Self::Unfinished(error),
            other => other,
        }
    }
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
type Log = Arc<dyn Fn(TxId) -> Task<Result<bool, Cause>> + Send + Sync>;

struct Host<Id> {
    acquire: Box<dyn Fn(Id) -> Task<Result<Reader, Cause>> + Send + Sync>,
    log: Option<Log>,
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

/// What a [`TxFileSystem`] can name a file by that it gets again.
pub trait AcquireId: fmt::Debug + Clone + Send + Sync + 'static {}

impl<Id: fmt::Debug + Clone + Send + Sync + 'static> AcquireId for Id {}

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
        self.host.log = Some(Arc::new(move |id| {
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
        fs.settled().await.map_err(TxError::widen)?;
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
        let lock = self.settled().await.map_err(TxError::widen)?;
        let open = Open::new(Arc::clone(&self.disk), lock, TxId::new());
        let mut transaction = Transaction {
            open: Some(Arc::new(Mutex::new(open))),
            host: Arc::clone(&self.host),
        };
        on(transaction.open().await, |open| open.start())
            .await
            .1
            .map_err(TxError::widen)?;
        let result = body(&mut transaction).await;
        let open = transaction.open.take().expect("only its end takes it");
        let log = self.host.log.clone();
        let keep = result.is_ok();
        to_the_end(async move {
            end(open.lock_owned().await, log.as_ref(), keep).await
        })
        .await
        .map_err(TxError::widen)?;
        result
    }

    /// The folder's lock, with every transaction before it ended.
    async fn settled(&self) -> Result<Arc<Lock>, TxError> {
        let disk = Arc::clone(&self.disk);
        let log = self.host.log.clone();
        to_the_end(async move {
            let (left, lock) = blocking(move || {
                let lock = Arc::clone(&disk).lock().map(Arc::new).map_err(
                    |error| {
                        TxError::Platform(PlatformError::from_io(
                            "TxFileSystem",
                            "lock",
                            error,
                        ))
                    },
                )?;
                let left =
                    Open::left(&disk, &lock).map_err(TxError::unfinished)?;
                Ok::<_, TxError>((left, lock))
            })
            .await?;
            let mut conflict = None;
            for open in left {
                let open = Arc::new(Mutex::new(open)).lock_owned().await;
                match end(open, log.as_ref(), false).await {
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
async fn on<T: Send + 'static>(
    mut open: OwnedMutexGuard<Open>,
    work: impl FnOnce(&mut Open) -> T + Send + 'static,
) -> (OwnedMutexGuard<Open>, T) {
    blocking(move || {
        let done = work(&mut open);
        (open, done)
    })
    .await
}

fn asked_in_vain(cause: Cause) -> TxError {
    TxError::Unfinished(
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
async fn end(
    open: OwnedMutexGuard<Open>,
    log: Option<&Log>,
    keep: bool,
) -> Result<(), TxError> {
    if !keep {
        return go_back(open, log).await.map(drop);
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
        open.commit()
    })
    .await;
    let Err(error) = kept else {
        return Ok(());
    };
    // The host may have stored the id, and then they stay after all.
    if go_back(open, log).await? {
        Ok(())
    } else {
        Err(error)
    }
}

/// Undo a transaction, unless it turns out to be committed. Whether its changes stay.
async fn go_back(
    open: OwnedMutexGuard<Open>,
    log: Option<&Log>,
) -> Result<bool, TxError> {
    let stays = match (open.phase, log) {
        (Phase::Committed, _) => true,
        // Only a host that was given the id can have stored it, and it gets it once all is placed.
        (Phase::Placed, Some(log)) if open.plan.id_given => {
            log(open.id).await.map_err(asked_in_vain)?
        }
        (Phase::Placed, None) if open.plan.id_given => {
            return Err(bad_argument(
                "goBack",
                "only a log can say whether this transaction was committed",
            )
            .unfinished());
        }
        _ => false,
    };
    on(
        open,
        move |open| {
            if stays { open.commit() } else { open.go_back() }
        },
    )
    .await
    .1
    .map_err(TxError::unfinished)?;
    Ok(stays)
}

/// The changes of one transaction. They are planned as they are called, and each sees the ones
/// before it, but nothing in the folder moves until [`Self::apply`] or the end of the body.
///
/// Paths are relative to the folder, with `/` between their parts.
pub struct Transaction<Id: AcquireId = NoAcquire> {
    /// `None` once it has ended.
    open: Option<Arc<Mutex<Open>>>,
    host: Arc<Host<Id>>,
}

impl<Id: AcquireId> Transaction<Id> {
    async fn open(&self) -> OwnedMutexGuard<Open> {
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
        let (open, original) =
            self.original("writeFile", path, compensation).await?;
        let path = path.to_owned();
        on(open, move |open| {
            open.write_file(&path, &mut data, original)
        })
        .await
        .1
        .map_err(TxError::widen)
    }

    /// Remove a file, a link, or a folder with everything in it once the changes are applied. Nothing
    /// there is an error.
    pub async fn remove(
        &mut self,
        path: &str,
        compensation: Compensation<Id>,
    ) -> Result<(), TxError<Id>> {
        let (open, original) =
            self.original("remove", path, compensation).await?;
        let path = path.to_owned();
        on(open, move |open| open.remove(&path, original))
            .await
            .1
            .map_err(TxError::widen)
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
            .map_err(TxError::widen)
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
            .map_err(TxError::widen)
    }

    /// Put every change in place now, and return the id to store in the same database transaction
    /// as the rows that go with them. Store it last: from then on, after a crash,
    /// [`Builder::verify_commit`] keeps the changes. No change can be added after this.
    ///
    /// Do not drop the body while the database commits: going back then asks the log before it knows.
    ///
    /// An error without [`Builder::verify_commit`]. The end of the body does this by itself.
    pub async fn apply(&mut self) -> Result<TxId, TxError<Id>> {
        if self.host.log.is_none() {
            return Err(bad_argument(
                "apply",
                "no log can say after a crash that the id was stored",
            )
            .widen());
        }
        on(self.open().await, |open| {
            if open.phase != Phase::Planning {
                return Err(bad_argument(
                    "apply",
                    "the changes are applied already",
                ));
            }
            open.plan.id_given = true;
            open.apply()?;
            Ok(open.id)
        })
        .await
        .1
        .map_err(TxError::widen)
    }

    /// The file at `path` when it has to be got again, and make sure now that it can be.
    async fn original(
        &self,
        method: &'static str,
        path: &str,
        compensation: Compensation<Id>,
    ) -> Result<(OwnedMutexGuard<Open>, Option<There>), TxError<Id>> {
        let open = self.open().await;
        let Compensation::Acquire(id) = compensation else {
            return Ok((open, None));
        };
        let named = path.to_owned();
        let (open, original) =
            on(open, move |open| open.original(method, &named)).await;
        let Some((there, sha256)) = original.map_err(TxError::widen)? else {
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
            return Err(failed(Arc::new(std::io::Error::other(format!(
                "it is not the file that is at {path}"
            )))));
        }
        Ok((open, Some(there)))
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
        let log = self.host.log.clone();
        runtime.spawn(async move {
            // A change that still runs has the lock, and ends first.
            let open = open.lock_owned().await;
            if let Err(error) = end(open, log.as_ref(), false).await {
                tracing::warn!("a dropped transaction: {error}");
            }
        });
    }
}
