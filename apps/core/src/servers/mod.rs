//! Server records, lifecycle and restarts.
//!
//! copal-run starts Java, talks to it and finds it again, and Java outlives Core. [`Servers`] keeps
//! track of which servers run, takes over those that run already when Core starts, and records how
//! every run ended. While a server runs, Core asks it who is online and whether it is frozen (see
//! `watch`), restarts it after a crash, and tells [`Servers::events`] subscribers, such as port
//! forwarding. Every change to where servers are in their runs wakes [`Servers::changes`]
//! receivers, so power is announced and waited on without polling.

pub mod java;
pub mod launch;
pub mod memory;
pub mod platform;
mod player_files;
pub mod players;
pub mod properties;
pub mod restarts;
pub mod server_rows;
pub mod usage;
mod watch;

pub use watch::{Insight, RESUMES_WITHIN};

use std::{
    collections::{HashMap, HashSet},
    io,
    net::IpAddr,
    ops::{Deref, DerefMut},
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::{Duration, Instant, UNIX_EPOCH},
};

use color_eyre::eyre::Result;
rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use copal_run::{End, FindError, Output, RemoteError, Server, State};
use engine::{Engine, ServerRuns, access::BoxFuture};
use sqlx::SqlitePool;
use tokio::sync::{broadcast, watch as notify};
use tracing::{info, warn};

use self::{
    java::RunAs,
    server_rows::{Ended, Outcome},
};
use crate::{
    access::{activity::Recorder, now},
    daemon::paths::Paths,
    util::if_present,
};

