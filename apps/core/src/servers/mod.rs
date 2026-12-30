//! Server records, lifecycle, the shim, console, and restarts.
//!
//! Core never starts Java itself. It writes a launch to `runs/<server>/` and starts a detached
//! shim (see `shim`), which runs Java and outlives Core. [`Servers`] keeps track of which servers
//! have a shim, adopts the shims it finds when Core starts, and records how every run ended.
//! While a server runs, Core reads its console for players and freezes (see `watch`), restarts
//! it after a crash, and tells [`Servers::events`] subscribers, such as port forwarding. Every
//! change to where servers are in their runs wakes [`Servers::changes`] receivers, so power is
//! announced and waited on without polling.

pub mod console;
pub mod insight;
pub mod launch;
pub mod memory;
pub mod platform;
mod player_files;
pub mod players;
pub mod process;
pub mod properties;
pub mod restarts;
pub mod server_rows;
pub mod shim;
pub mod usage;
mod watch;

use std::{
    collections::{HashMap, HashSet},
    io,
    net::IpAddr,
    ops::{Deref, DerefMut},
    path::Path,
    process::Child,
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::{Duration, Instant, UNIX_EPOCH},
};

use color_eyre::eyre::Result;
rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use copal_files::Folder;
use engine::Engine;
use sqlx::SqlitePool;
use tokio::sync::{broadcast, watch as notify};
use tracing::{info, warn};

use self::server_rows::{Ended, Outcome};
use crate::{
    access::activity::Recorder, daemon::paths::Paths, util::if_present,
};
use shim::{Connection, EndedBy, ExitStatus, Message, RunRecord, ShimError};

/// Where a server with a shim is in its run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// The shim is starting Java.
    Starting,
    Running,
    /// Core sent `stop` and waits, with no time limit, for Java to exit.
    Stopping,
    /// A shim Core cannot talk to, left running: another Core version started it (its shim
    /// protocol, when known). Stopping it from the game console, then starting it, upgrades it.
    Unmanaged(Option<u32>),
    /// Held while its loader or pack installs (see [`Hold`]). It cannot start until that ends.
    Installing,
}

/// A shim answered with something else than the answer asked for.
fn unexpected(message: Message) -> ServerError {
    ShimError::Invalid(format!("{message:?} is not the answer asked for"))
        .into()
}

/// Why a server action failed.
#[derive(Debug, thiserror::Error)]
pub enum ServerError {
    #[error("there is no server {0}")]
    NotFound(String),
    #[error("the server is already running")]
    AlreadyRunning,
    #[error("the server is not running")]
    NotRunning,
    #[error("the server is still starting")]
    Starting,
    #[error("the server is installing; it can start once that is done")]
    Installing,
    #[error(
        "a backup is copying the server's world; stop or restart it once the backup is done"
    )]
    BackingUp,
    #[error(
        "Core cannot reach this server's shim, so the server keeps running on its own. Stop it from the game, then start it again"
    )]
    Unmanaged,
    #[error("Minecraft has not done it; try again in a moment")]
    Unconfirmed,
    #[error("Core is out of server ports")]
    NoPorts,
    #[error(
        "accept the Minecraft EULA (https://aka.ms/MinecraftEULA) first, in Amberite or with core-cli start <server> --accept-eula"
    )]
    Eula,
    #[error(transparent)]
    NotReady(#[from] launch::NotReady),
    #[error("{0}")]
    StartFailed(String),
    #[error(transparent)]
    Shim(#[from] ShimError),
    #[error(transparent)]
    Other(#[from] color_eyre::Report),
}

impl From<sqlx::Error> for ServerError {
    fn from(error: sqlx::Error) -> Self {
        Self::Other(error.into())
    }
}

impl From<std::io::Error> for ServerError {
    fn from(error: std::io::Error) -> Self {
        Self::Other(error.into())
    }
}

/// A server with a shim.
struct Live {
    phase: Phase,
    /// The shim, when this Core started it. Kept to reap it once it exits.
    child: Option<Child>,
}

/// A lock on one of [`Servers`]' maps that wakes [`Servers::changes`] receivers once it drops,
/// when it was written through.
struct Tracked<'a, T> {
    guard: MutexGuard<'a, T>,
    changed: &'a notify::Sender<()>,
    written: bool,
}

impl<T> Deref for Tracked<'_, T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.guard
    }
}

impl<T> DerefMut for Tracked<'_, T> {
    fn deref_mut(&mut self) -> &mut T {
        self.written = true;
        &mut self.guard
    }
}

impl<T> Drop for Tracked<'_, T> {
    fn drop(&mut self) {
        if self.written {
            self.changed.send_replace(());
        }
    }
}

/// Every server's lifecycle. One per Core.
pub struct Servers {
    paths: Paths,
    db: SqlitePool,
    /// Each server is the engine instance with its id, which holds its content.
    engine: Arc<Engine>,
    /// See `Config::local_only`.
    local_only: Option<IpAddr>,
    live: Mutex<HashMap<String, Live>>,
    /// Servers held for deletion, which never start again. Only taken while `live` is held.
    deleted: Mutex<HashSet<String>>,
    /// Servers killed while a restart waited for them to stop. The kill wins: they stay off.
    killed: Mutex<HashSet<String>>,
    /// Servers a backup copies without holding them stopped (see [`Servers::copying`]).
    copying: Mutex<HashSet<String>>,
    /// Itself, for the tasks a run starts.
    me: Weak<Servers>,
    /// Servers starting to run and runs ending.
    pub events: broadcast::Sender<Lifecycle>,
    /// What each running server's console said. See `watch`.
    insight: Mutex<HashMap<String, watch::Watched>>,
    /// Servers that crashed too often to start again. Cleared by the next start.
    gave_up: Mutex<HashSet<String>>,
    /// Crash restarts waiting to start: server to the run that crashed and the owner-action
    /// generation it was queued under. See `watch`.
    retries: Mutex<HashMap<String, (String, u64)>>,
    /// How many owner actions each server has seen. Only taken while `live` is held.
    owner_actions: Mutex<HashMap<String, u64>>,
    /// Sent on every change to `live`, `retries` and `copying`. See [`Servers::changes`].
    changed: notify::Sender<()>,
    usage: Mutex<usage::Usage>,
    /// What servers do by themselves, for the activity log.
    recorder: Recorder,
    /// Held while a whitelist or ban list changes. See `players`.
    lists: tokio::sync::Mutex<()>,
    /// Held from picking a new server's port until its instance has it.
    creating: tokio::sync::Mutex<()>,
}

/// A change in which servers run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Lifecycle {
    /// A run started, or Core adopted one.
    Running(String),
    Ended(String),
}

