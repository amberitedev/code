//! The one queued backup engine. A backup is a zip of the server's worlds and a short list of
//! settings files, in `backups/<server>/<backup>.zip`, which only `amberite-core` can reach.
//! Creates and restores queue in `backup_operations` and run one at a time, so a schedule, an
//! update, and a person never copy at once.
//!
//! A running server is backed up hot: it writes its world and leaves it alone while Core lists and
//! copies the files. It saves again by itself after ten minutes, should Core never come back, and a
//! copy that is not done by then fails. A stopped server is held stopped for the copy. Mods that
//! write outside the save cycle can still make a hot backup slightly inconsistent; that is
//! accepted, but a file that grows past the size listed fails the backup rather than filling the
//! disk.
//!
//! Every backup holds `core-backup.json`, naming the world folders and settings files it speaks
//! for. A restore reads and checks the whole backup first, and then replaces exactly those roots in
//! one `TxFileSystem` transaction, which a Core that stopped midway takes back when it starts, before
//! the server can. A server whose restore can be neither finished nor taken back stays stopped until
//! another restore, which keeps everything that is there. A backup is checked by the rules a restore
//! applies before it counts as made.
//!
//! Each server has [`SLOTS`] backup slots, split between scheduled and manual backups as the App's
//! backup settings show them (default: daily, keeping 7, leaving 8 manual slots). The schedule
//! comes due every interval; Core then backs up when the server runs or ran since it last looked,
//! and otherwise records that it looked, so the next time it reports is one it keeps. A failed
//! scheduled backup is tried again within the hour. Pre-update backups keep their own last 2,
//! outside the slots, so updates and restores never evict the scheduled ones; manual backups are
//! kept until deleted.

pub mod records;
pub mod space;