/// Where a server is in its run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// Core gets everything ready for Java.
    Starting,
    /// Java runs. Its world may still be loading.
    Running,
    /// Core sent `stop` and waits, with no time limit, for Java to exit.
    Stopping,
    /// Held while its loader or pack installs (see [`Hold`]). It cannot start until that ends.
    Installing,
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
    Minecraft(#[from] RemoteError),
    #[error(transparent)]
    Other(#[from] color_eyre::Report),
}

impl From<sqlx::Error> for ServerError {
    fn from(error: sqlx::Error) -> Self {
        Self::Other(error.into())
    }
}

impl From<FindError> for ServerError {
    fn from(error: FindError) -> Self {
        Self::Other(error.into())
    }
}

impl From<std::io::Error> for ServerError {
    fn from(error: std::io::Error) -> Self {
        Self::Other(error.into())
    }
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

/// Why Core starts a server by itself.
#[derive(Debug, Clone, Copy)]
enum Again<'a> {
    /// This run crashed, and [`Servers::retries`] still has it.
    Crashed(&'a str),
    /// Its update is over, and `follows` says that it starts again.
    Updated,
}

/// Every server's lifecycle. One per Core.
pub struct Servers {
    paths: Paths,
    db: SqlitePool,
    /// Each server is the engine instance with its id, which holds its content.
    engine: Arc<Engine>,
    /// See `Config::local_only`.
    local_only: Option<IpAddr>,
    live: Mutex<HashMap<String, Phase>>,
    /// Servers held for deletion, which never start again. Only taken while `live` is held.
    deleted: Mutex<HashSet<String>>,
    /// Why a held server cannot start, where it is not an install. See [`Hold::because`].
    held_because: Mutex<HashMap<String, String>>,
    /// Servers killed since they started.
    killed: Mutex<HashSet<String>>,
    /// Servers to start again once they stopped. A stop or a kill takes one out.
    restarting: Mutex<HashSet<String>>,
    /// Servers a backup copies without holding them stopped (see [`Servers::copying`]).
    copying: Mutex<HashSet<String>>,
    /// Itself, for the tasks a run starts.
    me: Weak<Servers>,
    /// Servers starting to run and runs ending.
    pub events: broadcast::Sender<Lifecycle>,
    /// What Core knows about each running server. See `watch`.
    insight: Mutex<HashMap<String, watch::Watched>>,
    /// Servers that crashed too often to start again. Cleared by the next start.
    gave_up: Mutex<HashSet<String>>,
    /// Crash restarts waiting to start: server to the run that crashed and the owner-action
    /// generation it was queued under. See `watch`.
    retries: Mutex<HashMap<String, (String, u64)>>,
    /// How many owner actions each server has seen. Only taken while `live` is held.
    owner_actions: Mutex<HashMap<String, u64>>,
    /// How often the owner stopped or killed each server.
    owner_stops: Mutex<HashMap<String, u64>>,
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

/// How long Java may take to load before it can be asked to stop.
const REACHABLE_WITHIN: Duration = Duration::from_secs(20);

/// How many console lines a crash keeps.
const CRASH_LINES: usize = 50;

impl Servers {
    /// Take over every server that still runs, and record how the others' runs ended.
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
            held_because: Mutex::default(),
            killed: Mutex::default(),
            restarting: Mutex::default(),
            copying: Mutex::default(),
            me: me.clone(),
            events: broadcast::channel(64).0,
            insight: Mutex::default(),
            gave_up: Mutex::default(),
            retries: Mutex::default(),
            owner_actions: Mutex::default(),
            owner_stops: Mutex::default(),
            changed: notify::channel(()).0,
            usage: Mutex::default(),
            recorder,
            lists: tokio::sync::Mutex::default(),
            creating: tokio::sync::Mutex::default(),
        });
        servers.finish_removals().await?;
        servers.take_over().await?;
        let runs: Weak<dyn ServerRuns> = Arc::<Self>::downgrade(&servers);
        servers.engine.set_server_runs(runs);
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
            match Server::find(&self.paths.minecraft(id)).await {
                Ok(None) => {}
                Ok(Some(_)) => {
                    warn!(server = %id, "a deleted server still runs: its files go at a later start");
                    continue;
                }
                Err(error) => {
                    warn!(server = %id, %error, "could not tell whether a deleted server runs");
                    continue;
                }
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

    fn live(&self) -> Tracked<'_, HashMap<String, Phase>> {
        Tracked {
            guard: self.live.lock().expect("not poisoned"),
            changed: &self.changed,
            written: false,
        }
    }

    /// A receiver woken whenever a server moves on in its run, or a crash restart or a backup's
    /// copy starts or ends.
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

    /// Where the server is in its run, or `None` while it is off.
    pub fn phase(&self, id: &str) -> Option<Phase> {
        self.live().get(id).copied()
    }

    /// Why a held server cannot start, where someone has to do something first.
    pub fn held_because(&self, id: &str) -> Option<String> {
        self.held_because
            .lock()
            .expect("not poisoned")
            .get(id)
            .cloned()
    }

    fn set_phase(&self, id: &str, phase: Phase) {
        if let Some(this) = self.live().get_mut(id) {
            *this = phase;
        }
    }

    /// Take over every server that runs since before this Core started, instead of starting a second
    /// copy, record how the runs ended that are over, and queue the crash restarts an earlier Core
    /// never got to.
    async fn take_over(&self) -> Result<()> {
        for id in server_rows::ids(&self.db).await? {
            match Server::find(&self.paths.minecraft(&id)).await {
                Ok(found) => self.found(&id, found).await?,
                // One server must not keep Core from starting. It counts as running, or a restore
                // could replace a world in use.
                Err(error) => {
                    warn!(server = %id, %error, "could not tell whether the server runs");
                    self.live().insert(id.clone(), Phase::Running);
                    self.watch(&id, None, false);
                    if let Some(me) = self.me.upgrade() {
                        tokio::spawn(me.look_again(id));
                    }
                }
            }
        }
        Ok(())
    }

    /// Whether the server runs since before this Core started: take it over, or record how it ended.
    async fn found(&self, id: &str, server: Option<Server>) -> Result<()> {
        let open = server_rows::open_runs(&self.db, id).await?;
        if let Some(server) = server {
            info!(server = %id, "took over a running server");
            let run_id = match open.into_iter().next_back() {
                Some(run_id) => run_id,
                // A rollback of Core put back a database from before this run.
                None => {
                    let run_id = uuid::Uuid::new_v4().to_string();
                    server_rows::start_run(&self.db, id, &run_id, now())
                        .await?;
                    run_id
                }
            };
            self.live().insert(id.to_owned(), Phase::Running);
            self.on_running(id, run_id, server, true);
            return Ok(());
        }
        for run_id in open {
            // Without a run it did not get as far as starting Java.
            let end = Server::ended(&self.paths.minecraft(id))
                .await
                .ok()
                .flatten()
                .unwrap_or(End::NeverReady { report: None });
            let at = last_printed(&self.paths, id).unwrap_or_else(now);
            self.finish(id, &run_id, &end, at, None).await;
        }
        self.resume_crash_restart(id).await;
        Ok(())
    }

    /// Record how run `run_id` of a server ended, at unix seconds `at`. `error` is why Java could
    /// not start.
    async fn finish(
        &self,
        id: &str,
        run_id: &str,
        end: &End,
        at: i64,
        error: Option<String>,
    ) {
        let killed = self.killed.lock().expect("not poisoned").contains(id);
        let stopping = self.phase(id) == Some(Phase::Stopping);
        let (outcome, cause) = server_rows::outcome(end, killed, stopping);
        let last_lines = if outcome == Outcome::Crashed {
            let mut lines = last_lines(&self.paths, id).await;
            lines.extend(error);
            Some(lines.join("\n"))
        } else {
            None
        };
        let ended = Ended {
            at,
            outcome,
            last_lines,
        };
        info!(server = %id, run = %run_id, ?end, ?outcome, "run ended");
        match server_rows::end_run(&self.db, run_id, &ended).await {
            Ok(true) if outcome == Outcome::Crashed => {
                let memory_mb = server_rows::get(&self.db, &self.engine, id)
                    .await
                    .ok()
                    .flatten()
                    .and_then(|server| u32::try_from(server.memory_mb).ok());
                self.recorder.note_at(
                    at,
                    ActionUser::Core {},
                    Some(id),
                    Action::ServerCrashed { cause, memory_mb },
                );
            }
            Ok(_) => {}
            Err(error) => {
                warn!(server = %id, %error, "could not record the end of a run");
            }
        }
    }

    /// Start a server and wait until its Java runs. Replaces a pending crash restart.
    pub async fn start(&self, id: &str) -> Result<(), ServerError> {
        self.start_inner(id, None).await
    }

    /// Start a server again that was stopped for an update, unless a stop or a kill came since.
    pub async fn start_after_update(
        &self,
        id: &str,
    ) -> Result<(), ServerError> {
        self.start_inner(id, Some(Again::Updated)).await
    }

    async fn starts_after(&self, id: &str) -> sqlx::Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM follows WHERE server_id = ? AND start_after)",
        )
        .bind(id)
        .fetch_one(&self.db)
        .await
    }

    pub(crate) fn owner_stops(&self, id: &str) -> u64 {
        let stops = self.owner_stops.lock().expect("not poisoned");
        stops.get(id).copied().unwrap_or(0)
    }

    /// Counted before `start_after` is cleared, so what sets that sees one of the two.
    fn owner_stopped(&self, id: &str) {
        let mut stops = self.owner_stops.lock().expect("not poisoned");
        *stops.entry(id.into()).or_default() += 1;
    }

    /// Whether the server was to start again after its update, which it no longer is.
    pub(crate) async fn take_start_after(
        &self,
        id: &str,
    ) -> sqlx::Result<bool> {
        let taken = sqlx::query(
            "UPDATE follows SET start_after = 0 WHERE server_id = ? AND start_after",
        )
        .bind(id)
        .execute(&self.db)
        .await?;
        Ok(taken.rows_affected() > 0)
    }

    /// [`start`](Self::start), or with `again`, one by Core itself, which does nothing when it was
    /// cancelled meanwhile.
    async fn start_inner(
        &self,
        id: &str,
        again: Option<Again<'_>>,
    ) -> Result<(), ServerError> {
        let server = loop {
            let updated = matches!(again, Some(Again::Updated));
            // Read first: a stop clears the row and then counts, so one of the two shows it.
            let generation = self.generation(id);
            if updated && !self.starts_after(id).await? {
                return Ok(());
            }
            // A server a backup copies starts once the copy is done, as does one whose install ended
            // during a backup. One by Core also waits for what Core holds the server stopped for,
            // which refuses other starts.
            self.until(|servers| {
                if servers.phase(id) == Some(Phase::Installing) {
                    again.is_none()
                } else {
                    !servers.is_copying(id)
                }
            })
            .await;
            let server = server_rows::get(&self.db, &self.engine, id)
                .await?
                .ok_or_else(|| ServerError::NotFound(id.into()))?;
            // In a block of its own, as the lock must not be held over a wait.
            {
                let mut live = self.live();
                let installing = live.get(id) == Some(&Phase::Installing);
                if installing && again.is_some()
                    || !installing && self.is_copying(id)
                {
                    continue;
                }
                // Under the lock that an install is listed under (see `ServerRuns`), so none begins
                // between this and `Starting`.
                if !self.engine_installing(id) {
                    // Under the lock owner actions take, so one that came first wins.
                    match again {
                        None => {
                            self.owner_acted_locked(id);
                        }
                        Some(Again::Crashed(run)) => {
                            let retry = self.take_retry(id);
                            if retry
                                != Some((run.to_owned(), self.generation(id)))
                            {
                                return Ok(());
                            }
                        }
                        Some(Again::Updated) => {
                            if self.generation(id) != generation {
                                continue;
                            }
                            self.take_retry(id);
                        }
                    }
                    if installing {
                        return Err(self.held_because(id).map_or(
                            ServerError::Installing,
                            ServerError::StartFailed,
                        ));
                    }
                    if live.contains_key(id) {
                        return Err(ServerError::AlreadyRunning);
                    }
                    if self.deleted.lock().expect("not poisoned").contains(id) {
                        return Err(ServerError::NotFound(id.into()));
                    }
                    live.insert(id.into(), Phase::Starting);
                    self.killed.lock().expect("not poisoned").remove(id);
                    break server;
                }
            }
            if again.is_some() {
                // An update came first: wait for how it ends. One that an earlier Core began does
                // not hold the server.
                engine::install::idle(&self.engine, id).await;
                if self.phase(id) == Some(Phase::Installing)
                    || !self.engine_installing(id)
                {
                    continue;
                }
                self.take_retry(id);
                if updated {
                    self.take_start_after(id).await?;
                }
            }
            return Err(ServerError::Installing);
        };
        // Not before, so a Core that stops while the start waits still knows of it. An update pushed
        // in this very moment is applied once the server stops, but does not start it again.
        if let Err(error) = self.take_start_after(id).await {
            warn!(server = %id, %error, "could not record that the server starts");
        }
        let run_id = uuid::Uuid::new_v4().to_string();
        match self.launch(&server, &run_id).await {
            Ok(java) => {
                self.on_running(id, run_id, java, false);
                self.set_phase(id, Phase::Running);
                info!(server = %id, "started");
                // The caller records an owner's start; a crash restart has no caller.
                if matches!(again, Some(Again::Crashed(_))) {
                    self.recorder.note(
                        ActionUser::CrashRestart {},
                        Some(id),
                        Action::ServerStarted {},
                    );
                }
                self.gave_up.lock().expect("not poisoned").remove(id);
                Ok(())
            }
            Err(error) => {
                self.start_failed(id, &run_id, &error).await;
                Err(error)
            }
        }
    }

    /// A start that failed: record how run `run_id` ended, if it got that far, let go of the
    /// server, and handle a crash as any other. The end is recorded while the start still holds
    /// the server.
    async fn start_failed(&self, id: &str, run_id: &str, error: &ServerError) {
        let end = End::NeverReady { report: None };
        self.finish(id, run_id, &end, now(), Some(error.to_string()))
            .await;
        let generation = {
            self.live().remove(id);
            self.generation(id)
        };
        self.after_crash(id, run_id, generation).await;
    }

    /// Whether an install or a repair works on the server, such as an install the engine took up
    /// again after Core restarted, or one that failed and waits for a resume or a cancel.
    pub fn engine_installing(&self, id: &str) -> bool {
        engine::install::installing(&self.engine, id)
    }

    async fn launch(
        &self,
        server: &server_rows::ServerRow,
        run_id: &str,
    ) -> Result<Server, ServerError> {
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
        let run_as = RunAs::load(&self.paths)?;
        let run_folder = self.paths.minecraft(id);
        // Its console is still being written.
        if Server::find(&run_folder).await?.is_some() {
            return Err(ServerError::AlreadyRunning);
        }
        // What an earlier run printed must not be mistaken for why this one fails.
        if_present(std::fs::remove_file(Output::file(&run_folder)))?;
        server_rows::start_run(&self.db, id, run_id, now()).await?;
        match java::start(launch, &run_folder, run_as).await {
            Ok(java) => Ok(java),
            Err(error) => {
                let said = last_lines(&self.paths, id).await.pop();
                Err(ServerError::StartFailed(match said {
                    Some(said) => format!("{said} ({error})"),
                    None => error.to_string(),
                }))
            }
        }
    }

    /// The running server. All of Core asks it over one connection.
    pub fn minecraft(&self, id: &str) -> Result<Arc<Server>, ServerError> {
        match self.phase(id) {
            None => Err(ServerError::NotRunning),
            Some(Phase::Starting) => Err(ServerError::Starting),
            Some(Phase::Installing) => Err(ServerError::Installing),
            Some(Phase::Running | Phase::Stopping) => {
                Ok(self.java(id).ok_or(RemoteError::Unreachable)?)
            }
        }
    }

    /// Ask a running server to save and stop. It finishes loading its world first.
    async fn ask_to_stop(&self, java: &Server) -> Result<(), ServerError> {
        let deadline = Instant::now() + REACHABLE_WITHIN;
        let mut maybe_heard = false;
        loop {
            // Asked twice, a Minecraft before 1.8 could be cut off in its last save.
            let asked = match java.state().await {
                Ok(State::Stopping) => return Ok(()),
                Ok(_) => {
                    let asked = java.stop().await;
                    maybe_heard |= matches!(
                        asked,
                        Err(RemoteError::TimedOut | RemoteError::Disconnected)
                    );
                    asked
                }
                Err(error) => Err(error),
            };
            match asked {
                Err(_) if !java::may_run(java) => return Ok(()),
                // It has only just started, or stands still for a moment.
                Err(
                    RemoteError::Unreachable
                    | RemoteError::TimedOut
                    | RemoteError::Disconnected,
                ) if Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                // It stops once it goes on.
                Err(_) if maybe_heard => return Ok(()),
                asked => return Ok(asked?),
            }
        }
    }

    /// Let Core read every file the server's account wrote in its folder, such as the 0600
    /// `level.dat` Minecraft writes (see `java::share_with_core`). Nothing to do in
    /// development, where servers run as Core's own account. Blocks.
    pub fn share_with_core(&self, id: &str) -> Result<(), ServerError> {
        if crate::daemon::install::InstallRecord::load(&self.paths)?.is_some() {
            java::share_with_core(&self.paths.server(id))?;
        }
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
    /// waiting to start again after a crash, an update or for a restart stays stopped. Refused
    /// while a backup copies it.
    pub async fn stop(&self, id: &str) -> Result<(), ServerError> {
        self.restarting().remove(id);
        self.owner_stopped(id);
        let update = self.take_start_after(id).await;
        let stopped = self.stop_inner(id, matches!(update, Ok(true))).await;
        // It stops anyway, but would start again after the update.
        update?;
        stopped
    }

    /// [`stop`](Self::stop) for an update, after which it may start again.
    pub async fn stop_for_update(&self, id: &str) -> Result<(), ServerError> {
        self.restarting().remove(id);
        self.stop_inner(id, false).await
    }

    /// `cancelled` when this kept a server that is off from starting again.
    async fn stop_inner(
        &self,
        id: &str,
        cancelled: bool,
    ) -> Result<(), ServerError> {
        let cancelled = self.owner_acted(id) || cancelled;
        let is_off = matches!(self.phase(id), None | Some(Phase::Installing));
        if !(cancelled && is_off) && self.is_copying(id) {
            return Err(ServerError::BackingUp);
        }
        let java = match self.minecraft(id) {
            Err(ServerError::NotRunning | ServerError::Installing)
                if cancelled =>
            {
                return Ok(());
            }
            java => java?,
        };
        // Before asking, which can take a while: one that crashes meanwhile was to stop.
        let claimed = self.mark_stopping(id, &java);
        match self.ask_to_stop(&java).await {
            Err(error) => {
                if claimed {
                    self.set_phase(id, Phase::Running);
                }
                Err(error)
            }
            Ok(()) => {
                // Another stop that failed meanwhile may have taken this back.
                self.mark_stopping(id, &java);
                Ok(())
            }
        }
    }

    /// Mark the server as stopping, unless `java` is no longer the one that runs. Whether it was
    /// running until now.
    fn mark_stopping(&self, id: &str, java: &Arc<Server>) -> bool {
        let mut live = self.live();
        if !self.java(id).is_some_and(|now| Arc::ptr_eq(&now, java)) {
            return false;
        }
        live.get_mut(id).is_some_and(|phase| {
            std::mem::replace(phase, Phase::Stopping) == Phase::Running
        })
    }

    fn restarting(&self) -> MutexGuard<'_, HashSet<String>> {
        self.restarting.lock().expect("not poisoned")
    }

    /// Kill the server's Java now. A server waiting to start again after a crash, an update or for
    /// a restart stays stopped.
    pub async fn kill(&self, id: &str) -> Result<(), ServerError> {
        self.restarting().remove(id);
        self.owner_stopped(id);
        let update = self.take_start_after(id).await;
        let cancelled = self.owner_acted(id) || matches!(update, Ok(true));
        let killed = self.kill_inner(id, cancelled).await;
        update?;
        killed
    }

    async fn kill_inner(
        &self,
        id: &str,
        cancelled: bool,
    ) -> Result<(), ServerError> {
        // Recorded first: the end of the run is recorded by it the moment Java is gone.
        self.killed.lock().expect("not poisoned").insert(id.into());
        let killed = async {
            let java = self.minecraft(id)?;
            Ok(java::kill(&java, RunAs::load(&self.paths)?).await?)
        };
        match killed.await {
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
            killed => killed,
        }
    }

    /// Run a line in the server's console, and return Minecraft's answer. A frozen server answers
    /// once it goes on, so give up `within` some time unless nothing waits for this.
    pub async fn command(
        &self,
        id: &str,
        line: &str,
        within: Option<Duration>,
    ) -> Result<String, ServerError> {
        #[cfg(test)]
        {
            let game = watch::PRETENDED.lock().unwrap().get(id).cloned();
            if let Some(game) = game {
                return Ok(game.told(line)?);
            }
        }
        let java = self.minecraft(id)?;
        let answer = match within {
            Some(within) => java.run_within(line, within).await,
            None => java.run(line).await,
        };
        match answer {
            Err(RemoteError::Unreachable) if java::may_run(&java) => {
                Err(ServerError::Starting)
            }
            Err(RemoteError::Refused(_))
                if matches!(java.state().await, Ok(State::Starting)) =>
            {
                Err(ServerError::Starting)
            }
            // Such as after `stop`, which can end the server before its answer is out.
            Err(RemoteError::Disconnected) if !java::may_run(&java) => {
                Ok(String::new())
            }
            answer => Ok(answer?),
        }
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
        // `live` first, as everywhere: the first lock is held until the end of this.
        self.live()
            .values()
            .any(|phase| matches!(phase, Phase::Starting | Phase::Stopping))
            || !self.retries().is_empty()
    }

    /// Stop the server, wait until it has, and start it again.
    /// A stop or a kill while it waits cancels the start.
    pub async fn restart(&self, id: &str) -> Result<(), ServerError> {
        self.restarting().insert(id.into());
        if let Err(error) = self.stop_inner(id, false).await {
            self.restarting().remove(id);
            return Err(error);
        }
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
            let Some(phase) =
                live.get_mut(id).filter(|phase| **phase == Phase::Running)
            else {
                return Ok(());
            };
            if self.run_of(id) != Some(run) {
                return Ok(());
            }
            *phase = Phase::Stopping;
        }
        self.restarting().insert(id.into());
        let asked = match self.minecraft(id) {
            Ok(java) => self.ask_to_stop(&java).await,
            Err(error) => Err(error),
        };
        if let Err(error) = asked {
            self.restarting().remove(id);
            self.set_phase(id, Phase::Running);
            return Err(error);
        }
        self.start_once_stopped(id).await
    }

    /// Wait until a stopping server has stopped, then start it, unless a stop or a kill came. When a
    /// version waited for that stop, its update starts the server.
    async fn start_once_stopped(&self, id: &str) -> Result<(), ServerError> {
        self.until(|servers| servers.phase(id).is_none()).await;
        // Read first: a stop leaves `restarting` and then counts, so one of the two shows it.
        let stops = self.owner_stops(id);
        if !self.restarting().remove(id) {
            return Ok(());
        }
        let updates = sqlx::query(
            "UPDATE follows SET start_after = 1 \
             WHERE server_id = ? AND (pending OR state = 'applying')",
        )
        .bind(id)
        .execute(&self.db)
        .await?;
        if self.owner_stops(id) != stops {
            self.take_start_after(id).await?;
            return Ok(());
        }
        if updates.rows_affected() == 0 {
            // One may have begun, or gone on, as soon as the server was off.
            engine::install::idle(&self.engine, id).await;
            if self.owner_stops(id) != stops {
                return Ok(());
            }
            return self.start(id).await;
        }
        // The update may have given up just before it was told to start the server.
        let _ = self.events.send(Lifecycle::Ended(id.into()));
        Ok(())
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
        // One that waits for someone to repair its world can go.
        if live.contains_key(id) && self.held_because(id).is_none() {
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
        mut live: Tracked<'_, HashMap<String, Phase>>,
        id: &str,
    ) -> Result<Hold, ServerError> {
        match live.get(id) {
            Some(Phase::Installing) => return Err(ServerError::Installing),
            Some(_) => return Err(ServerError::AlreadyRunning),
            None => {}
        }
        if self.deleted.lock().expect("not poisoned").contains(id) {
            return Err(ServerError::NotFound(id.into()));
        }
        live.insert(id.into(), Phase::Installing);
        Ok(Hold {
            servers: Arc::clone(self),
            id: id.into(),
        })
    }
}

