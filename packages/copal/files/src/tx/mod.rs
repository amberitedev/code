//! Several changes to a folder that all happen or none do, also through a crash. See [`open`] for
//! how it is kept on disk.

mod disk;
mod open;
mod plan;
#[cfg(test)]
mod tests;

use std::{fmt, future::Future, io::Read, pin::Pin, str::FromStr, sync::Arc};

use rsfx::{PlatformError, SystemErrorTag, platform_error::Cause};
use tokio::sync::{Mutex, OwnedMutexGuard};

pub use self::disk::patient;
use self::{
    disk::{Disk, Lock},
    open::{Open, Phase, bad_argument},
};
use crate::Folder;

/// Where the transactions of a folder keep their files. Gone while none runs, so one that is there
/// when nothing runs is what a crash left.
pub const TX_FOLDER: &str = ".copal-tx";
const HOME: &str = TX_FOLDER;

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

#[derive(Debug, thiserror::Error)]
pub enum TxError {
    /// Nothing changed.
    #[error(transparent)]
    Platform(PlatformError),
    /// Someone changed `path` meanwhile. Their file stays.
    #[error("{path} was changed by someone else meanwhile")]
    Conflict {
        path: String,
        /// Whether nothing else changed, but for a new folder someone put a file in. Otherwise the
        /// change came too late to undo everything: ours may still be there, and an old file whose
        /// place is taken is beside it as `<path>.old`, with a number when that is taken, or at the
        /// top of the folder.
        undone: bool,
    },
    /// A transaction could not be ended, such as when another program holds one of its files. The
    /// folder may be half old and half new, so do not use it. [`Builder::make`] and the next
    /// transaction try again first, and fail with this until it works.
    #[error("the changes to the folder are half done: {0}")]
    Unfinished(#[source] PlatformError),
}

impl TxError {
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

type Task<T> = Pin<Box<dyn Future<Output = T> + Send>>;
type Log = Arc<dyn Fn(TxId) -> Task<Result<bool, Cause>> + Send + Sync>;

pub struct Builder {
    disk: Disk,
    log: Option<Log>,
}

/// Changes one folder in transactions, one at a time, across processes too. A program that can write
/// in the folder can also keep them from running, but not make them change anything outside it.
#[derive(Clone)]
pub struct TxFileSystem {
    disk: Arc<Disk>,
    log: Option<Log>,
}

impl TxFileSystem {
    pub fn builder(folder: Folder) -> Builder {
        Builder {
            disk: Disk {
                folder,
                on_conflict: None,
                #[cfg(test)]
                power: tests::Power::default(),
            },
            log: None,
        }
    }

    /// Whether a crash may have left the folder half changed. Otherwise what is in [`TX_FOLDER`]
    /// only waits to be deleted. Changes nothing.
    pub fn is_half_done(folder: &Folder) -> std::io::Result<bool> {
        Open::is_half_done(folder)
    }
}

impl Builder {
    /// Ask `log` whether a transaction that was cut short was committed. Without one it goes back.
    pub fn verify_commit(mut self, log: impl TransactionLog) -> Self {
        let log = Arc::new(log);
        self.log = Some(Arc::new(move |id| {
            let log = Arc::clone(&log);
            Box::pin(async move { log.is_committed(id).await })
        }));
        self
    }

    /// Call `noted` when a transaction could not be undone in full, with the path in the way. Until it
    /// returned `Ok` the transaction is not over, also after a crash, so a host that stores the news
    /// there never misses it. It can be called more than once.
    pub fn on_conflict(
        mut self,
        noted: impl Fn(&str) -> std::io::Result<()> + Send + Sync + 'static,
    ) -> Self {
        self.disk.on_conflict = Some(Box::new(noted));
        self
    }