use std::{
    collections::HashMap,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use copal_run::{RemoteError, Server};
use rsfx::reactivity::Reactivity;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tokio::sync::{Notify, broadcast};
use tracing::{info, warn};
use uuid::Uuid;

use copal_files::{Folder, TxError, TxFileSystem, archive};
use engine::disk_room::LIMITS;
use instances::{content::ContentError, io::sync_dir, server_files};
use rsfx::{PlatformError, SystemErrorTag};

use crate::{
    access::{activity, now},
    daemon::paths::Paths,
    servers::{
        Hold, Phase, RESUMES_WITHIN, ServerError, Servers,
        launch::server_file_text, players, properties, server_rows,
    },
    util::if_present,
};
use records::{Kind, OpKind, OpState, Operation};
pub use space::enough_space;

/// Settings files a backup keeps beside the worlds. Not its players' lists: an older world does
/// not bring back someone banned, no longer allowed or no longer an operator since.
const SETTINGS: [&str; 1] = ["server.properties"];
/// How long a server may not save for one hot backup.
const PAUSE: Duration = Duration::from_secs(600);
/// How long writing the whole world may take before a hot backup fails.
const SAVES_WITHIN: Duration = Duration::from_secs(120);
/// What a backup holds, inside it.
const MANIFEST: &str = "core-backup.json";
/// A folder in the folder of a server whose restore can be neither finished nor undone, with the
/// files of that restore. The server does not start until another restore moves it away.
const UNFINISHED: &str = ".restore-unfinished";
/// What the folder is called, before the date, that keeps what was there then.
const KEPT: &str = "before-restore-";
/// Backup slots per server, scheduled and manual together: what the App's backups page shows.
pub const SLOTS: u32 = 15;
/// Pre-update backups kept per server.
const KEEP_PRE_UPDATE: u32 = 2;
/// How soon a failed scheduled backup is tried again, when the interval is longer.
const RETRY_FAILED: i64 = 3600;
/// How often the schedule is checked.
const SCHEDULE_TICK: Duration = Duration::from_secs(60);

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Space(#[from] space::NoSpace),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    /// The server's folder may be half old and half new, until undoing the restore works.
    #[error("{0}")]
    HalfRestored(String),
    /// As [`Self::HalfRestored`], and it cannot be undone any more.
    #[error("{0}")]
    Mixed(String),
    #[error(transparent)]
    Server(#[from] ServerError),
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Zip(#[from] zip::result::ZipError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

impl From<TxError> for Error {
    fn from(error: TxError) -> Self {
        match error {
            TxError::Platform(error) => Self::Io(io::Error::other(error)),
            TxError::Conflict { path, undone: true } => {
                Self::Conflict(format!(
                    "{path} in the server's folder was changed while the backup was restored, so the old world is back, with that change. Restore the backup again when nothing changes the folder."
                ))
            }
            TxError::Conflict {
                path,
                undone: false,
            } => Self::Mixed(format!(
                "{path} was changed while a restore was undone"
            )),
            TxError::Unfinished(error) => Self::HalfRestored(format!(
                "Restoring a backup stopped halfway, and the old world could not be put back yet. Nothing was deleted, and the server stays stopped until this works. Close every program that uses the server's folder, then restore the backup again or restart Core. ({error})"
            )),
        }
    }
}

/// The backup engine. One per Core.
pub struct Backups {
    paths: Paths,
    db: SqlitePool,
    servers: Arc<Servers>,
    /// Invalidates [`key`] for `WatchBackups` on every change.
    reactivity: Reactivity,
    /// How far each running operation is, from 0 to 1.
    progress: Arc<Mutex<HashMap<i64, f64>>>,
    wake: Notify,
    /// The ids of operations as they finish.
    finished: broadcast::Sender<i64>,
    /// Held while copying a server, for a backup or a download of its world.
    copying: tokio::sync::Mutex<()>,
    /// Servers a restore could not put back, held so they never start on a half-restored world
    /// until a restore works again.
    stuck: Mutex<HashMap<String, Hold>>,
}

impl Backups {
    /// Fail what a stopped Core left running, then start the queue and the schedule.
    pub async fn open(
        paths: Paths,
        db: SqlitePool,
        servers: Arc<Servers>,
        reactivity: Reactivity,
    ) -> Result<Arc<Self>, Error> {
        let backups = Arc::new(Self {
            paths,
            db,
            servers,
            reactivity,
            progress: Arc::default(),
            wake: Notify::new(),
            finished: broadcast::channel(64).0,
            copying: tokio::sync::Mutex::new(()),
            stuck: Mutex::default(),
        });
        backups.recover_restores().await?;
        for operation in records::fail_interrupted(&backups.db).await? {
            if operation.kind == OpKind::Create {
                let _ = std::fs::remove_file(
                    backups.file(&operation.server_id, &operation.backup_id),
                );
            }
        }
        backups.remove_leftovers();
        tokio::spawn(Arc::clone(&backups).work());
        tokio::spawn(Arc::clone(&backups).schedule());
        Ok(backups)
    }

    /// A server's backups, their queue or their schedule changed.
    pub fn changed(&self, server_id: &str) {
        self.reactivity.invalidate([key(server_id)]);
    }

    /// How far a running operation is, from 0 to 1.
    pub fn progress(&self, operation_id: i64) -> Option<f64> {
        self.progress
            .lock()
            .expect("not poisoned")
            .get(&operation_id)
            .copied()
    }

    /// Where a backup's zip is.
    pub fn file(&self, server_id: &str, backup_id: &str) -> PathBuf {
        self.paths.backup(server_id, backup_id)
    }

    /// Undo every restore a stopped Core left midway. One of a server that may run is undone once
    /// it is off, which this does not wait for.
    async fn recover_restores(self: &Arc<Self>) -> Result<(), Error> {
        for server_id in server_rows::ids(&self.db).await? {
            let root = self.paths.server(&server_id);
            if !root.join(copal_files::TX_FOLDER).exists()
                && !root.join(UNFINISHED).exists()
            {
                continue;
            }
            let may_run = self.servers.phase(&server_id).is_some();
            // Waiting for nothing but leftovers could keep the server from restarting.
            if may_run && !is_half_restored(&root).await.unwrap_or(true) {
                continue;
            }
            let recover = Arc::clone(self).recover_restore_of(server_id);
            if may_run {
                tokio::spawn(recover);
            } else {
                recover.await;
            }
        }
        Ok(())
    }

    /// [`recover_restores`](Self::recover_restores) of one server, holding it meanwhile. One
    /// whose restore cannot be undone stays held.
    async fn recover_restore_of(self: Arc<Self>, server_id: String) {
        let hold = loop {
            self.servers
                .until(|servers| servers.phase(&server_id).is_none())
                .await;
            match self.servers.hold_for_core(&server_id) {
                Ok(hold) => break hold,
                Err(ServerError::AlreadyRunning | ServerError::Installing) => {}
                Err(error) => {
                    warn!(server = %server_id, %error, "could not hold a server to undo its restore");
                    return;
                }
            }
        };
        hold.because(
            "A restore that was cut short is being undone. Try again in a moment."
                .into(),
        );
        match self.settled(&server_id).await {
            Ok(_) => {
                info!(server = %server_id, "cleared up a restore Core stopped during")
            }
            Err(error) => {
                // A crash restart would wait for it forever.
                self.servers.owner_acted(&server_id);
                self.keep_stopped(hold, &error);
            }
        }
    }

    /// Ends an install that was cut short in the server's folder. Only the engine knows whether that
    /// one was finished, and a restore would undo it.
    async fn end_install(&self, server_id: &str) -> Result<(), Error> {
        let engine = self.servers.engine();
        match engine::install::settle_files(engine, server_id).await {
            // `settled` tells what is wrong, and undoes nothing either.
            Err(ContentError::Transaction(TxError::Unfinished(error)))
                if error.tag() == Some(SystemErrorTag::InvalidData) =>
            {
                Ok(())
            }
            ended => ended.map_err(|error| Error::HalfRestored(format!(
                "An install on this server stopped halfway, and its files could not be put right yet. Nothing was deleted, and the server stays stopped until this works. Close every program that uses the server's folder, then restore the backup again or restart Core. ({error})"
            ))),
        }
    }

    /// The server's folder with an install and a restore that were cut short finished or undone.
    async fn settled(&self, server_id: &str) -> Result<TxFileSystem, Error> {
        self.end_install(server_id).await?;
        settled(&self.paths.server(server_id)).await
    }

    /// Hold a server that a restore left half done, and say so when someone starts it.
    fn keep_stopped(&self, hold: Hold, error: &Error) {
        warn!(server = %hold.id(), %error, "a restore was not finished or undone; the server stays stopped");
        hold.because(error.to_string());
        let id = hold.id().to_owned();
        self.stuck.lock().expect("not poisoned").insert(id, hold);
    }

    /// Half-written zips and world downloads a stopped Core left behind.
    fn remove_leftovers(&self) {
        let Ok(servers) = std::fs::read_dir(self.paths.backups()) else {
            return;
        };
        for server in servers.filter_map(Result::ok) {
            let Ok(files) = std::fs::read_dir(server.path()) else {
                continue;
            };
            for file in files.filter_map(Result::ok) {
                let name = file.file_name().to_string_lossy().into_owned();
                if name.ends_with(".part") || name.starts_with("download-") {
                    let _ = std::fs::remove_file(file.path());
                }
            }
        }
    }

    /// Queue a backup of a server. Returns the backup's id and its create operation's. A manual
    /// backup needs a free manual slot.
    pub async fn create(
        &self,
        server_id: &str,
        name: &str,
        kind: Kind,
        user_id: Option<&str>,
    ) -> Result<(String, i64), Error> {
        if kind == Kind::Manual {
            let manual_slots = SLOTS.saturating_sub(
                records::schedule(&self.db, server_id).await?.keep,
            );
            if records::manual_in_use(&self.db, server_id).await?
                >= manual_slots
            {
                return Err(Error::Conflict(format!(
                    "All {manual_slots} manual backup slots are in use; delete a backup, or give manual backups more slots in the backup settings."
                )));
            }
        }
        let backup = records::Backup {
            id: crate::util::new_id(),
            server_id: server_id.to_owned(),
            name: name.to_owned(),
            kind,
            state: records::State::Queued,
            created_at: now(),
        };
        let operation =
            records::queue_backup(&self.db, &backup, user_id).await?;
        self.wake.notify_one();
        self.changed(server_id);
        Ok((backup.id, operation))
    }

    /// Refuses a server an install works on, one that failed and waits included: cancelling it
    /// would put files from before it over the restored world.
    fn not_installing(&self, server_id: &str) -> Result<(), Error> {
        if self.servers.engine_installing(server_id) {
            return Err(ServerError::Installing.into());
        }
        Ok(())
    }

    /// Queue a restore of a backup over the server's worlds. The server must be stopped.
    pub async fn restore(
        &self,
        server_id: &str,
        backup_id: &str,
        user_id: Option<&str>,
    ) -> Result<i64, Error> {
        self.not_installing(server_id)?;
        let backup = records::backup(&self.db, server_id, backup_id)
            .await?
            .filter(|backup| backup.state == records::State::Done)
            .ok_or_else(|| {
                Error::NotFound(format!(
                    "There is no finished backup {backup_id}."
                ))
            })?;
        if self.servers.phase(server_id).is_some()
            && self.servers.held_because(server_id).is_none()
        {
            return Err(Error::Conflict(
                "Stop the server before restoring a backup.".into(),
            ));
        }
        let operation = records::queue_operation(
            &self.db,
            &backup.id,
            server_id,
            OpKind::Restore,
            user_id,
        )
        .await?;
        self.wake.notify_one();
        self.changed(server_id);
        Ok(operation)
    }

    /// Queue a failed backup again.
    pub async fn retry(
        &self,
        server_id: &str,
        backup_id: &str,
        user_id: Option<&str>,
    ) -> Result<i64, Error> {
        let backup = records::backup(&self.db, server_id, backup_id)
            .await?
            .filter(|backup| backup.state == records::State::Failed)
            .ok_or_else(|| {
                Error::NotFound(format!(
                    "There is no failed backup {backup_id}."
                ))
            })?;
        let operation = records::queue_operation(
            &self.db,
            &backup.id,
            server_id,
            OpKind::Create,
            user_id,
        )
        .await?;
        self.wake.notify_one();
        self.changed(server_id);
        Ok(operation)
    }

    /// Wait until an operation has finished, retention and all; its error when it failed.
    pub async fn wait(&self, operation_id: i64) -> Result<(), String> {
        let mut finished = self.finished.subscribe();
        loop {
            // The worker records the end before its cleanup and drops the progress after it, so
            // read the record first: an ended operation without progress is fully done.
            match records::operation(&self.db, operation_id).await {
                Ok(Some(_)) if self.progress(operation_id).is_some() => {}
                Ok(Some(operation)) => match operation.state {
                    OpState::Done => return Ok(()),
                    OpState::Failed | OpState::Cancelled => {
                        return Err(operation
                            .error
                            .unwrap_or_else(|| "cancelled".into()));
                    }
                    OpState::Queued | OpState::Running => {}
                },
                Ok(None) => return Err("the backup was cancelled".into()),
                Err(error) => return Err(error.to_string()),
            }
            // A missed message only costs a second.
            let _ =
                tokio::time::timeout(Duration::from_secs(1), finished.recv())
                    .await;
        }
    }

    /// Back a server up before an update and wait for it.
    pub async fn pre_update(&self, server_id: &str) -> Result<(), Error> {
        let (_, operation) = self
            .create(server_id, "Before update", Kind::PreUpdate, None)
            .await?;
        self.wait(operation).await.map_err(|error| {
            Error::Conflict(format!(
                "The backup before the update failed: {error}"
            ))
        })
    }

    /// Delete a backup and its zip. Not while it is being made or restored.
    pub async fn delete(
        &self,
        server_id: &str,
        backup_id: &str,
    ) -> Result<(), Error> {
        records::backup(&self.db, server_id, backup_id)
            .await?
            .ok_or_else(|| {
                Error::NotFound(format!("There is no backup {backup_id}."))
            })?;
        if records::busy(&self.db, backup_id).await? {
            return Err(Error::Conflict(
                "The backup is in use; try again when it is done.".into(),
            ));
        }
        if_present(std::fs::remove_file(self.file(server_id, backup_id)))?;
        records::delete_backup(&self.db, backup_id).await?;
        self.changed(server_id);
        Ok(())
    }

    /// Run queued operations, oldest first, one at a time.
    async fn work(self: Arc<Self>) {
        loop {
            match records::next_queued(&self.db).await {
                Ok(Some(operation)) => self.run(operation).await,
                Ok(None) => {
                    let _ = tokio::time::timeout(
                        Duration::from_secs(60),
                        self.wake.notified(),
                    )
                    .await;
                }
                Err(error) => {
                    warn!(%error, "could not read the backup queue");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        }
    }

    async fn run(&self, operation: Operation) {
        match records::start(&self.db, &operation).await {
            Ok(true) => {}
            // Cancelled since it was read.
            Ok(false) => return,
            Err(error) => {
                warn!(%error, "could not start a backup operation");
                tokio::time::sleep(Duration::from_secs(5)).await;
                return;
            }
        }
        report(&self.reactivity, &self.progress, &operation, Some(0.0));
        let result = match operation.kind {
            OpKind::Create => self.run_create(&operation).await,
            OpKind::Restore => self.run_restore(&operation).await.map(|()| 0),
        };
        let error = result.as_ref().err().map(|error| format!("{error:#}"));
        match &error {
            None => {
                info!(server = %operation.server_id, backup = %operation.backup_id, kind = ?operation.kind, "backup operation done")
            }
            Some(error) => {
                warn!(server = %operation.server_id, backup = %operation.backup_id, kind = ?operation.kind, %error, "backup operation failed")
            }
        }
        if operation.kind == OpKind::Create
            && let Some(error) = &error
        {
            let _ = std::fs::remove_file(
                self.file(&operation.server_id, &operation.backup_id),
            );
            activity::log(
                &self.db,
                ActionUser::Core {},
                Some(&operation.server_id),
                Action::BackupFailed {
                    id: operation.backup_id.clone(),
                    error: error.clone(),
                },
            )
            .await;
        }
        if let Err(error) =
            records::finish(&self.db, &operation, error.as_deref()).await
        {
            warn!(%error, "could not record the end of a backup operation");
        }
        if operation.kind == OpKind::Create && result.is_ok() {
            self.apply_retention(&operation.server_id, &operation.backup_id)
                .await;
        }
        report(&self.reactivity, &self.progress, &operation, None);
        let _ = self.finished.send(operation.id);
    }

    async fn run_create(&self, operation: &Operation) -> Result<u64, Error> {
        let destination = self.file(&operation.server_id, &operation.backup_id);
        let (reactivity, progress) =
            (self.reactivity.clone(), Arc::clone(&self.progress));
        let reported = operation.clone();
        let last = Mutex::new(0u32);
        self.snapshot(&operation.server_id, &destination, move |share| {
            let percent = (share * 100.0) as u32;
            let mut last = last.lock().expect("not poisoned");
            if percent > *last {
                *last = percent;
                report(&reactivity, &progress, &reported, Some(share));
            }
        })
        .await
    }

    /// Delete what the new backup's kind keeps no more of.
    async fn apply_retention(&self, server_id: &str, backup_id: &str) {
        let Ok(Some(backup)) =
            records::backup(&self.db, server_id, backup_id).await
        else {
            return;
        };
        let keep = match backup.kind {
            Kind::Manual => return,
            Kind::PreUpdate => KEEP_PRE_UPDATE,
            Kind::Scheduled => {
                match records::schedule(&self.db, server_id).await {
                    Ok(schedule) => schedule.keep.max(1),
                    Err(_) => return,
                }
            }
        };
        let Ok(excess) =
            records::excess(&self.db, server_id, backup.kind, keep).await
        else {
            return;
        };
        for old in excess {
            if let Err(error) = self.delete(server_id, &old).await {
                warn!(server = %server_id, backup = %old, %error, "could not delete an old backup");
            }
        }
    }

    /// Zip the server's worlds and settings into `destination`, hot when the server runs and
    /// holding it stopped when it is not, once no install works on it. Checks the free space first
    /// and leaves nothing behind when it fails. Returns the zip's size. `progress` is told the
    /// share copied.
    pub async fn snapshot(
        &self,
        server_id: &str,
        destination: &Path,
        progress: impl Fn(f64) + Send + 'static,
    ) -> Result<u64, Error> {
        // An install on a server that is on waits for it to stop, which may be never.
        let is_on = || {
            matches!(
                self.servers.phase(server_id),
                Some(Phase::Starting | Phase::Running)
            )
        };
        // First, so waiting for an install does not hold up copies of other servers.
        if !is_on() {
            engine::install::idle(self.servers.engine(), server_id).await;
        }
        let _copying = self.copying.lock().await;
        let snapshot = self.snapshot_now(server_id, destination, progress);
        // No install works on a server that is on, and it must not wait to save.
        if is_on() {
            return snapshot.await;
        }
        engine::install::between(self.servers.engine(), server_id, snapshot)
            .await
    }

    async fn snapshot_now(
        &self,
        server_id: &str,
        destination: &Path,
        progress: impl Fn(f64) + Send + 'static,
    ) -> Result<u64, Error> {
        if let Some(half_restored) = self.servers.held_because(server_id) {
            return Err(Error::Conflict(half_restored));
        }
        let folder = Arc::new(Folder::open(&self.paths.server(server_id))?);
        // Taken before the phase is read, so an install that lets go of the server right after
        // never lets a start in under the copy.
        let copying = self.servers.copying(server_id);
        let (hot, hold) = match self.servers.phase(server_id) {
            Some(Phase::Running) => {
                (Some(self.servers.minecraft(server_id)?), None)
            }
            // An install holds it stopped. One that waits for this backup changes nothing until
            // it is done.
            Some(Phase::Installing) => (None, None),
            None => {
                let hold =
                    self.servers.hold_for_core(server_id).map_err(|error| {
                        match error {
                            ServerError::AlreadyRunning => Error::Conflict(
                                "The server started; back it up again.".into(),
                            ),
                            error => error.into(),
                        }
                    })?;
                (None, Some(hold))
            }
            Some(Phase::Starting | Phase::Stopping) => {
                return Err(Error::Conflict(
                    "The server is starting or stopping; back it up once it runs or has stopped."
                        .into(),
                ));
            }
        };
        // Kept until saving is on again, unless the backup holds the server stopped itself.
        let _copying = hold.is_none().then_some(copying);
        let save = async {
            let deadline = match &hot {
                Some(server) => Some(pause_saving(server).await?),
                None => None,
            };
            Ok(deadline)
        };
        let share = {
            let (servers, id) =
                (Arc::clone(&self.servers), server_id.to_owned());
            move || Ok(servers.share_with_core(&id)?)
        };
        let result = copy(folder, destination, progress, save, share).await;
        let Some(server) = hot else {
            return result;
        };
        let resumed =
            tokio::time::timeout(RESUMES_WITHIN, server.resume_saving()).await;
        let doubt = match resumed {
            Ok(Ok(())) => return result,
            // Its pause was over, or it stopped or crashed.
            Ok(Err(error)) => error.to_string(),
            Err(_) => {
                warn!(server = %server_id, "could not turn saving back on; the server will");
                "it does not answer".to_owned()
            }
        };
        result?;
        std::fs::remove_file(destination)?;
        Err(Error::Conflict(format!(
            "The server may have saved while its world was copied, so no backup was made; try again. ({doubt})"
        )))
    }

    /// Replace the server's worlds and settings with a backup's. Holds the server so it cannot
    /// start meanwhile.
    async fn run_restore(&self, operation: &Operation) -> Result<(), Error> {
        let server_id = &operation.server_id;
        let root = self.paths.server(server_id);
        let hold = match self.unstuck(server_id).await? {
            // It has no whole world to back up. What it has is kept instead.
            Some(hold) => hold,
            None => {
                self.back_up_before_restore(server_id).await?;
                self.servers.hold(server_id).map_err(|error| match error {
                    ServerError::AlreadyRunning => Error::Conflict(
                        "Stop the server before restoring a backup.".into(),
                    ),
                    error => error.into(),
                })?
            }
        };
        let zip = self.file(server_id, &operation.backup_id);
        // Until it is held, so no download of the world is made while it is undone.
        let _copying = self.copying.lock().await;
        let result = async {
            self.not_installing(server_id)?;
            let restoring = async {
                // One may have started and failed since.
                self.not_installing(server_id)?;
                self.end_install(server_id).await?;
                restore(&root, &zip).await
            };
            engine::install::between(
                self.servers.engine(),
                server_id,
                restoring,
            )
            .await
        }
        .await;
        match &result {
            Ok(()) => {}
            Err(mixed @ Error::Mixed(_)) => self.keep_stopped(hold, mixed),
            Err(failed) => match self.settled(server_id).await {
                Err(error) => self.keep_stopped(hold, &error),
                Ok(_) if matches!(failed, Error::HalfRestored(_)) => {
                    return Err(Error::Conflict(
                        "Another program used the server's folder, so the backup was not restored and the old world is back. Close that program, then restore the backup again."
                            .into(),
                    ));
                }
                Ok(_) => {}
            },
        }
        result
    }

    /// The hold on a server whose last restore can neither be finished nor undone. `None` when the
    /// server is as it should be, also when that only came true now.
    async fn unstuck(&self, server_id: &str) -> Result<Option<Hold>, Error> {
        let Some(hold) =
            self.stuck.lock().expect("not poisoned").remove(server_id)
        else {
            return Ok(None);
        };
        match self.settled(server_id).await {
            Ok(_) => Ok(None),
            Err(Error::Mixed(_)) => Ok(Some(hold)),
            Err(error) => {
                self.keep_stopped(hold, &error);
                Err(error)
            }
        }
    }

    /// Back the current world up before a restore replaces it, as a pre-update backup under the
    /// same retention, so a mistaken restore can be undone. Run here, in the queue's own turn:
    /// the queue runs one operation at a time and this restore is it. No backup, no restore.
    async fn back_up_before_restore(
        &self,
        server_id: &str,
    ) -> Result<(), Error> {
        let (_, id) = self
            .create(server_id, "Before restore", Kind::PreUpdate, None)
            .await?;
        let operation =
            records::operation(&self.db, id).await?.ok_or_else(|| {
                Error::NotFound("The backup before the restore is gone.".into())
            })?;
        Box::pin(self.run(operation)).await;
        match records::operation(&self.db, id).await? {
            Some(done) if done.state == OpState::Done => Ok(()),
            done => Err(Error::Conflict(format!(
                "The current world could not be backed up, so nothing was restored: {}",
                done.and_then(|op| op.error)
                    .unwrap_or_else(|| "the backup was cancelled".into())
            ))),
        }
    }

    /// Act on schedules that have come due, every minute from a minute after start.
    async fn schedule(self: Arc<Self>) {
        let mut tick = tokio::time::interval_at(
            tokio::time::Instant::now() + SCHEDULE_TICK,
            SCHEDULE_TICK,
        );
        loop {
            tick.tick().await;
            if let Err(error) = self.queue_due().await {
                warn!(%error, "could not check backup schedules");
            }
        }
    }

    /// Act on each server whose schedule has come due (see [`Self::due`]): try a failed backup
    /// again, back the server up when it runs or ran since Core last looked, or record that
    /// Core looked and found nothing new. A server that is starting, loading its world,
    /// stopping, installing, or busy with another backup operation is left for the next check.
    pub async fn queue_due(&self) -> Result<(), Error> {
        let servers: Vec<String> = sqlx::query_scalar("SELECT id FROM servers")
            .fetch_all(&self.db)
            .await?;
        let now = now();
        for server_id in servers {
            let installed = crate::servers::platform::platform(
                self.servers.engine(),
                &server_id,
            )
            .await
            .is_ok_and(|platform| platform.is_some());
            if !installed {
                continue;
            }
            let Some(due) = self.due(&server_id).await? else {
                continue;
            };
            if now < due.at
                || records::server_busy(&self.db, &server_id).await?
            {
                continue;
            }
            let phase = self.servers.phase(&server_id);
            // One whose world still loads cannot save it.
            let ready = || {
                let insight = self.servers.insight(&server_id);
                insight.is_some_and(|insight| insight.ready)
            };
            if phase.is_some_and(|phase| phase != Phase::Running || !ready()) {
                continue;
            }
            if let Some(failed) = due
                .last
                .as_ref()
                .filter(|last| last.state == records::State::Failed)
            {
                self.retry(&server_id, &failed.backup_id, None).await?;
                continue;
            }
            let ran_since = records::last_run_end(&self.db, &server_id)
                .await?
                .is_some_and(|ended| {
                    due.anchor.is_none_or(|anchor| ended > anchor)
                });
            if phase == Some(Phase::Running) || ran_since {
                let (id, _) = self
                    .create(
                        &server_id,
                        "Scheduled backup",
                        Kind::Scheduled,
                        None,
                    )
                    .await?;
                activity::log(
                    &self.db,
                    ActionUser::Schedule {},
                    Some(&server_id),
                    Action::BackupCreated { id },
                )
                .await;
            } else {
                records::set_skipped(&self.db, &server_id, now).await?;
                self.changed(&server_id);
            }
        }
        Ok(())
    }

    /// When a server's schedule next comes due, and what it is due from: `None` when scheduled
    /// backups are off. The anchor is the later of the last scheduled backup and the last time
    /// the schedule came due with nothing new; a failed scheduled backup comes due again sooner,
    /// and a schedule that never acted comes due an interval after the server was made.
    async fn due(&self, server_id: &str) -> Result<Option<Due>, Error> {
        let schedule = records::schedule(&self.db, server_id).await?;
        if schedule.keep == 0 {
            return Ok(None);
        }
        let interval = i64::from(schedule.interval_hours) * 3600;
        let last = records::last_scheduled(&self.db, server_id).await?;
        let after_backup = last.as_ref().map(|last| {
            let wait = if last.state == records::State::Failed {
                interval.min(RETRY_FAILED)
            } else {
                interval
            };
            (last.queued_at, last.queued_at + wait)
        });
        let after_skip = schedule
            .skipped_at
            .map(|skipped| (skipped, skipped + interval));
        let (anchor, at) = match (after_backup, after_skip) {
            (Some(backup), Some(skip)) => {
                if skip.0 > backup.0 {
                    skip
                } else {
                    backup
                }
            }
            (Some(either), None) | (None, Some(either)) => either,
            // A new server's first comes an interval after it was made. Right after its first
            // start the world it just generated is still being written, and holds nothing to keep.
            (None, None) => {
                let created = crate::servers::server_rows::get(
                    &self.db,
                    self.servers.engine(),
                    server_id,
                )
                .await
                .map_err(ServerError::Other)?
                .ok_or_else(|| Error::NotFound(server_id.to_owned()))?
                .created_at;
                return Ok(Some(Due {
                    at: created + interval,
                    anchor: None,
                    last,
                }));
            }
        };
        Ok(Some(Due {
            at,
            anchor: Some(anchor),
            last,
        }))
    }

    /// When the server's next scheduled backup is due, or `None` when they are off. What the
    /// App shows as the next automatic backup.
    pub async fn next_scheduled(
        &self,
        server_id: &str,
    ) -> Result<Option<i64>, Error> {
        Ok(self.due(server_id).await?.map(|due| due.at))
    }
}

/// A server's schedule, come due or not yet. See [`Backups::due`].
struct Due {
    /// When it comes due.
    at: i64,
    /// What it is due from: the last scheduled backup or skipped check. `None` when the schedule
    /// has never acted.
    anchor: Option<i64>,
    last: Option<records::LastScheduled>,
}

/// Have a running server write its world and then leave it alone. Returns when the copy must be
/// done.
async fn pause_saving(server: &Server) -> Result<Instant, Error> {
    let until = Instant::now() + PAUSE;
    let paused = async {
        // The pause of a backup that Core stopped during.
        let _ = server.resume_saving().await;
        server.pause_saving(PAUSE).await
    };
    match tokio::time::timeout(SAVES_WITHIN, paused).await {
        Ok(Ok(())) => Ok(until),
        Ok(Err(RemoteError::Refused(reason))) => Err(Error::Conflict(format!(
            "{reason}. Stop the server, then back it up."
        ))),
        Ok(Err(error)) => Err(ServerError::from(error).into()),
        Err(_) => Err(Error::Conflict(format!(
            "The server did not finish saving within {} seconds, so no backup was made; try again.",
            SAVES_WITHIN.as_secs()
        ))),
    }
}

/// The key `WatchBackups` reads a server's backups again on.
pub fn key(server_id: &str) -> String {
    format!("backups:{server_id}")
}

/// Record how far an operation is, or that it ended (`None`), and tell `WatchBackups`.
fn report(
    reactivity: &Reactivity,
    progress: &Mutex<HashMap<i64, f64>>,
    operation: &Operation,
    share: Option<f64>,
) {
    {
        let mut progress = progress.lock().expect("not poisoned");
        match share {
            Some(share) => progress.insert(operation.id, share),
            None => progress.remove(&operation.id),
        };
    }
    reactivity.invalidate([key(&operation.server_id)]);
}

/// The world folders of a server folder, by name.
fn worlds(folder: &Folder) -> [String; 3] {
    let level = server_files::level_name(folder);
    [
        level.clone(),
        format!("{level}_nether"),
        format!("{level}_the_end"),
    ]
}

/// What a backup speaks for: a restore replaces exactly these. World folders are listed whether
/// or not they existed, so a world made since is not left beside the restored one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Manifest {
    v: u32,
    worlds: Vec<String>,
    settings: Vec<String>,
}

impl Manifest {
    /// The roots, checked: world folders named after one level, settings from [`SETTINGS`].
    fn check(&self) -> Result<(), Error> {
        let refuse =
            |reason: &str| Error::Conflict(format!("This backup {reason}."));
        if self.v != 1 {
            return Err(refuse("was made by another Core version"));
        }
        let Some(level) = self.worlds.first() else {
            return Err(refuse("names no world"));
        };
        let worlds_ok = self.worlds.len() <= 3
            && self.worlds.iter().enumerate().all(|(n, world)| {
                copal_files::clean(world).is_ok_and(|clean| clean == *world)
                    && [
                        level.clone(),
                        format!("{level}_nether"),
                        format!("{level}_the_end"),
                    ][n] == *world
            });
        if !worlds_ok || SETTINGS.contains(&level.as_str()) {
            return Err(refuse("names worlds Core would not have"));
        }
        if !self
            .settings
            .iter()
            .all(|name| SETTINGS.contains(&name.as_str()))
        {
            return Err(refuse("names settings Core would not keep"));
        }
        // Each root once, none inside another, compared without case as Windows and macOS do:
        // a root swapped twice would overwrite its own rollback copy.
        let roots: Vec<String> = self
            .roots()
            .map(|root| copal_files::fold_case(root))
            .collect();
        let overlap = roots.iter().enumerate().any(|(n, a)| {
            roots.iter().skip(n + 1).any(|b| {
                a == b
                    || a.strip_prefix(b.as_str())
                        .is_some_and(|r| r.starts_with('/'))
                    || b.strip_prefix(a.as_str())
                        .is_some_and(|r| r.starts_with('/'))
            })
        });
        if overlap {
            return Err(refuse("names a file or folder twice"));
        }
        Ok(())
    }

    /// Whether `path` from the backup is one of its roots or inside one.
    fn covers(&self, path: &str) -> bool {
        self.settings.iter().any(|name| name == path)
            || self.worlds.iter().any(|world| {
                path == world
                    || path
                        .strip_prefix(world.as_str())
                        .is_some_and(|rest| rest.starts_with('/'))
            })
    }

    fn roots(&self) -> impl Iterator<Item = &String> {
        self.worlds.iter().chain(&self.settings)
    }
}

/// What one backup copies: its manifest and every file with its size, measured after the save.
#[derive(Debug)]
struct Listing {
    manifest: Manifest,
    files: Vec<(String, u64)>,
    /// Every folder in the worlds, the worlds included, so a restore brings back empty ones
    /// (`datapacks/`, `players/`) too.
    folders: Vec<String>,
}

/// List what a backup of `folder` holds: the worlds, then the settings. Links are skipped. A
/// name or count a restore would refuse fails the listing, so no backup is made that cannot be
/// restored.
fn files(folder: &Folder) -> Result<Listing, Error> {
    let worlds = worlds(folder);
    let mut files = Vec::new();
    let mut folders = Vec::new();
    for world in &worlds {
        restorable(world)?;
        match folder.open_dir(Some(world)) {
            Ok(dir) => {
                folders.push(world.clone());
                walk(&dir, world, &mut files, &mut folders)?;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let mut settings = Vec::new();
    for name in SETTINGS {
        if let Ok(meta) = folder.metadata(name)
            && meta.is_file()
        {
            files.push((name.to_owned(), meta.len()));
            settings.push(name.to_owned());
        }
    }
    check_count(files.len() + folders.len())?;
    let manifest = Manifest {
        v: 1,
        worlds: worlds.into(),
        settings,
    };
    manifest.check()?;
    Ok(Listing {
        manifest,
        files,
        folders,
    })
}

/// Refuse a path a restore would refuse.
fn restorable(path: &str) -> Result<(), Error> {
    match copal_files::clean(path) {
        Ok(clean) if clean == path => Ok(()),
        _ => Err(Error::Conflict(format!(
            "{path} has a name a backup cannot hold; rename it and back up again."
        ))),
    }
}

/// Refuse more entries, files and folders, than a restore unpacks (the manifest is one more).
fn check_count(files: usize) -> Result<(), Error> {
    if files + 1 > LIMITS.max_entries {
        return Err(Error::Conflict(format!(
            "The worlds hold more than {} files, more than a backup can restore.",
            LIMITS.max_entries - 1
        )));
    }
    Ok(())
}

fn walk(
    dir: &cap_std::fs::Dir,
    prefix: &str,
    files: &mut Vec<(String, u64)>,
    folders: &mut Vec<String>,
) -> Result<(), Error> {
    for entry in dir.entries()? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            return Err(Error::Conflict(format!(
                "A file in {prefix} has a name a backup cannot hold; rename it and back up again."
            )));
        };
        // Held locked by a running server, and meaningless in a backup.
        if name == "session.lock" {
            continue;
        }
        let path = format!("{prefix}/{name}");
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue;
        }
        restorable(&path)?;
        if kind.is_dir() {
            let child = copal_files::open_child(dir, &name, &path)?;
            folders.push(path.clone());
            walk(&child, &path, files, folders)?;
        } else if kind.is_file() {
            // Not the entry's own size: on Windows that is an old one while the game has the file open.
            match dir.symlink_metadata(&name) {
                Ok(metadata) => files.push((path, metadata.len())),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        check_count(files.len() + folders.len())?;
    }
    Ok(())
}

/// Flush the server with `save`, which gives the time a hot copy must end by, let Core read what
/// that wrote with `share`, then list its files, check the space, and zip them into `destination`. Once this returns the zip is on disk, so an
/// older backup may go. Leaves nothing behind when it fails.
async fn copy(
    folder: Arc<Folder>,
    destination: &Path,
    progress: impl Fn(f64) + Send + 'static,
    save: impl Future<Output = Result<Option<Instant>, Error>>,
    share: impl Fn() -> Result<(), Error> + Send + 'static,
) -> Result<u64, Error> {
    let deadline = save.await?;
    let (listing, share) = {
        let folder = Arc::clone(&folder);
        tokio::task::spawn_blocking(move || {
            share()?;
            Ok::<_, Error>((files(&folder)?, share))
        })
        .await
        .map_err(io::Error::other)??
    };
    let total: u64 = listing.files.iter().map(|(_, size)| size).sum();
    let parent = destination.parent().expect("backups are in a folder");
    std::fs::create_dir_all(parent)?;
    enough_space(total, space::free(parent)?)?;
    let staged = destination.with_extension("zip.part");
    let result = {
        let (staged, destination) = (staged.clone(), destination.to_owned());
        tokio::task::spawn_blocking(move || {
            write_zip(&folder, &listing, &staged, deadline, &progress, &share)?;
            std::fs::rename(&staged, &destination)?;
            // The folder above too: a server's first backup makes its folder.
            for folder in destination.ancestors().skip(1).take(2) {
                sync_dir(folder)?;
            }
            Ok(std::fs::metadata(&destination)?.len())
        })
        .await
        .map_err(io::Error::other)
        .map_err(Error::from)
        .and_then(|result| result)
    };
    if result.is_err() {
        let _ = std::fs::remove_file(&staged);
        let _ = std::fs::remove_file(destination);
    }
    result
}

/// Write the listed files from `folder` into a zip at `path`, the manifest first, and wait until
/// its bytes are on disk. Region files are stored, being compressed already; the rest is deflated.
/// A file gone by the time it is read is left out; one larger than listed fails the copy, as does
/// passing `deadline`.
#[expect(
    clippy::disallowed_methods,
    reason = "it gets its name only once it is whole"
)]
fn write_zip(
    folder: &Folder,
    listing: &Listing,
    path: &Path,
    deadline: Option<Instant>,
    progress: &dyn Fn(f64),
    share: &dyn Fn() -> Result<(), Error>,
) -> Result<(), Error> {
    use zip::{CompressionMethod, write::SimpleFileOptions};
    let late = || {
        deadline.is_some_and(|deadline| Instant::now() >= deadline).then(|| {
            Error::Conflict(format!(
                "The copy would outlast the {} minutes the server may go without saving; stop the server and back it up then.",
                PAUSE.as_secs() / 60
            ))
        })
    };
    let total: u64 = listing.files.iter().map(|(_, size)| size).sum();
    let mut zip =
        zip::ZipWriter::new(io::BufWriter::new(std::fs::File::create(path)?));
    zip.start_file(MANIFEST, SimpleFileOptions::default())?;
    zip.write_all(
        &serde_json::to_vec(&listing.manifest).map_err(io::Error::other)?,
    )?;
    for name in &listing.folders {
        zip.add_directory(format!("{name}/"), SimpleFileOptions::default())?;
    }
    let mut done = 0u64;
    let mut buffer = vec![0; 256 * 1024];
    for (name, size) in &listing.files {
        let file = match folder.open_file(name) {
            // Minecraft wrote it again as 0600, as it does with a player who leaves.
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                share()?;
                folder.open_file(name)?
            }
            file => file?,
        };
        let Some(file) = file else { continue };
        let compressed = name.ends_with(".mca") || name.ends_with(".mcc");
        let options = SimpleFileOptions::default()
            .compression_method(if compressed {
                CompressionMethod::Stored
            } else {
                CompressionMethod::Deflated
            })
            .large_file(*size >= u64::from(u32::MAX));
        zip.start_file(name.as_str(), options)?;
        let mut file = file.take(size + 1);
        let mut read_total = 0u64;
        loop {
            if let Some(error) = late() {
                return Err(error);
            }
            let read = file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            read_total += read as u64;
            if read_total > *size {
                return Err(Error::Conflict(format!(
                    "{name} grew while it was copied; back up again."
                )));
            }
            zip.write_all(&buffer[..read])?;
            done += read as u64;
            progress((done as f64 / total.max(1) as f64).min(1.0));
        }
    }
    let file = zip
        .finish()?
        .into_inner()
        .map_err(|error| error.into_error())?;
    file.sync_all()?;
    Ok(())
}

/// The server folder at `root`, with a restore that was cut short undone, or an error when that
/// cannot be done.
async fn settled(root: &Path) -> Result<TxFileSystem, Error> {
    match open_files(root).await {
        // Only the journal is data.
        Err(TxError::Unfinished(error))
            if error.tag() == Some(SystemErrorTag::InvalidData) =>
        {
            Err(mixed(root, "its journal is damaged"))
        }
        Err(TxError::Conflict { path, .. }) => {
            Err(mixed(root, &format!("{path} was changed")))
        }
        Ok(_) if root.join(UNFINISHED).exists() => {
            Err(mixed(root, "it was not repaired yet"))
        }
        files => Ok(files?),
    }
}

async fn open_files(root: &Path) -> Result<TxFileSystem, TxError> {
    let folder = Folder::open(root).map_err(|error| {
        TxError::Platform(PlatformError::from_io("Backups", "open", error))
    })?;
    let marked = root.to_owned();
    TxFileSystem::builder(folder)
        .on_conflict(move |_| mark(&marked))
        .make()
        .await
}

/// The error for a restore that can be neither finished nor undone. Its damaged journal or
/// [`UNFINISHED`] says so after Core restarts too, until a restore works.
fn mixed(root: &Path, why: &str) -> Error {
    warn!(root = %root.display(), why, "a restore can be neither finished nor undone");
    Error::Mixed(format!(
        "A restore of this server was cut short, and it can be neither finished nor undone. Its world may be half old and half new, so the server stays stopped. Nothing was deleted: everything is still in {}. What has no place there any more has a name ending in .old or in .old and a number, or is in the folder {} or {UNFINISHED}. To go on, restore a backup, such as the newest one called Before restore, which is the world from before. The worlds and settings that are there now then move into a folder in it, named {KEPT} and the date, and are kept.",
        root.display(),
        copal_files::TX_FOLDER,
    ))
}

/// Whether the server folder at `root` may be half old and half new.
async fn is_half_restored(root: &Path) -> io::Result<bool> {
    let root = root.to_owned();
    blocking(move || {
        let folder = Folder::open(&root)?;
        Ok(folder.exists(UNFINISHED) || TxFileSystem::is_half_done(&folder)?)
    })
    .await
}

/// Make [`UNFINISHED`] in the server folder at `root`.
fn mark(root: &Path) -> io::Result<()> {
    let folder = Folder::open(root)?;
    folder.create_dir_all(UNFINISHED)?;
    folder.sync_beside(UNFINISHED)
}

/// A backup that was read through, checked against its manifest and against each file's checksum.
struct Checked {
    archive: zip::ZipArchive<std::fs::File>,
    manifest: Manifest,
    /// Every file and folder in it, and whether it is a folder.
    entries: Vec<(String, bool)>,
}

fn check(root: &Path, zip: &Path) -> Result<Checked, Error> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip)?)?;
    let entries = archive::entries(&mut archive, LIMITS.max_entries).map_err(
        |error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()),
    )?;
    let manifest: Manifest = {
        let mut text = String::new();
        archive
            .by_name(MANIFEST)
            .map_err(|_| Error::Conflict("This is not a Core backup.".into()))?
            .take(64 * 1024)
            .read_to_string(&mut text)?;
        serde_json::from_str(&text).map_err(|_| {
            Error::Conflict("This backup's manifest is unreadable.".into())
        })?
    };
    manifest.check()?;
    if let Some((path, _)) = entries
        .iter()
        .find(|(path, _)| path != MANIFEST && !manifest.covers(path))
    {
        return Err(Error::Conflict(format!(
            "This backup holds {path}, which it does not name."
        )));
    }
    if let Some((world, _)) = entries
        .iter()
        .find(|(path, is_dir)| !is_dir && manifest.worlds.contains(path))
    {
        return Err(Error::Conflict(format!(
            "In this backup the world {world} is a file."
        )));
    }
    let mut size = 0u64;
    for index in 0..archive.len() {
        // Read to the end, so a damaged entry fails its checksum now.
        size += io::copy(&mut archive.by_index(index)?, &mut io::sink())?;
    }
    enough_space(size, space::free(root)?)?;
    Ok(Checked {
        archive,
        manifest,
        entries,
    })
}