/// A server a backup copies without holding it stopped, until dropped. Stopping or restarting a
/// running one is refused, since its shutdown save would rewrite the world under the copy, and a
/// start waits. A kill still works; it saves nothing.
pub struct Copying {
    servers: Arc<Servers>,
    id: String,
}

impl Drop for Copying {
    fn drop(&mut self) {
        self.servers
            .copying
            .lock()
            .expect("not poisoned")
            .remove(&self.id);
        self.servers.changed.send_replace(());
    }
}

/// The Reactivity key `WatchServers` reads on, besides the engine's instance list.
pub const LIST: &str = "core:servers";

/// How long a new shim may take to start Java.
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// How many console lines a crash keeps.
const CRASH_LINES: usize = 50;

impl Servers {
    /// Adopt every server whose shim still runs, record how the others' runs ended, and start
    /// watching for runs that end and shims that appear.
    pub async fn open(
        paths: Paths,
        db: SqlitePool,
        engine: Arc<Engine>,
        local_only: Option<IpAddr>,
    ) -> Result<Arc<Self>> {
        let recorder = Recorder::new(db.clone());
        let servers = Arc::new_cyclic(|me| Self {
            paths,
            db,
            engine,
            local_only,
            live: Mutex::new(HashMap::new()),
            deleted: Mutex::default(),
            killed: Mutex::default(),
            copying: Mutex::default(),
            me: me.clone(),
            events: broadcast::channel(64).0,
            insight: Mutex::default(),
            gave_up: Mutex::default(),
            retries: Mutex::default(),
            owner_actions: Mutex::default(),
            changed: notify::channel(()).0,
            usage: Mutex::default(),
            recorder,
            lists: tokio::sync::Mutex::default(),
            creating: tokio::sync::Mutex::default(),
        });
        servers.finish_removals().await?;
        servers.scan().await?;
        tokio::spawn(Arc::clone(&servers).watch());
        tokio::spawn(Self::sample_usage(Arc::downgrade(&servers)));
        tokio::spawn(Self::forward_changes(
            Arc::downgrade(&servers),
            servers.changes(),
        ));
        Ok(servers)
    }

    /// Finish the deletions and undo the creates that Core stopped in the middle of. Any other
    /// server without a row stays with its world and backups: only the user deletes those.
    async fn finish_removals(&self) -> Result<()> {
        let removing = server_rows::to_remove(&self.db).await?;
        for id in &removing {
            if shim::is_running(&self.paths, id) {
                warn!(server = %id, "a deleted server still runs: its files go at a later start");
                continue;
            }
            match self.delete_folders(id).await {
                Ok(()) => {
                    info!(server = %id, "removed a deleted server's files")
                }
                Err(error) => {
                    warn!(server = %id, %error, "could not remove a deleted server's files");
                }
            }
        }
        let mut known: HashSet<String> =
            server_rows::ids(&self.db).await?.into_iter().collect();
        known.extend(removing);
        let instances = engine::instance::list(&self.engine)
            .await
            .map_err(|error| color_eyre::eyre::eyre!("{error:#}"))?;
        for instance in instances.into_iter().map(|it| it.instance) {
            if instance.kind.is_server() && !known.contains(&instance.id) {
                warn!(server = %instance.id, "a server has no row, and nobody deleted it: its files stay");
            }
        }
        Ok(())
    }