impl ServerRuns for Servers {
    fn unless_running(&self, id: &str, list: &mut dyn FnMut()) {
        // Until it is listed, or a start could look for installs in between.
        let live = self.live();
        if is_stopped(live.get(id)) {
            list();
        }
    }

    fn stopped<'a>(&'a self, id: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(self.until(move |servers| is_stopped(servers.live().get(id))))
    }
}

/// Whether a server in this phase has no Java, and gets none.
fn is_stopped(phase: Option<&Phase>) -> bool {
    matches!(phase, None | Some(Phase::Installing))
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

    /// Have a start fail with `reason` while this is held.
    pub fn because(&self, reason: String) {
        self.servers
            .held_because
            .lock()
            .expect("not poisoned")
            .insert(self.id.clone(), reason);
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        let mut live = self.servers.live();
        self.servers
            .held_because
            .lock()
            .expect("not poisoned")
            .remove(&self.id);
        if live.get(&self.id) == Some(&Phase::Installing) {
            live.remove(&self.id);
        }
    }
}

/// The servers of a data folder that run, whether its Core does or not.
pub async fn running(paths: &Paths) -> io::Result<Vec<String>> {
    let mut running = Vec::new();
    let mut runs = match tokio::fs::read_dir(paths.root().join("runs")).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(running);
        }
        runs => runs?,
    };
    while let Some(run) = runs.next_entry().await? {
        let Ok(id) = run.file_name().into_string() else {
            continue;
        };
        let found = Server::find(&paths.minecraft(&id)).await;
        if found.map_err(io::Error::other)?.is_some() {
            running.push(id);
        }
    }
    Ok(running)
}