/// Replace the worlds and settings in the server folder at `root` with those in the backup at
/// `zip`: all of them, or none when it fails or Core stops.
///
/// What is there now and in no backup moves into a folder of its own and is kept: everything where
/// an earlier restore left something nobody can finish or undo, and otherwise a world of the backup
/// that the server does not use now, as the backup before a restore holds only the one it uses.
async fn restore(root: &Path, zip: &Path) -> Result<(), Error> {
    let backup = {
        let (root, zip) = (root.to_owned(), zip.to_owned());
        blocking(move || check(&root, &zip)).await?
    };
    let (files, mixed_before) = match settled(root).await {
        Ok(files) => (files, false),
        Err(Error::Mixed(_)) => (set_aside(root).await?, true),
        Err(error) => return Err(error),
    };
    let kept =
        format!("{KEPT}{}", chrono::Local::now().format("%Y-%m-%d-%H%M%S"));
    let settings = {
        let root = root.to_owned();
        blocking(move || {
            let used = worlds(&Folder::open(&root)?);
            Ok::<_, Error>((settings(backup, &root)?, used))
        })
        .await?
    };
    let ((backup, properties), used) = settings;
    let Checked {
        archive,
        manifest,
        entries,
    } = backup;
    let archive = Arc::new(Mutex::new(archive));
    let entries = Arc::new(entries);
    let restored = files
        .with_transaction(async |tx| {
            if mixed_before {
                tx.rename(UNFINISHED, &format!("{kept}/{UNFINISHED}"))
                    .await?;
            }
            for path in manifest.roots() {
                let backed_up = !mixed_before
                    && (used.contains(path)
                        || manifest.settings.contains(path));
                let gone = if backed_up {
                    tx.remove(path).await
                } else {
                    tx.rename(path, &format!("{kept}/{path}")).await
                };
                match gone {
                    Err(TxError::Platform(error))
                        if error.tag() == Some(SystemErrorTag::NotFound) => {}
                    Ok(()) if !backed_up => {
                        info!(root = %root.display(), "a restore moves {path} to {kept}, as no backup holds it");
                    }
                    gone => gone?,
                }
            }
            for world in &manifest.worlds {
                let inside = format!("{world}/");
                if !entries
                    .iter()
                    .any(|(path, _)| path == world || path.starts_with(&inside))
                {
                    continue;
                }
                let (archive, entries) =
                    (Arc::clone(&archive), Arc::clone(&entries));
                tx.write_directory(world, move |folder| {
                    let mut archive = archive.lock().expect("not poisoned");
                    for (index, (path, is_dir)) in entries.iter().enumerate() {
                        let Some(path) = path.strip_prefix(&inside) else {
                            continue;
                        };
                        if *is_dir {
                            folder.create_dir_all(path)?;
                        } else {
                            folder
                                .write(path, &mut archive.by_index(index)?)?;
                        }
                    }
                    Ok::<_, Error>(())
                })
                .await?;
            }
            if let Some(properties) = properties {
                tx.write_file("server.properties", io::Cursor::new(properties))
                    .await?;
            }
            Ok(())
        })
        .await;
    match restored {
        Err(Error::Mixed(why)) => Err(mixed(root, &why)),
        restored => restored,
    }
}