    fn live(&self) -> Tracked<'_, HashMap<String, Live>> {
        Tracked {
            guard: self.live.lock().expect("not poisoned"),
            changed: &self.changed,
            written: false,
        }
    }

    /// A receiver woken whenever a server gets or loses a shim, moves on in its run, or a crash
    /// restart or a backup's copy starts or ends.
    pub fn changes(&self) -> notify::Receiver<()> {
        self.changed.subscribe()
    }

    /// Something `WatchServers` shows changed beyond a phase, such as a player joining.
    pub fn list_changed(&self) {
        self.engine.pool().reactivity().invalidate([LIST]);
    }

    /// Tells `WatchServers` of every change of phase.
    async fn forward_changes(
        me: Weak<Self>,
        mut changes: notify::Receiver<()>,
    ) {
        while changes.changed().await.is_ok() {
            let Some(servers) = me.upgrade() else { return };
            servers.list_changed();
        }
    }

    /// Wait until `done` holds, looking again on every change [`Servers::changes`] reports.
    pub async fn until(&self, done: impl Fn(&Self) -> bool) {
        let mut changes = self.changes();
        while !done(self) {
            // The sender lives as long as `self`.
            let _ = changes.changed().await;
        }
    }

    pub fn paths(&self) -> &Paths {
        &self.paths
    }

    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    /// Where the server is in its run, or `None` without a shim.
    pub fn phase(&self, id: &str) -> Option<Phase> {
        self.live().get(id).map(|live| live.phase)
    }

    /// Every server with a shim, and where it is in its run.
    pub fn phases(&self) -> HashMap<String, Phase> {
        self.live()
            .iter()
            .map(|(id, live)| (id.clone(), live.phase))
            .collect()
    }

    fn set_phase(&self, id: &str, phase: Phase) {
        if let Some(live) = self.live().get_mut(id) {
            live.phase = phase;
        }
    }

    /// Take over every shim that runs for a server Core does not track, instead of starting a
    /// second copy, and record the end of runs whose shim is gone. Runs at start and every second:
    /// a Core that died right after starting a shim leaves a run whose shim has not taken its lock
    /// yet, and that shim is adopted once it appears.
    async fn scan(&self) -> Result<()> {
        let boot_id = process::boot_id()?;
        for id in shim::running(&self.paths) {
            if self.live().contains_key(&id) {
                continue;
            }
            let Some(phase) = self.identify(&id, &boot_id).await else {
                continue;
            };
            match phase {
                Phase::Running => {
                    info!(server = %id, "adopted a running server")
                }
                _ => warn!(
                    server = %id,
                    "a server runs under a shim this Core cannot use; it is left running"
                ),
            }
            let running = phase == Phase::Running;
            self.live()
                .entry(id.clone())
                .or_insert(Live { phase, child: None });
            if running {
                self.on_running(&id, true);
            }
        }
        // A run younger than START_TIMEOUT may belong to a shim still starting. The cutoff also
        // keeps this from closing a run a start in progress has just recorded.
        let cutoff =
            chrono::Utc::now().timestamp() - START_TIMEOUT.as_secs() as i64;
        for id in server_rows::servers_with_open_runs(&self.db).await? {
            if !self.live().contains_key(&id)
                && !shim::is_running(&self.paths, &id)
            {
                self.finish(&id, cutoff, None).await;
            }
        }
        Ok(())
    }

    /// What the shim holding a server's lock is. A shim is trusted only when its run id, pid,
    /// start time, and boot all match. `None` while it has not written `run.json` yet, which it
    /// does within START_TIMEOUT of its launch; after that it is a shim Core cannot use.
    async fn identify(&self, id: &str, boot_id: &str) -> Option<Phase> {
        match shim::read_versioned::<RunRecord>(&self.paths.run_record(id)) {
            Ok(record)
                if record
                    .is_alive(boot_id, process::start_time(record.pid)) =>
            {
                Some(match Connection::open(&self.paths, id).await {
                    Ok(connection) if connection.run_id == record.run_id => {
                        Phase::Running
                    }
                    Err(ShimError::Incompatible(version)) => {
                        Phase::Unmanaged(Some(version))
                    }
                    _ => Phase::Unmanaged(None),
                })
            }
            Err(ShimError::Incompatible(version)) => {
                Some(Phase::Unmanaged(Some(version)))
            }
            _ if self.launch_is_recent(id) => None,
            _ => Some(Phase::Unmanaged(None)),
        }
    }

    /// Whether `launch.json` was written less than START_TIMEOUT ago, so its shim may still be
    /// starting.
    fn launch_is_recent(&self, id: &str) -> bool {
        std::fs::metadata(self.paths.launch_spec(id))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|written| written.elapsed().ok())
            .is_some_and(|age| age < START_TIMEOUT)
    }

    /// Check every second for shims that exited, record how their runs ended, and adopt shims
    /// that appeared.
    async fn watch(self: Arc<Self>) {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tick.tick().await;
            let ids: Vec<String> = self
                .live()
                .iter()
                .filter(|(_, live)| {
                    !matches!(live.phase, Phase::Starting | Phase::Installing)
                })
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                if shim::is_running(&self.paths, &id) {
                    continue;
                }
                let child =
                    self.live().get_mut(&id).and_then(|live| live.child.take());
                if let Some(mut child) = child {
                    // The shim released its lock as it exited; this returns at once.
                    let _ =
                        tokio::task::spawn_blocking(move || child.wait()).await;
                }
                // Recorded before the server leaves `live`, so a restart waiting on it cannot
                // start the next run first.
                self.finish(&id, i64::MAX, None).await;
                let generation = {
                    let mut live = self.live();
                    live.remove(&id);
                    self.generation(&id)
                };
                self.ended(&id, generation).await;
            }
            if let Err(error) = self.scan().await {
                warn!(%error, "could not look for running servers");
            }
        }
    }

    /// Whether Minecraft wrote a crash report since run `run_id` of a server started.
    async fn crash_reported(&self, id: &str, run_id: &str) -> bool {
        let reported = async {
            let since = server_rows::started_at(&self.db, run_id).await?;
            let folder = self.paths.server(id);
            let found = tokio::task::spawn_blocking(move || {
                crash_report_since(&folder, since)
            });
            Ok::<_, color_eyre::Report>(found.await??)
        };
        reported.await.unwrap_or_else(|error| {
            warn!(server = %id, %error, "could not look for a crash report");
            false
        })
    }

    /// Record the end of every open run of a server whose shim is gone, among those started
    /// before `started_before`, or only run `only`.
    async fn finish(&self, id: &str, started_before: i64, only: Option<&str>) {
        let status: Option<ExitStatus> =
            shim::read_versioned(&self.paths.run_status(id)).ok();
        let runs =
            match server_rows::open_runs(&self.db, id, started_before).await {
                Ok(runs) => runs,
                Err(error) => {
                    warn!(server = %id, %error, "could not read open runs");
                    return;
                }
            };
        for run_id in runs
            .into_iter()
            .filter(|run| only.is_none_or(|only| run == only))
        {
            let status =
                status.as_ref().filter(|status| status.run_id == run_id);
            let (mut outcome, exit_code) = server_rows::outcome(status);
            // Minecraft can exit with 0 after a crash.
            if outcome == Outcome::Stopped
                && status.is_some_and(|status| status.ended_by == EndedBy::Exit)
                && self.crash_reported(id, &run_id).await
            {
                outcome = Outcome::Crashed;
            }
            let last_lines = (outcome == Outcome::Crashed).then(|| {
                let mut lines: Vec<String> =
                    console::tail(&self.paths.console_log(id), CRASH_LINES)
                        .map(|(lines, _)| lines)
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|line| console::for_people(line))
                        .collect();
                lines.extend(status.and_then(|status| status.error.clone()));
                lines.join("\n")
            });
            let ended = Ended {
                at: status.map_or_else(
                    || chrono::Utc::now().timestamp(),
                    |status| status.ended_at,
                ),
                outcome,
                exit_code,
                last_lines,
            };
            info!(server = %id, run = %run_id, ?outcome, ?exit_code, "run ended");
            match server_rows::end_run(&self.db, &run_id, &ended).await {
                Ok(true) if outcome == Outcome::Crashed => {
                    let memory_mb =
                        server_rows::get(&self.db, &self.engine, id)
                            .await
                            .ok()
                            .flatten()
                            .and_then(|server| {
                                u32::try_from(server.memory_mb).ok()
                            });
                    self.recorder.note_at(
                        ended.at,
                        ActionUser::Core {},
                        Some(id),
                        Action::ServerCrashed {
                            exit_code,
                            cause: server_rows::crash_cause(
                                status,
                                ended.last_lines.as_deref().unwrap_or_default(),
                            ),
                            memory_mb,
                        },
                    );
                }
                Ok(_) => {}
                Err(error) => {
                    warn!(server = %id, %error, "could not record the end of a run");
                }
            }
        }
    }

    /// Start a server and wait until its shim runs Java. Replaces a pending crash restart.
    pub async fn start(&self, id: &str) -> Result<(), ServerError> {
        self.start_inner(id, None).await
    }

    /// [`start`](Self::start), or with `crashed`, the crash restart queued for that run, which
    /// does nothing when it was cancelled meanwhile.
    async fn start_inner(
        &self,
        id: &str,
        crashed: Option<&str>,
    ) -> Result<(), ServerError> {
        let server = loop {
            // A server a backup copies starts once the copy is done, as does one whose install ended
            // during a backup. A crash restart also waits for what Core holds the server stopped
            // for, which refuses other starts.
            self.until(|servers| {
                if servers.phase(id) == Some(Phase::Installing) {
                    crashed.is_none()
                } else {
                    !servers.is_copying(id)
                }
            })
            .await;
            let server = server_rows::get(&self.db, &self.engine, id)
                .await?
                .ok_or_else(|| ServerError::NotFound(id.into()))?;
            if self.engine_installing(id) {
                if crashed.is_some() {
                    // An update Core holds the server for came first: wait for how it ends.
                    if self.phase(id) == Some(Phase::Installing) {
                        continue;
                    }
                    self.retries().remove(id);
                }
                return Err(ServerError::Installing);
            }
            let mut live = self.live();
            let installing = live
                .get(id)
                .is_some_and(|live| live.phase == Phase::Installing);
            if installing && crashed.is_some()
                || !installing && self.is_copying(id)
            {
                continue;
            }
            match crashed {
                None => {
                    self.owner_acted_locked(id);
                }
                // Taken under the lock owner actions take, so one that came first wins.
                Some(run) => {
                    let retry = self.retries().remove(id);
                    if retry != Some((run.to_owned(), self.generation(id))) {
                        return Ok(());
                    }
                }
            }
            if installing {
                return Err(ServerError::Installing);
            }
            // The lock also covers a shim this Core does not know, such as one a crashed Core
            // started a moment before it died.
            if live.contains_key(id) || shim::is_running(&self.paths, id) {
                return Err(ServerError::AlreadyRunning);
            }
            if self.deleted.lock().expect("not poisoned").contains(id) {
                return Err(ServerError::NotFound(id.into()));
            }
            live.insert(
                id.into(),
                Live {
                    phase: Phase::Starting,
                    child: None,
                },
            );
            break server;
        };
        let run_id = uuid::Uuid::new_v4().to_string();
        let result = self.launch(&server, &run_id).await;
        match result {
            Ok(()) => {
                self.set_phase(id, Phase::Running);
                info!(server = %id, "started");
                // The caller records an owner's start; a crash restart has no caller.
                if crashed.is_some() {
                    self.recorder.note(
                        ActionUser::CrashRestart {},
                        Some(id),
                        Action::ServerStarted {},
                    );
                }
                self.gave_up.lock().expect("not poisoned").remove(id);
                self.on_running(id, false);
                Ok(())
            }
            // A shim that holds the lock but never answered keeps its server running. The
            // watcher sees it end like any run.
            Err(error) if shim::is_running(&self.paths, id) => {
                self.set_phase(id, Phase::Unmanaged(None));
                Err(error)
            }
            Err(error) => {
                self.start_failed(id, &run_id).await;
                Err(error)
            }
        }
    }

    /// A start that failed with no shim left: record how run `run_id` ended, if it got that
    /// far, let go of the server, and handle a crash as any other. The watcher skips starting
    /// servers, so this is the one place a crash while starting is seen. The end is recorded
    /// while the start still holds the server, and only for this run, so it cannot close a run
    /// a later start recorded.
    async fn start_failed(&self, id: &str, run_id: &str) {
        self.finish(id, i64::MAX, Some(run_id)).await;
        let (child, generation) = {
            let mut live = self.live();
            (
                live.remove(id).and_then(|live| live.child),
                self.generation(id),
            )
        };
        if let Some(mut child) = child {
            let _ = child.try_wait();
        }
        self.after_crash(id, run_id, generation).await;
    }

    /// How the shim this Core started for a server exited, once it has.
    fn reap(
        &self,
        id: &str,
    ) -> std::io::Result<Option<std::process::ExitStatus>> {
        match self.live().get_mut(id).and_then(|live| live.child.as_mut()) {
            Some(child) => child.try_wait(),
            None => Ok(None),
        }
    }

    /// Whether an install works on the server, such as one the engine took up again after Core
    /// restarted, or one that failed and waits for a resume or a cancel.
    pub fn engine_installing(&self, id: &str) -> bool {
        engine::install::installing(&self.engine, id)
    }

    async fn launch(
        &self,
        server: &server_rows::ServerRow,
        run_id: &str,
    ) -> Result<(), ServerError> {
        let id = server.id.as_str();
        if crate::api::eula::accepted_at(&self.db).await?.is_none() {
            return Err(ServerError::Eula);
        }
        let platform =
            platform::platform(&self.engine, id)
                .await
                .map_err(|error| {
                    ServerError::Other(color_eyre::eyre::eyre!("{error:#}"))
                })?;
        // The game starts with a list it cannot read too, and lets nobody in by it.
        if let Err(error) = self.settle_players(id).await {
            tracing::warn!(server = %id, %error, "could not bring the lists of players up to date");
        }
        let launch = launch::prepare(
            &self.paths,
            &self.engine,
            server,
            platform.as_ref(),
            run_id,
            self.local_only,
        )
        .await
        .map_err(|error| {
            match error.downcast::<launch::NotReady>() {
                Ok(not_ready) => ServerError::NotReady(not_ready),
                Err(error) => ServerError::Other(error),
            }
        })?;
        self.open_meta().await?;
        std::fs::create_dir_all(self.paths.run(id))?;
        // What an earlier run left must not be mistaken for this one's.
        for stale in [self.paths.run_record(id), self.paths.run_status(id)] {
            if_present(std::fs::remove_file(stale))?;
        }
        shim::write_json(&self.paths.launch_spec(id), &launch)?;
        server_rows::start_run(
            &self.db,
            id,
            run_id,
            chrono::Utc::now().timestamp(),
        )
        .await?;
        let child = match shim::spawn(&self.paths, id) {
            Ok(child) => child,
            Err(error) => {
                self.finish(id, i64::MAX, Some(run_id)).await;
                return Err(error.into());
            }
        };
        if let Some(live) = self.live().get_mut(id) {
            live.child = Some(child);
        }
        let deadline = Instant::now() + START_TIMEOUT;
        loop {
            // Checked first: a Java that already exited is not a successful start, whatever
            // run.json says.
            if let Some(exit) = self.reap(id)? {
                self.finish(id, i64::MAX, Some(run_id)).await;
                let status: Option<ExitStatus> =
                    shim::read_versioned(&self.paths.run_status(id)).ok();
                let shim_log = std::fs::read_to_string(self.paths.shim_log(id))
                    .unwrap_or_default();
                let reason = status
                    .and_then(|status| status.error)
                    .or_else(|| shim_log.lines().last().map(str::to_owned))
                    .unwrap_or_else(|| format!("the shim exited ({exit})"));
                return Err(ServerError::StartFailed(reason));
            }
            // The shim writes run.json once Java runs, after its socket is open.
            if let Ok(record) =
                shim::read_versioned::<RunRecord>(&self.paths.run_record(id))
                && record.run_id == run_id
            {
                return Ok(());
            }
            if Instant::now() > deadline {
                return Err(ServerError::StartFailed(
                    "the shim did not answer within a minute".into(),
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Send a message to a running server's shim.
    async fn tell(
        &self,
        id: &str,
        message: Message,
    ) -> Result<(), ServerError> {
        match self.phase(id) {
            None => Err(ServerError::NotRunning),
            Some(Phase::Starting) => Err(ServerError::Starting),
            Some(Phase::Installing) => Err(ServerError::Installing),
            Some(Phase::Unmanaged(Some(version))) => {
                Err(ShimError::Incompatible(version).into())
            }
            Some(Phase::Unmanaged(None)) => Err(ServerError::Unmanaged),
            Some(Phase::Running | Phase::Stopping) => {
                Connection::open(&self.paths, id)
                    .await?
                    .send(message)
                    .await?;
                Ok(())
            }
        }
    }

    /// Let Core read every file the server's account wrote in its folder, such as the 0600
    /// `level.dat` Minecraft writes (see `shim::java::share_with_core`). Nothing to do in
    /// development, where servers run as Core's own account.
    pub async fn share_with_core(&self, id: &str) -> Result<(), ServerError> {
        if crate::daemon::install::InstallRecord::load(&self.paths)?.is_none() {
            return Ok(());
        }
        let dir = self.paths.server(id);
        tokio::task::spawn_blocking(move || shim::java::share_with_core(&dir))
            .await
            .map_err(std::io::Error::other)??;
        Ok(())
    }

    /// Let servers read and run the engine's game files in `meta/` (see
    /// `daemon::folders::open_to_servers`). Nothing to do in development.
    async fn open_meta(&self) -> Result<(), ServerError> {
        if crate::daemon::install::InstallRecord::load(&self.paths)?.is_none() {
            return Ok(());
        }
        let meta = self.paths.meta();
        tokio::task::spawn_blocking(move || {
            crate::daemon::folders::open_to_servers(&meta)
        })
        .await
        .map_err(std::io::Error::other)??;
        Ok(())
    }

    /// Take a server for a backup's copy that does not hold it stopped (see [`Copying`]).
    pub fn copying(self: &Arc<Self>, id: &str) -> Copying {
        self.copying
            .lock()
            .expect("not poisoned")
            .insert(id.to_owned());
        Copying {
            servers: Arc::clone(self),
            id: id.to_owned(),
        }
    }

    pub fn is_copying(&self, id: &str) -> bool {
        self.copying.lock().expect("not poisoned").contains(id)
    }

    /// Ask the server to stop. It stops when Java exits, however long that takes. A server
    /// waiting to start again after a crash stays stopped. Refused while a backup copies it.
    pub async fn stop(&self, id: &str) -> Result<(), ServerError> {
        let cancelled = self.owner_acted(id);
        if !cancelled && self.is_copying(id) {
            return Err(ServerError::BackingUp);
        }
        match self.tell(id, Message::Stop).await {
            Err(ServerError::NotRunning | ServerError::Installing)
                if cancelled =>
            {
                return Ok(());
            }
            sent => sent?,
        }
        self.set_phase(id, Phase::Stopping);
        Ok(())
    }

    /// Kill the server's Java now. A server waiting to start again after a crash stays stopped.
    pub async fn kill(&self, id: &str) -> Result<(), ServerError> {
        let cancelled = self.owner_acted(id);
        // Recorded first: a restart waiting on this server checks it the moment the shim exits.
        self.killed.lock().expect("not poisoned").insert(id.into());
        match self.tell(id, Message::Kill).await {
            Ok(()) => Ok(()),
            Err(error) => {
                self.killed.lock().expect("not poisoned").remove(id);
                match error {
                    ServerError::NotRunning | ServerError::Installing
                        if cancelled =>
                    {
                        Ok(())
                    }
                    error => Err(error),
                }
            }
        }
    }

    /// A line for the server's console.
    pub async fn command(
        &self,
        id: &str,
        line: &str,
    ) -> Result<(), ServerError> {
        self.tell(
            id,
            Message::Command {
                line: line.to_owned(),
            },
        )
        .await
    }

    /// Turn autosave off for a backup for at most `seconds`, once the shim confirms it; the shim
    /// turns it back on then if [`Servers::release_saves`] never comes. Returns how long the
    /// shim holds it, timed from before it was asked.
    pub async fn hold_saves(
        &self,
        id: &str,
        seconds: u64,
    ) -> Result<Duration, ServerError> {
        match self.ask(id, Message::HoldSaves { seconds }).await? {
            Message::SavesHeld { seconds } => Ok(Duration::from_secs(seconds)),
            other => Err(unexpected(other)),
        }
    }

    /// Turn autosave back on after [`Servers::hold_saves`], once the shim confirms it.
    pub async fn release_saves(&self, id: &str) -> Result<(), ServerError> {
        match self.ask(id, Message::ReleaseSaves).await? {
            Message::SavesReleased => Ok(()),
            other => Err(unexpected(other)),
        }
    }

    /// Send a running server's shim a message and wait for its answer.
    async fn ask(
        &self,
        id: &str,
        message: Message,
    ) -> Result<Message, ServerError> {
        if self.phase(id) != Some(Phase::Running) {
            return Err(ServerError::NotRunning);
        }
        let mut connection = Connection::open(&self.paths, id).await?;
        connection.send(message).await?;
        Ok(connection.recv(Duration::from_secs(10)).await?)
    }

    /// Wait, at most `timeout`, until no server is starting, stopping, or waiting to start
    /// again after a crash. The updater waits so a restart of Core never lands in the middle of
    /// one.
    pub async fn settle(&self, timeout: Duration) {
        let _ = tokio::time::timeout(
            timeout,
            self.until(|servers| !servers.unsettled()),
        )
        .await;
    }

    fn unsettled(&self) -> bool {
        !self.retries().is_empty()
            || self.live().values().any(|live| {
                matches!(live.phase, Phase::Starting | Phase::Stopping)
            })
    }

    /// Stop the server, wait for its shim to exit, and start it again.
    /// A kill while it waits cancels the start.
    pub async fn restart(&self, id: &str) -> Result<(), ServerError> {
        self.killed.lock().expect("not poisoned").remove(id);
        self.stop(id).await?;
        self.start_once_stopped(id).await
    }

    /// [`restart`](Self::restart) for run `run` only, from `watch`'s numbering. Core's own
    /// restarts are planned for one run: the run is claimed, as stopping, under the lock a new
    /// start needs, so a restart planned for one run never stops the next.
    pub async fn restart_run(
        &self,
        id: &str,
        run: u64,
    ) -> Result<(), ServerError> {
        if self.is_copying(id) {
            return Err(ServerError::BackingUp);
        }
        {
            let mut live = self.live();
            let Some(this) =
                live.get_mut(id).filter(|this| this.phase == Phase::Running)
            else {
                return Ok(());
            };
            if self.run_of(id) != Some(run) {
                return Ok(());
            }
            this.phase = Phase::Stopping;
        }
        self.killed.lock().expect("not poisoned").remove(id);
        if let Err(error) = self.tell(id, Message::Stop).await {
            self.set_phase(id, Phase::Running);
            return Err(error);
        }
        self.start_once_stopped(id).await
    }

    /// Wait for a stopping server's shim to exit, then start it, unless it was killed.
    async fn start_once_stopped(&self, id: &str) -> Result<(), ServerError> {
        self.until(|servers| servers.phase(id).is_none()).await;
        if self.killed.lock().expect("not poisoned").remove(id) {
            return Ok(());
        }
        self.start(id).await
    }

    /// Create an unconfigured server: its engine instance, then its row.
    pub async fn create(
        &self,
        name: &str,
    ) -> Result<server_rows::ServerRow, ServerError> {
        let id = crate::util::new_id();
        // A create that fails removes the files of this id, so there must be none yet.
        for folder in [self.paths.server(&id), self.paths.backups().join(&id)] {
            if folder.try_exists()? {
                return Err(ServerError::Other(color_eyre::eyre::eyre!(
                    "{} is there already, so no new server can use it. Try again",
                    folder.display()
                )));
            }
        }
        server_rows::begin_create(&self.db, &id).await?;
        if let Err(error) = self.create_as(&id, name).await {
            if let Err(error) = self.undo_create(&id).await {
                warn!(server = %id, %error, "could not remove a server that was not created");
            }
            return Err(error);
        }
        // The server is there for everyone now, so failing to read it does not undo it.
        server_rows::get(&self.db, &self.engine, &id)
            .await?
            .ok_or(ServerError::NotFound(id))
    }

    async fn create_as(&self, id: &str, name: &str) -> Result<(), ServerError> {
        // The engine makes the folder; Core then gives it the server account's rights.
        {
            let _creating = self.creating.lock().await;
            let port = server_rows::next_port(&self.engine, |port| {
                server_rows::port_free(port, self.local_only)
            })
            .await?
            .ok_or(ServerError::NoPorts)?;
            platform::create(&self.engine, id, name, port)
                .await
                .map_err(|error| {
                    ServerError::Other(color_eyre::eyre::eyre!("{error:#}"))
                })?;
        }
        crate::daemon::folders::create_server_folder(&self.paths.server(id))?;
        // Bots find an open server within hours, so only the invited get in by default.
        players::invite_only(&self.paths.server(id))?;
        server_rows::create(&self.db, id).await?;
        Ok(())
    }

    async fn undo_create(&self, id: &str) -> Result<(), ServerError> {
        let mut tx = crate::db::write(&self.db).await?;
        server_rows::delete(&mut tx, id).await?;
        tx.commit().await?;
        self.delete_folders(id).await
    }

    /// Hold a stopped server for deletion, so it cannot start while its row and files go. Fails
    /// while it runs. `release` undoes it when the deletion does not happen.
    pub fn hold_for_deletion(&self, id: &str) -> Result<(), ServerError> {
        let live = self.live();
        self.owner_acted_locked(id);
        if live.contains_key(id) || shim::is_running(&self.paths, id) {
            return Err(ServerError::AlreadyRunning);
        }
        self.deleted.lock().expect("not poisoned").insert(id.into());
        Ok(())
    }

    pub fn release(&self, id: &str) {
        let _live = self.live();
        self.deleted.lock().expect("not poisoned").remove(id);
    }

    /// Remove a held server's run files, backups, world and engine instance, once its row is gone.
    /// What cannot go now goes at the next start.
    pub async fn delete_folders(&self, id: &str) -> Result<(), ServerError> {
        for folder in [self.paths.run(id), self.paths.backups().join(id)] {
            // Backups can be gigabytes; tokio removes them on a blocking thread.
            if_present(tokio::fs::remove_dir_all(&folder).await)?;
        }
        engine::instance::remove(&self.engine, id)
            .await
            .map_err(|error| {
                ServerError::Other(color_eyre::eyre::eyre!("{error:#}"))
            })?;
        // A content change that waited for the removal makes the folder again.
        if_present(tokio::fs::remove_dir_all(self.paths.server(id)).await)?;
        server_rows::removed(&self.db, id).await?;
        Ok(())
    }

    /// Hold a stopped server while its content changes: it cannot start, and no second hold is
    /// taken, until the hold drops.
    pub fn hold(self: &Arc<Self>, id: &str) -> Result<Hold, ServerError> {
        let live = self.live();
        // An install is the owner's action: a crash restart waiting to start is cancelled.
        self.owner_acted_locked(id);
        self.hold_locked(live, id)
    }

    /// As [`hold`](Self::hold), for what Core does by itself, such as a backup or a pack update
    /// that waited: a crash restart waits for it.
    pub fn hold_for_core(
        self: &Arc<Self>,
        id: &str,
    ) -> Result<Hold, ServerError> {
        self.hold_locked(self.live(), id)
    }

    fn hold_locked(
        self: &Arc<Self>,
        mut live: Tracked<'_, HashMap<String, Live>>,
        id: &str,
    ) -> Result<Hold, ServerError> {
        match live.get(id).map(|live| live.phase) {
            Some(Phase::Installing) => return Err(ServerError::Installing),
            Some(_) => return Err(ServerError::AlreadyRunning),
            None if shim::is_running(&self.paths, id) => {
                return Err(ServerError::AlreadyRunning);
            }
            None => {}
        }
        if self.deleted.lock().expect("not poisoned").contains(id) {
            return Err(ServerError::NotFound(id.into()));
        }
        live.insert(
            id.into(),
            Live {
                phase: Phase::Installing,
                child: None,
            },
        );
        Ok(Hold {
            servers: Arc::clone(self),
            id: id.into(),
        })
    }
}

#[cfg(test)]
impl Servers {
    /// A Core's servers in `paths`, on loopback, with an engine of their own.
    pub async fn open_for_test(paths: Paths, db: SqlitePool) -> Arc<Self> {
        std::fs::create_dir_all(paths.database().parent().unwrap()).unwrap();
        let sql = crate::db::open(&paths.database()).await.unwrap();
        let engine = crate::daemon::start_engine(&paths, None, sql)
            .await
            .unwrap();
        Self::open(
            paths,
            db,
            engine,
            Some(std::net::Ipv4Addr::LOCALHOST.into()),
        )
        .await
        .unwrap()
    }
}

/// A server held for an install. See [`Servers::hold`].
pub struct Hold {
    servers: Arc<Servers>,
    id: String,
}

impl Hold {
    pub fn id(&self) -> &str {
        &self.id
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        let mut live = self.servers.live();
        if live
            .get(&self.id)
            .is_some_and(|live| live.phase == Phase::Installing)
        {
            live.remove(&self.id);
        }
    }
}

/// Whether the server in `folder` has a crash report written at `since` or later, in Unix seconds.
fn crash_report_since(folder: &Path, since: i64) -> io::Result<bool> {
    let reports = Folder::open(folder)
        .and_then(|folder| folder.open_dir(Some("crash-reports")));
    let reports = match reports {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(false);
        }
        reports => reports?,
    };
    let since = UNIX_EPOCH + Duration::from_secs(since.unsigned_abs());
    // A file that cannot be read, such as one just removed, must not hide the others.
    Ok(reports.entries()?.flatten().any(|entry| {
        entry.file_name().to_string_lossy().starts_with("crash-")
            && entry.metadata().is_ok_and(|metadata| {
                metadata.is_file()
                    && metadata
                        .modified()
                        .is_ok_and(|written| written.into_std() >= since)
            })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use engine::state::{ClientConfig, InstanceKind, InstanceLink, ModLoader};

    pub(super) async fn servers() -> (tempfile::TempDir, Arc<Servers>) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        crate::daemon::folders::create(&paths, None).unwrap();
        let servers = Servers::open_for_test(paths, db::memory().await).await;
        (dir, servers)
    }

    #[tokio::test]
    async fn a_change_of_phase_wakes_its_waiters_and_a_read_does_not() {
        let (_dir, servers) = servers().await;
        let id = servers.create("A").await.unwrap().id;
        let mut changes = servers.changes();
        let hold = servers.hold(&id).unwrap();
        assert!(changes.has_changed().unwrap());
        changes.mark_unchanged();
        servers.phases();
        assert_eq!(servers.phase(&id), Some(Phase::Installing));
        assert!(!changes.has_changed().unwrap());

        let waiter = tokio::spawn({
            let (servers, id) = (Arc::clone(&servers), id.clone());
            async move {
                servers.until(|servers| servers.phase(&id).is_none()).await
            }
        });
        drop(hold);
        tokio::time::timeout(Duration::from_secs(10), waiter)
            .await
            .unwrap()
            .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_planted_in_a_server_folder_is_not_followed() {
        use std::os::unix::fs::PermissionsExt;

        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap();
        platform::set(
            &servers.engine,
            &server.id,
            &platform::Platform {
                loader: engine::state::ModLoader::Vanilla,
                game_version: "1.21.1".into(),
                loader_version: None,
            },
        )
        .await
        .unwrap();
        crate::api::eula::accept(&servers.db).await.unwrap();
        // A mod points `tmp` at a store it may only read.
        let store = servers.paths().meta();
        std::fs::set_permissions(
            &store,
            std::fs::Permissions::from_mode(0o750),
        )
        .unwrap();
        std::os::unix::fs::symlink(
            &store,
            servers.paths().server(&server.id).join("tmp"),
        )
        .unwrap();

        let error = servers.start(&server.id).await.unwrap_err();
        assert!(
            error.to_string().contains("is a link or not a folder"),
            "{error}"
        );
        let mode = std::fs::metadata(&store).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o750);
        assert_eq!(servers.phase(&server.id), None);
    }

    #[tokio::test]
    async fn a_server_held_for_deletion_never_starts() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap();
        servers.hold_for_deletion(&server.id).unwrap();
        assert!(matches!(
            servers.start(&server.id).await,
            Err(ServerError::NotFound(_))
        ));
        servers.release(&server.id);
        assert!(!matches!(
            servers.start(&server.id).await,
            Err(ServerError::NotFound(_))
        ));
    }

    #[tokio::test]
    async fn only_what_the_user_deleted_or_never_got_goes_at_start() {
        let (_dir, servers) = servers().await;
        let kept = servers.create("Kept").await.unwrap();
        let deleted = servers.create("Deleted").await.unwrap();
        let mut connection = servers.db.acquire().await.unwrap();
        server_rows::delete(&mut connection, &deleted.id)
            .await
            .unwrap();
        drop(connection);
        let unfinished = crate::util::new_id();
        server_rows::begin_create(&servers.db, &unfinished)
            .await
            .unwrap();
        platform::create(&servers.engine, &unfinished, "Unfinished", 25599)
            .await
            .unwrap();
        // A bug lost this one's row.
        let lost = servers.create("Lost").await.unwrap();
        sqlx::query("DELETE FROM servers WHERE id = ?")
            .bind(&lost.id)
            .execute(&servers.db)
            .await
            .unwrap();
        let backups = servers.paths.backups().join(&lost.id);
        std::fs::create_dir_all(&backups).unwrap();
        // A player's instance, in a folder named as a server's would be.
        engine::instance::create(
            &servers.engine,
            InstanceKind::Client(ClientConfig {}),
            "Survival".to_owned(),
            String::new(),
            ModLoader::Vanilla,
            None,
            None,
            None,
            InstanceLink::Unmanaged,
            Some("local:survival".to_owned()),
            Some("a1b2c3d4".to_owned()),
        )
        .await
        .unwrap();
        // The last is a folder no instance has, such as a world whose rows were rolled back.
        let worlds = [lost.id.as_str(), "a1b2c3d4", "z9y8x7w6"]
            .map(|folder| servers.paths.server(folder).join("world"));
        for world in &worlds {
            std::fs::create_dir_all(world).unwrap();
        }

        let servers = Servers::open(
            servers.paths.clone(),
            servers.db.clone(),
            Arc::clone(&servers.engine),
            None,
        )
        .await
        .unwrap();
        let instance = |id: String| {
            let engine = Arc::clone(&servers.engine);
            async move { engine::instance::get(&engine, &id).await.unwrap() }
        };
        for id in [deleted.id, unfinished] {
            assert!(instance(id.clone()).await.is_none());
            assert!(!servers.paths.server(&id).exists());
        }
        assert!(
            server_rows::to_remove(&servers.db)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(instance(lost.id.clone()).await.is_some());
        assert!(backups.exists());
        assert!(instance("local:survival".to_owned()).await.is_some());
        for world in &worlds {
            assert!(world.exists(), "{} is gone", world.display());
        }
        assert!(instance(kept.id.clone()).await.is_some());
        assert!(servers.paths.server(&kept.id).exists());
    }

    #[tokio::test]
    async fn a_shim_started_by_a_core_that_died_is_adopted_when_it_appears() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        crate::daemon::folders::create(&paths, None).unwrap();
        let db = db::memory().await;
        server_rows::create(&db, "a").await.unwrap();
        let server = "a";
        // The dead Core recorded the run and wrote the launch; its shim has not started yet.
        let now = chrono::Utc::now().timestamp();
        server_rows::start_run(&db, server, "late", now)
            .await
            .unwrap();
        std::fs::create_dir_all(paths.run(server)).unwrap();
        shim::write_json(
            &paths.launch_spec(server),
            &shim::Launch {
                v: shim::PROTOCOL,
                run_id: "late".into(),
                java: "java".into(),
                args: Vec::new(),
                dir: paths.server(server),
                memory_limit_mb: 1024,
            },
        )
        .unwrap();

        let servers = Servers::open_for_test(paths.clone(), db.clone()).await;
        platform::create(&servers.engine, server, "A", 25565)
            .await
            .unwrap();
        assert_eq!(servers.phase(server), None);
        assert_eq!(
            server_rows::open_runs(&db, server, i64::MAX).await.unwrap(),
            ["late"]
        );

        // The shim takes its lock and records itself, as this test process.
        let _lock = shim::try_lock(&paths, server).unwrap().unwrap();
        let pid = std::process::id();
        shim::write_json(
            &paths.run_record(server),
            &RunRecord {
                v: shim::PROTOCOL,
                run_id: "late".into(),
                pid,
                start_time: process::start_time(pid).unwrap(),
                boot_id: process::boot_id().unwrap(),
                java_pid: pid,
            },
        )
        .unwrap();
        servers
            .until(|servers| servers.phase(server).is_some())
            .await;
        assert!(matches!(
            servers.start(server).await,
            Err(ServerError::AlreadyRunning)
        ));
        assert_eq!(
            server_rows::open_runs(&db, server, i64::MAX).await.unwrap(),
            ["late"]
        );
    }

    #[tokio::test]
    async fn a_held_lock_means_running_and_no_second_start() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap();
        let _shim = shim::try_lock(servers.paths(), &server.id)
            .unwrap()
            .unwrap();
        assert!(matches!(
            servers.start(&server.id).await,
            Err(ServerError::AlreadyRunning)
        ));
    }

    #[tokio::test]
    async fn a_server_a_hot_backup_copies_cannot_be_stopped_or_restarted() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap();
        let copying = servers.copying(&server.id);
        assert!(matches!(
            servers.stop(&server.id).await,
            Err(ServerError::BackingUp)
        ));
        assert!(matches!(
            servers.restart(&server.id).await,
            Err(ServerError::BackingUp)
        ));
        // Core's own planned restarts too.
        assert!(matches!(
            servers.restart_run(&server.id, 1).await,
            Err(ServerError::BackingUp)
        ));
        drop(copying);
        assert!(matches!(
            servers.stop(&server.id).await,
            Err(ServerError::NotRunning)
        ));
    }

    #[tokio::test]
    async fn a_shim_of_an_older_protocol_is_left_running() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        let db = db::memory().await;
        server_rows::create(&db, "a").await.unwrap();
        let server = "a";
        let _shim = shim::try_lock(&paths, server).unwrap().unwrap();
        std::fs::write(
            paths.run_record(server),
            r#"{"v":1,"run_id":"older","pid":1}"#,
        )
        .unwrap();

        let servers = Servers::open_for_test(paths, db).await;
        platform::create(&servers.engine, server, "A", 25565)
            .await
            .unwrap();
        assert_eq!(servers.phase(server), Some(Phase::Unmanaged(Some(1))));
        assert!(matches!(
            servers.stop(server).await,
            Err(ServerError::Shim(ShimError::Incompatible(1)))
        ));
        assert!(matches!(
            servers.start(server).await,
            Err(ServerError::AlreadyRunning)
        ));
    }

    #[tokio::test]
    async fn runs_left_open_by_a_dead_shim_are_recorded_on_start() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        let db = db::memory().await;
        server_rows::create(&db, "a").await.unwrap();
        let server = "a";
        server_rows::start_run(&db, server, "killed", 1)
            .await
            .unwrap();
        server_rows::start_run(&db, server, "vanished", 2)
            .await
            .unwrap();
        std::fs::create_dir_all(paths.run(server)).unwrap();
        std::fs::write(paths.console_log(server), "booting\nboom\n").unwrap();
        shim::write_json(
            &paths.run_status(server),
            &ExitStatus {
                v: shim::PROTOCOL,
                run_id: "killed".into(),
                exit_code: Some(1),
                ended_at: 5,
                ended_by: shim::EndedBy::Kill,
                error: None,
            },
        )
        .unwrap();

        let servers = Servers::open_for_test(paths, db.clone()).await;
        assert_eq!(servers.phase(server), None);
        servers.recorder.flush().await;
        let events = crate::access::activity::events(
            &db,
            &crate::access::activity::EventLogQuery {
                from: None,
                to: None,
                server_id: None,
                problems_only: None,
                limit: None,
                order: None,
                cursor: None,
                after: None,
            },
        )
        .await
        .unwrap()
        .entries;
        assert!(
            matches!(
                &events[..],
                [entry] if matches!(entry.action, Action::ServerCrashed { exit_code: None, .. })
                    && matches!(entry.actor, ActionUser::Core {})
                    && entry.server_id.as_ref().is_some_and(|id| id == server)
            ),
            "only the crash is an event: {events:?}"
        );
        let runs: Vec<(String, Outcome, Option<String>)> = sqlx::query_as(
            "SELECT id, outcome, last_lines FROM runs ORDER BY started_at",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(
            runs,
            [
                ("killed".into(), Outcome::Killed, None),
                (
                    "vanished".into(),
                    Outcome::Crashed,
                    Some("booting\nboom".into())
                ),
            ]
        );
    }

    #[tokio::test]
    async fn a_clean_exit_after_a_crash_report_is_a_crash() {
        let (_dir, servers) = servers().await;
        let id = servers.create("A").await.unwrap().id;
        // The watcher leaves runs this new alone.
        let now = chrono::Utc::now().timestamp();
        let reports = servers.paths().server(&id).join("crash-reports");
        std::fs::create_dir_all(&reports).unwrap();
        std::fs::File::create(reports.join("crash-server.txt"))
            .unwrap()
            .set_modified(
                UNIX_EPOCH + Duration::from_secs(now.unsigned_abs() + 10),
            )
            .unwrap();
        std::fs::create_dir_all(servers.paths().run(&id)).unwrap();

        for (run, started_at, ended_by, outcome) in [
            ("crashed", now, EndedBy::Exit, Outcome::Crashed),
            ("asked to stop", now, EndedBy::Stop, Outcome::Stopped),
            // The report is an earlier run's.
            ("stopped in game", now + 20, EndedBy::Exit, Outcome::Stopped),
        ] {
            shim::write_json(
                &servers.paths().run_status(&id),
                &ExitStatus {
                    v: shim::PROTOCOL,
                    run_id: run.into(),
                    exit_code: Some(0),
                    ended_at: now + 30,
                    ended_by,
                    error: None,
                },
            )
            .unwrap();
            server_rows::start_run(&servers.db, &id, run, started_at)
                .await
                .unwrap();
            servers.finish(&id, i64::MAX, None).await;
            assert_eq!(
                server_rows::run_outcome(&servers.db, run).await.unwrap(),
                Some(outcome),
                "{run}"
            );
        }
    }
}