/// The last lines a server printed in its last run.
async fn last_lines(paths: &Paths, id: &str) -> Vec<String> {
    let read = async {
        let mut output =
            Output::last(&paths.minecraft(id), CRASH_LINES).await?;
        let mut lines = Vec::new();
        loop {
            let more = output.read().await?;
            if more.is_empty() || lines.len() > CRASH_LINES {
                return Ok::<_, io::Error>(lines);
            }
            lines.extend(more);
        }
    };
    read.await.unwrap_or_else(|error| {
        warn!(server = %id, %error, "could not read what the server printed");
        Vec::new()
    })
}

/// When a server last printed something, in unix seconds.
fn last_printed(paths: &Paths, id: &str) -> Option<i64> {
    let output = Output::file(&paths.minecraft(id));
    let printed = std::fs::symlink_metadata(output).ok()?.modified().ok()?;
    let since = printed.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_secs()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use instances::{ClientConfig, InstanceKind, InstanceLink, ModLoader};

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
                loader: instances::ModLoader::Vanilla,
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
    async fn no_install_begins_on_a_server_that_runs_starts_or_stops() {
        let (_dir, servers) = servers().await;
        let id = servers.create("A").await.unwrap().id;
        let begins = || {
            let mut begins = false;
            servers.unless_running(&id, &mut || {
                // A start that looked in between would find neither.
                assert!(servers.live.try_lock().is_err());
                begins = true;
            });
            begins
        };
        for phase in [Phase::Starting, Phase::Running, Phase::Stopping] {
            servers.live().insert(id.clone(), phase);
            assert!(!begins(), "{phase:?}");
            let install = engine::install::install_existing_instance(
                &servers.engine,
                &id,
                false,
            );
            assert!(install.await.is_err(), "{phase:?}");
            assert!(!servers.engine_installing(&id));
        }
        servers.live().remove(&id);
        assert!(begins());
        // Core's own installs hold the server first.
        let _hold = servers.hold(&id).unwrap();
        assert!(begins());
    }

    #[tokio::test]
    async fn a_server_an_install_works_on_does_not_start() {
        use engine::install::{self, stub};

        let (_dir, servers) = servers().await;
        let id = servers.create("A").await.unwrap().id;
        stub::installs(&id, [stub::Install::Hang]);
        let install =
            install::install_existing_instance(&servers.engine, &id, false)
                .await
                .unwrap();
        assert!(matches!(
            servers.start(&id).await,
            Err(ServerError::Installing)
        ));
        assert_eq!(servers.phase(&id), None);
        install::cancel(&servers.engine, &install).await;
        // The EULA stops the start, so it tried.
        assert!(matches!(servers.start(&id).await, Err(ServerError::Eula)));
    }

    #[tokio::test]
    async fn a_restart_waits_for_an_install_that_began_once_the_server_was_off()
    {
        use engine::install::{self, stub};

        let (_dir, servers) = servers().await;
        let id = servers.create("A").await.unwrap().id;
        stub::installs(&id, [stub::Install::Hang]);
        let install =
            install::install_existing_instance(&servers.engine, &id, false)
                .await
                .unwrap();
        servers.restarting().insert(id.clone());
        let (restarted, ()) = tokio::join!(
            servers.start_once_stopped(&id),
            install::cancel(&servers.engine, &install)
        );
        // The EULA stops the start, so it tried.
        assert!(matches!(restarted, Err(ServerError::Eula)));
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

    /// A database with server `a`, which has an open run `run`, and folders for it.
    async fn left_running() -> (tempfile::TempDir, Paths, SqlitePool) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        crate::daemon::folders::create(&paths, None).unwrap();
        let db = db::memory().await;
        server_rows::create(&db, "a").await.unwrap();
        server_rows::start_run(&db, "a", "run", 1).await.unwrap();
        (dir, paths, db)
    }

    #[tokio::test]
    async fn a_server_that_outlived_its_core_is_taken_over() {
        let (_dir, paths, db) = left_running().await;
        // This test stands in for Java: it runs, and copal-run only looks at that.
        let java = std::process::id();
        copal_run::Start::new("java", paths.server("a"), paths.minecraft("a"))
            .start_with(move |_| Ok(java))
            .await
            .unwrap();

        let servers = Servers::open_for_test(paths, db.clone()).await;
        platform::create(&servers.engine, "a", "A", 25565)
            .await
            .unwrap();
        assert_eq!(servers.phase("a"), Some(Phase::Running));
        assert_eq!(server_rows::open_runs(&db, "a").await.unwrap(), ["run"]);
        assert!(matches!(
            servers.start("a").await,
            Err(ServerError::AlreadyRunning)
        ));
        assert_eq!(running(servers.paths()).await.unwrap(), ["a"]);
    }

    #[tokio::test]
    async fn core_looks_until_it_can_tell_whether_a_server_runs() {
        let (_dir, paths, db) = left_running().await;
        let unreadable = paths.minecraft("a").join("process");
        std::fs::create_dir_all(&unreadable).unwrap();

        let servers = Servers::open_for_test(paths, db.clone()).await;
        assert_eq!(servers.phase("a"), Some(Phase::Running));
        std::fs::remove_dir(&unreadable).unwrap();
        servers.until(|servers| servers.phase("a").is_none()).await;
        assert!(server_rows::open_runs(&db, "a").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn core_looks_again_after_its_database_failed() {
        let (_dir, paths, db) = left_running().await;
        let unreadable = paths.minecraft("a").join("process");
        std::fs::create_dir_all(&unreadable).unwrap();
        let servers = Servers::open_for_test(paths, db.clone()).await;
        let rename = |from, to| {
            let sql = format!("ALTER TABLE {from} RENAME TO {to}");
            let db = db.clone();
            async move {
                sqlx::query(sqlx::AssertSqlSafe(sql))
                    .execute(&db)
                    .await
                    .unwrap()
            }
        };
        rename("runs", "gone").await;
        std::fs::remove_dir(&unreadable).unwrap();
        assert!(!servers.look("a").await);
        assert_eq!(servers.phase("a"), Some(Phase::Running));
        rename("gone", "runs").await;
        assert!(servers.look("a").await);
        assert_eq!(servers.phase("a"), None);
        assert!(server_rows::open_runs(&db, "a").await.unwrap().is_empty());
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
    async fn a_run_that_ended_without_core_is_recorded_when_it_starts() {
        let (_dir, paths, db) = left_running().await;
        let output = Output::file(&paths.minecraft("a"));
        std::fs::create_dir_all(output.parent().unwrap()).unwrap();
        std::fs::write(output, "booting\nboom\n").unwrap();

        let servers = Servers::open_for_test(paths, db.clone()).await;
        assert_eq!(servers.phase("a"), None);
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
                [entry] if matches!(entry.action, Action::ServerCrashed { .. })
                    && matches!(entry.actor, ActionUser::Core {})
                    && entry.server_id.as_deref() == Some("a")
            ),
            "{events:?}"
        );
        let runs: Vec<(String, Outcome, Option<String>)> = sqlx::query_as(
            "SELECT id, outcome, last_lines FROM runs ORDER BY started_at",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        let lines = Some("booting\nboom".into());
        assert_eq!(runs, [("run".into(), Outcome::Crashed, lines)]);
    }
}