/// The backup's `server.properties`, with the whitelist as the server has it now.
fn settings(
    mut backup: Checked,
    root: &Path,
) -> Result<(Checked, Option<Vec<u8>>), Error> {
    const NAME: &str = "server.properties";
    if !backup.entries.iter().any(|(path, _)| path == NAME) {
        return Ok((backup, None));
    }
    let mut bytes = Vec::new();
    backup.archive.by_name(NAME)?.read_to_end(&mut bytes)?;
    let properties = properties::patched(
        &server_file_text(bytes),
        &players::whitelist_settings(root)?,
    );
    Ok((backup, Some(properties.into_bytes())))
}

/// Move what a restore left behind that nobody can read to [`UNFINISHED`], so a new restore can
/// run. The server stays stopped: that restore takes [`UNFINISHED`] away as it takes effect.
async fn set_aside(root: &Path) -> Result<TxFileSystem, Error> {
    let folder = root.to_owned();
    blocking(move || {
        let folder = Folder::open(&folder)?;
        if folder.exists(copal_files::TX_FOLDER) {
            let aside = format!("{UNFINISHED}/{}", Uuid::new_v4().simple());
            folder.rename(copal_files::TX_FOLDER, &aside)?;
            folder.sync_beside(&aside)?;
            folder.sync_beside(copal_files::TX_FOLDER)?;
        }
        Ok::<_, io::Error>(())
    })
    .await?;
    Ok(open_files(root).await?)
}

async fn blocking<T: Send + 'static, E: From<io::Error> + Send + 'static>(
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, E> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)?
}

#[cfg(test)]
mod tests;