    /// Also ends what a crash left half done. After a [`TxError::Conflict`] the folder is settled,
    /// and making it again succeeds.
    pub async fn make(self) -> Result<TxFileSystem, TxError> {
        let fs = TxFileSystem {
            disk: Arc::new(self.disk),
            log: self.log,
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

impl TxFileSystem {
    /// Run `body`, whose changes stay when it returns `Ok`. On `Err`, or when this is dropped, the
    /// folder goes back to how it was, unless the log says that the transaction was committed.
    ///
    /// Do not start another one on this folder inside `body`: it waits for this one. A
    /// [`TxError::Conflict`] can also come from one that a crash left, before `body` runs.
    pub async fn with_transaction<A, E>(
        &self,
        body: impl AsyncFnOnce(&mut Transaction) -> Result<A, E>,
    ) -> Result<A, E>
    where
        E: From<TxError>,
    {
        let lock = self.settled().await?;
        let open = Open::new(Arc::clone(&self.disk), lock, TxId::new());
        let mut transaction = Transaction {
            open: Some(Arc::new(Mutex::new(open))),
            log: self.log.clone(),
        };
        on(transaction.open().await, |open| open.start()).await.1?;
        let result = body(&mut transaction).await;
        let open = transaction.open.take().expect("only its end takes it");
        let log = self.log.clone();
        let keep = result.is_ok();
        to_the_end(async move {
            end(open.lock_owned().await, log.as_ref(), keep).await
        })
        .await?;
        result
    }

    /// The folder's lock, with every transaction before it ended.
    async fn settled(&self) -> Result<Arc<Lock>, TxError> {
        let disk = Arc::clone(&self.disk);
        let log = self.log.clone();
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
            Phase::Planning => open.apply(false)?,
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
/// Once they are committed, a file that [`Self::remove`] or [`Self::write_file`] took away is gone
/// for good. Only the caller knows whether it was the last copy, so decide that first.
///
/// A change whose future was dropped may still be planned, so return `Err` when you stop waiting for
/// one.
///
/// Paths are relative to the folder, with `/` between their parts.
pub struct Transaction {
    /// `None` once it has ended.
    open: Option<Arc<Mutex<Open>>>,
    log: Option<Log>,
}

impl Transaction {
    async fn open(&self) -> OwnedMutexGuard<Open> {
        let open = self.open.as_ref().expect("the body runs before its end");
        Arc::clone(open).lock_owned().await
    }

    /// Make a folder with everything in it, which `fill` writes with [`Folder::write`] and
    /// [`Folder::create_dir_all`]: others do not wait until it is on disk. It appears in one move,
    /// so use this for many files. Something at `path` is an error: remove it first. After this, the
    /// transaction can only move or remove the folder as a whole.
    pub async fn write_directory<E: From<TxError> + Send + 'static>(
        &mut self,
        path: &str,
        fill: impl FnOnce(&Folder) -> Result<(), E> + Send + 'static,
    ) -> Result<(), E> {
        let path = path.to_owned();
        on(self.open().await, move |open| {
            open.write_directory(&path, fill)
        })
        .await
        .1
    }

    /// Write a file whole, in place of the one that is there, and make the folders above it that are
    /// missing.
    pub async fn write_file(
        &mut self,
        path: &str,
        mut data: impl Read + Send + 'static,
    ) -> Result<(), TxError> {
        let path = path.to_owned();
        on(self.open().await, move |open| {
            open.write_file(&path, &mut data)
        })
        .await
        .1
    }

    /// Put a new file or folder in place of the one that is there, with the same in it: for one whose
    /// permissions or owner this account cannot change. A file is copied with its time and whether it
    /// is read-only, and the copy is read back; what is in a folder moves into the new one as it is. A
    /// link is an error. Renew a folder before what is in it.
    pub async fn renew(&mut self, path: &str) -> Result<(), TxError> {
        let path = path.to_owned();
        on(self.open().await, move |open| open.renew(&path)).await.1
    }

    /// Remove a file, a link, or a folder with everything in it. Nothing there is an error.
    pub async fn remove(&mut self, path: &str) -> Result<(), TxError> {
        let path = path.to_owned();
        on(self.open().await, move |open| open.remove(&path))
            .await
            .1
    }

    /// Move a file or folder, and make the folders above `to` that are missing. Something at `to`
    /// is an error: remove it first.
    pub async fn rename(
        &mut self,
        from: &str,
        to: &str,
    ) -> Result<(), TxError> {
        let (from, to) = (from.to_owned(), to.to_owned());
        on(self.open().await, move |open| open.rename(&from, &to))
            .await
            .1
    }

    /// Make a folder and those above it that are missing. One that is there already is fine.
    pub async fn make_directory(&mut self, path: &str) -> Result<(), TxError> {
        let path = path.to_owned();
        on(self.open().await, move |open| open.make_directory(&path))
            .await
            .1
    }

    /// Put every change in place now, and return the id to store in the same database transaction
    /// as the rows that go with them. Store it last: from then on, after a crash,
    /// [`Builder::verify_commit`] keeps the changes. No change can be added after this.
    ///
    /// Do not drop the body while the database commits: going back then asks the log before it knows.
    ///
    /// An error without [`Builder::verify_commit`]. The end of the body does this by itself.
    pub async fn apply(&mut self) -> Result<TxId, TxError> {
        if self.log.is_none() {
            return Err(bad_argument(
                "apply",
                "no log can say after a crash that the id was stored",
            ));
        }
        on(self.open().await, |open| {
            if open.phase != Phase::Planning {
                return Err(bad_argument(
                    "apply",
                    "the changes are applied already",
                ));
            }
            open.apply(true)?;
            Ok(open.id)
        })
        .await
        .1
    }
}

impl Drop for Transaction {
    fn drop(&mut self) {
        let Some(open) = self.open.take() else {
            return;
        };
        // Without a runtime this process is ending: the next one finds the journal.
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let log = self.log.clone();
        runtime.spawn(async move {
            // A change that still runs has the lock, and ends first.
            let open = open.lock_owned().await;
            if let Err(error) = end(open, log.as_ref(), false).await {
                tracing::warn!("a dropped transaction: {error}");
            }
        });
    }
}
