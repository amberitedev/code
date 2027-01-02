//! What Core does while a server runs: ask it who is online and whether it is frozen, and start it
//! again after a crash.

use std::{
    collections::{BTreeSet, HashMap},
    pin::Pin,
    sync::{
        Arc, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use copal_run::{End, FindError, RemoteError, Server, State, Stats};
use tokio::time::MissedTickBehavior;
use tracing::{info, warn};

use super::{
    Again, Lifecycle, Phase, ServerError, Servers, java, player_files::Entry,
    players::Account, restarts,
};
use crate::{
    access::now,
    servers::server_rows::{self, Outcome},
};

/// How often Core looks at a running server.
const EVERY: Duration = Duration::from_secs(1);
/// How often Core looks whether a running server knows its whitelist.
const CHECK_PLAYERS_EVERY: Duration = Duration::from_secs(10);
/// How long a server may do nothing before it counts as frozen. Making a big world takes long too.
const FROZEN_AFTER: Duration = Duration::from_secs(180);
/// How long a server that runs takes to turn saving back on.
pub const RESUMES_WITHIN: Duration = Duration::from_secs(10);
/// The most players Core tracks. A mod can claim any number.
const MAX_PLAYERS: usize = 1000;

/// Crashes within [`CRASH_WINDOW`] after which Core leaves a server stopped.
pub const CRASH_LIMIT: i64 = 3;
pub const CRASH_WINDOW: Duration = Duration::from_secs(10 * 60);
/// How long Core waits before starting a crashed server again.
const CRASH_DELAY: Duration = Duration::from_secs(5);

/// Tells one run from the next.
static RUNS: AtomicU64 = AtomicU64::new(0);

/// What a running server told Core.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Insight {
    pub players: BTreeSet<String>,
    /// The server says who is online, so `players` is checked. Not while its world loads, nor on
    /// a version of Minecraft that copal-run cannot ask.
    pub players_checked: bool,
    pub frozen: bool,
    /// The world has loaded and the server takes commands.
    pub ready: bool,
    /// Nobody can join yet. Not said of a server an earlier Core started until it says so itself.
    pub loading: bool,
}

/// What Core knows about a running server, for the run `run`.
pub(super) struct Watched {
    run: u64,
    /// `None` when Core cannot tell whether it runs, and in tests.
    pub(super) java: Option<Arc<Server>>,
    pub(super) insight: Insight,
    /// The whitelist as the game last read it, once Core had it do so.
    whitelist: Option<Vec<Entry>>,
    /// Whom Core took off it and has yet to send away.
    leaving: Vec<Account>,
}

/// Something a server did by itself.
#[derive(Debug, PartialEq, Eq)]
enum Change {
    Joined(String),
    Left(String),
    Froze,
}

impl Insight {
    /// Take in what the server answered, and say what changed. `silent` is how long it has not
    /// answered, for one that did before.
    fn update(
        &mut self,
        stats: Result<Stats, RemoteError>,
        silent: Duration,
    ) -> Vec<Change> {
        let Ok(stats) = stats else {
            self.players_checked = false;
            // A Java that hangs as a whole cannot say that it does.
            if self.frozen || silent < FROZEN_AFTER {
                return Vec::new();
            }
            self.frozen = true;
            return vec![Change::Froze];
        };
        let players: BTreeSet<String> =
            stats.players.into_iter().take(MAX_PLAYERS).collect();
        let frozen = stats.frozen_for >= FROZEN_AFTER;
        let joined = players.difference(&self.players).cloned();
        let left = self.players.difference(&players).cloned();
        let changes = joined
            .map(Change::Joined)
            .chain(left.map(Change::Left))
            .chain((frozen && !self.frozen).then_some(Change::Froze))
            .collect();
        *self = Self {
            players,
            players_checked: true,
            frozen,
            ready: self.ready,
            loading: self.loading,
        };
        changes
    }
}

/// Whether a server that crashed `recent` times within [`CRASH_WINDOW`], counting the crash just
/// now, may start again.
pub fn may_restart_after_crash(recent: i64) -> bool {
    recent < CRASH_LIMIT
}

impl Servers {
    /// Run `run_id` started, or with `earlier`, an earlier Core started it: watch it and tell
    /// subscribers.
    pub(super) fn on_running(
        &self,
        id: &str,
        run_id: String,
        java: Server,
        earlier: bool,
    ) {
        let java = Arc::new(java);
        let run = self.watch(id, Some(Arc::clone(&java)), !earlier);
        if let Some(me) = self.me.upgrade() {
            tokio::spawn(me.follow(id.to_owned(), run, run_id, java, earlier));
        }
    }

    pub(super) fn watch(
        &self,
        id: &str,
        java: Option<Arc<Server>>,
        loading: bool,
    ) -> u64 {
        let run = RUNS.fetch_add(1, Ordering::Relaxed);
        self.watched().insert(
            id.into(),
            Watched {
                run,
                java,
                insight: Insight {
                    loading,
                    ..Insight::default()
                },
                whitelist: None,
                leaving: Vec::new(),
            },
        );
        let _ = self.events.send(Lifecycle::Running(id.into()));
        run
    }

    /// Run `run_id` ended and is recorded: let go of the server and start it again after a crash,
    /// unless it was to stop. `generation` is its owner-action count from when it still ran.
    async fn ended(&self, id: &str, run_id: &str, generation: u64) {
        let phase = self.let_go(id);
        self.check_players(id).await;
        if phase != Some(Phase::Stopping) {
            self.after_crash(id, run_id, generation).await;
        }
    }

    /// The server no longer runs. Returns where it was in its run.
    fn let_go(&self, id: &str) -> Option<Phase> {
        // Under the lock a start takes, or this could let go of the next run.
        let mut live = self.live();
        self.watched().remove(id);
        let _ = self.events.send(Lifecycle::Ended(id.into()));
        live.remove(id)
    }

    /// Core could not tell whether the server runs, and looks until it can.
    pub(super) async fn look_again(self: Arc<Self>, id: String) {
        loop {
            tokio::time::sleep(EVERY).await;
            if self.look(&id).await {
                return;
            }
        }
    }

    /// Whether Core could tell whether the server runs, and recorded it. Until then it counts as
    /// running, with nobody to watch or stop it.
    pub(super) async fn look(&self, id: &str) -> bool {
        let Ok(found) = Server::find(&self.paths.minecraft(id)).await else {
            return false;
        };
        let runs = found.is_some();
        if let Err(error) = self.found(id, found).await {
            warn!(server = %id, %error, "could not record whether the server runs");
            return false;
        }
        if !runs {
            self.let_go(id);
        }
        true
    }

    pub(super) fn watched(&self) -> MutexGuard<'_, HashMap<String, Watched>> {
        self.insight.lock().expect("not poisoned")
    }

    pub(super) fn retries(
        &self,
    ) -> super::Tracked<'_, HashMap<String, (String, u64)>> {
        super::Tracked {
            guard: self.retries.lock().expect("not poisoned"),
            changed: &self.changed,
            written: false,
        }
    }

    /// How many owner actions the server has seen. Crash processing takes it as a run ends and
    /// queues nothing when it moved meanwhile.
    pub(crate) fn generation(&self, id: &str) -> u64 {
        self.owner_actions
            .lock()
            .expect("not poisoned")
            .get(id)
            .copied()
            .unwrap_or(0)
    }

    /// What a running server told Core, `None` when it does not run.
    pub fn insight(&self, id: &str) -> Option<Insight> {
        self.watched()
            .get(id)
            .map(|watched| watched.insight.clone())
    }

    /// Which run of the server Core watches, `None` when it does not run. A task that outlives
    /// a run checks this before acting for it.
    pub fn run_of(&self, id: &str) -> Option<u64> {
        self.watched().get(id).map(|watched| watched.run)
    }

    pub(super) fn java(&self, id: &str) -> Option<Arc<Server>> {
        self.watched().get(id)?.java.clone()
    }

    /// The whitelist as the running game last read it. `None` when Core cannot tell.
    pub(super) fn game_read(&self, id: &str) -> Option<Vec<Entry>> {
        self.watched().get(id)?.whitelist.clone()
    }

    pub(super) fn set_game_read(&self, id: &str, entries: Option<Vec<Entry>>) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.whitelist = entries;
        }
    }

    /// Has `accounts` be sent away once the game has read the whitelist they were taken off.
    pub(super) fn send_away(&self, id: &str, accounts: &[Account]) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.leaving.extend_from_slice(accounts);
        }
    }

    /// `accounts` were not taken off after all.
    pub(super) fn may_stay(&self, id: &str, accounts: &[Account]) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched
                .leaving
                .retain(|leaving| !accounts.contains(leaving));
        }
    }

    pub(super) fn to_send_away(&self, id: &str) -> Vec<Account> {
        self.watched()
            .get(id)
            .map(|watched| watched.leaving.clone())
            .unwrap_or_default()
    }

    pub(super) fn sent_away(&self, id: &str) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.leaving.clear();
        }
    }

    /// Whether Core stopped starting a server again because it crashed too often.
    pub fn gave_up(&self, id: &str) -> bool {
        self.gave_up.lock().expect("not poisoned").contains(id)
    }

    /// The servers that are running, not starting or stopping.
    pub fn running(&self) -> Vec<String> {
        self.live()
            .iter()
            .filter(|(_, phase)| **phase == Phase::Running)
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Count an owner action on the server and drop its pending crash restart. Every owner
    /// action does, so a server someone stopped, started, or is changing does not start again
    /// by itself. Whether a restart was pending.
    pub(crate) fn owner_acted(&self, id: &str) -> bool {
        let _live = self.live();
        self.owner_acted_locked(id)
    }

    /// [`owner_acted`](Self::owner_acted), with `live` already held.
    pub(super) fn owner_acted_locked(&self, id: &str) -> bool {
        *self
            .owner_actions
            .lock()
            .expect("not poisoned")
            .entry(id.into())
            .or_default() += 1;
        self.take_retry(id).is_some()
    }

    /// Take the server's queued crash restart, so nothing else starts it for that crash, a later
    /// Core included.
    pub(super) fn take_retry(&self, id: &str) -> Option<(String, u64)> {
        let retry = self.retries().remove(id)?;
        let (db, run) = (self.db.clone(), retry.0.clone());
        tokio::spawn(async move {
            if let Err(error) =
                server_rows::set_start_again(&db, &run, false).await
            {
                warn!(%run, %error, "could not record that a crash restart is done");
            }
        });
        Some(retry)
    }

    /// After run `run` ended: if it crashed, start the server again in [`CRASH_DELAY`], unless
    /// crash restart is off for it or it crashed [`CRASH_LIMIT`] times in [`CRASH_WINDOW`]. Then
    /// it stays stopped, with its crash report in its runs. `generation` is the server's
    /// owner-action count when the run ended: an owner action or a start since then wins.
    ///
    /// Boxed, with `Send` spelled out: a crash restart can crash in turn, and the compiler
    /// cannot see through that cycle of futures by itself.
    pub(super) fn after_crash<'a>(
        &'a self,
        id: &'a str,
        run: &'a str,
        generation: u64,
    ) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            if server_rows::run_outcome(&self.db, run).await.ok().flatten()
                != Some(Outcome::Crashed)
                || !self.crash_restart_on(id).await
            {
                return;
            }
            let since = now() - CRASH_WINDOW.as_secs() as i64;
            let recent: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM runs WHERE server_id = ? AND outcome = 'crashed' AND ended_at >= ?",
            )
            .bind(id)
            .bind(since)
            .fetch_one(&self.db)
            .await
            .unwrap_or(CRASH_LIMIT);
            // Recorded first, so taking it from the queue always comes after.
            if let Err(error) =
                server_rows::set_start_again(&self.db, run, true).await
            {
                warn!(server = %id, %error, "could not record a crash restart");
            }
            let queued = {
                // Under the lock starts and owner actions take.
                let live = self.live();
                // Core may hold the server meanwhile, such as for a backup; the restart waits.
                let started = live
                    .get(id)
                    .is_some_and(|phase| *phase != Phase::Installing);
                if started || self.generation(id) != generation {
                    false
                } else if !may_restart_after_crash(recent) {
                    warn!(
                        server = %id,
                        "crashed {recent} times in 10 minutes; left stopped with its crash report"
                    );
                    self.gave_up
                        .lock()
                        .expect("not poisoned")
                        .insert(id.into());
                    false
                } else {
                    self.retries().insert(id.into(), (run.into(), generation));
                    true
                }
            };
            if queued {
                self.retry_soon(id, run);
            } else {
                let _ =
                    server_rows::set_start_again(&self.db, run, false).await;
            }
        })
    }

    /// Queue the crash restart that an earlier Core stopped before, such as during the update it
    /// waited for.
    pub(super) async fn resume_crash_restart(&self, id: &str) {
        match server_rows::to_start_again(&self.db, id).await {
            Ok(Some(run)) => {
                self.retries()
                    .insert(id.into(), (run.clone(), self.generation(id)));
                self.retry_soon(id, &run);
            }
            Ok(None) => {}
            Err(error) => {
                warn!(server = %id, %error, "could not look for a crash restart");
            }
        }
    }

    fn retry_soon(&self, id: &str, run: &str) {
        let Some(me) = self.me.upgrade() else { return };
        let (id, run) = (id.to_owned(), run.to_owned());
        tokio::spawn(async move {
            tokio::time::sleep(CRASH_DELAY).await;
            if let Some(Err(error)) = me.retry(&id, &run).await {
                warn!(server = %id, %error, "could not start again after a crash");
            }
        });
    }

    /// The crash restart [`after_crash`](Self::after_crash) queued for run `run`, once its
    /// delay is over. `None` when it no longer stands: an owner action cancelled it, or crash
    /// restart was turned off meanwhile.
    pub(super) async fn retry(
        &self,
        id: &str,
        run: &str,
    ) -> Option<Result<(), ServerError>> {
        if self.retries().get(id).map(|(queued, _)| queued.as_str())
            != Some(run)
        {
            return None;
        }
        if !self.crash_restart_on(id).await {
            self.take_retry(id);
            return None;
        }
        info!(server = %id, "starting again after a crash");
        // `start` takes the retry under the lock it starts with, so a stop that came first
        // wins.
        Some(self.start_inner(id, Some(Again::Crashed(run)), true).await)
    }

    async fn crash_restart_on(&self, id: &str) -> bool {
        restarts::get(&self.db, id)
            .await
            .is_ok_and(|restarts| restarts.crash)
    }

    /// Watch run `run` until it ends, then record how.
    async fn follow(
        self: Arc<Self>,
        id: String,
        run: u64,
        run_id: String,
        java: Arc<Server>,
        earlier: bool,
    ) {
        if earlier {
            // An earlier Core may have stopped in the middle of a backup.
            let resumes = java.resume_saving();
            let _ = tokio::time::timeout(RESUMES_WITHIN, resumes).await;
            // Or have asked it to stop.
            if matches!(java.state().await, Ok(State::Stopping)) {
                self.set_phase(&id, Phase::Stopping);
            }
        }
        // Whoever is online on a server that ran before this Core has joined already.
        let mut known = !earlier;
        let mut ready = false;
        #[cfg(windows)]
        let mut door = None;
        let mut players_checked: Option<Instant> = None;
        let mut answered_at: Option<Instant> = None;
        let mut tick = tokio::time::interval(EVERY);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut generation = self.generation(&id);
        let end = loop {
            tick.tick().await;
            let actions = self.generation(&id);
            if !java::may_run(&java) {
                match Server::ended(&self.paths.minecraft(&id)).await {
                    Ok(Some(end)) => break end,
                    Ok(None) => break End::Killed,
                    Err(FindError::CannotTell(_)) => continue,
                    Err(error @ FindError::Io(_)) => {
                        warn!(server = %id, %error, "could not tell how the server ended");
                        break End::Killed;
                    }
                }
            }
            generation = actions;
            // A version that takes no commands says so when it gets one.
            let state = if ready { None } else { java.state().await.ok() };
            ready =
                ready || matches!(state, Some(State::Ready | State::Misfit(_)));
            #[cfg(windows)]
            if ready && door.is_none() {
                door = Some(self.open_door(&id, &java).await);
            }
            let stats = java.stats().await;
            if stats.is_ok() {
                answered_at = Some(Instant::now());
            }
            let silent = answered_at.map_or(Duration::ZERO, |at| at.elapsed());
            let changes = {
                let mut watched = self.watched();
                let Some(this) =
                    watched.get_mut(&id).filter(|this| this.run == run)
                else {
                    return;
                };
                let was = this.insight.clone();
                this.insight.ready = ready;
                this.insight.loading = !ready
                    && (this.insight.loading || state == Some(State::Starting));
                let changes = this.insight.update(stats, silent);
                if this.insight != was {
                    self.list_changed();
                }
                changes
            };
            for change in changes {
                let action = match change {
                    Change::Joined(_) if !known => continue,
                    Change::Joined(name) => Action::PlayerJoined { name },
                    Change::Left(name) => Action::PlayerLeft { name },
                    Change::Froze => {
                        warn!(server = %id, "stopped answering; marked frozen");
                        Action::ServerFrozen {}
                    }
                };
                self.recorder.note(ActionUser::Core {}, Some(&id), action);
            }
            known |= answered_at.is_some();
            if ready
                && players_checked
                    .is_none_or(|at| at.elapsed() >= CHECK_PLAYERS_EVERY)
                && self.phase(&id) == Some(Phase::Running)
            {
                players_checked = Some(Instant::now());
                let me = Arc::clone(&self);
                let id = id.clone();
                // Beside this, which is not to wait for it.
                tokio::spawn(async move { me.check_players(&id).await });
            }
        };
        #[cfg(windows)]
        {
            drop(door);
            self.doorways().remove(&id);
        }
        self.clean_up_sandbox(&id).await;
        // Recorded before the server counts as stopped, so a restart that waits for that cannot
        // start the next run first.
        self.finish(&id, &run_id, &end, now(), None).await;
        self.ended(&id, &run_id, generation).await;
    }
}

/// Stands in for Minecraft in tests.
#[cfg(test)]
pub(super) trait Minecraft: Send + Sync {
    fn told(&self, line: &str) -> Result<String, RemoteError>;
}

/// The one of each server that has one.
#[cfg(test)]
pub(super) static PRETENDED: std::sync::Mutex<
    std::collections::BTreeMap<String, Arc<dyn Minecraft>>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
impl Servers {
    /// Pretend a new run of the server started, as far as Core's own records go. It has no Java,
    /// so nothing ends it but [`pretend_ended`](Self::pretend_ended).
    pub(crate) fn pretend_running(&self, id: &str) {
        self.live().insert(id.into(), Phase::Running);
        self.watch(id, None, false);
        if let Some(watched) = self.watched().get_mut(id) {
            watched.insight.ready = true;
        }
    }

    pub(crate) fn pretend_stopping(&self, id: &str) {
        self.live().insert(id.into(), Phase::Stopping);
    }

    pub(crate) fn pretend_ended(&self, id: &str) {
        PRETENDED.lock().unwrap().remove(id);
        self.live().remove(id);
        self.watched().remove(id);
        let _ = self.events.send(Lifecycle::Ended(id.into()));
    }

    pub(super) fn pretend_frozen(&self, id: &str, frozen: bool) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.insight.frozen = frozen;
            // Nobody follows this run, so nobody finds it well again.
            watched.run = u64::MAX;
        }
    }

    /// Has `game` answer the commands of a pretended run.
    pub(super) fn pretend_game(&self, id: &str, game: Arc<dyn Minecraft>) {
        PRETENDED.lock().unwrap().insert(id.to_owned(), game);
    }

    pub(super) fn pretend_online(&self, id: &str, name: &str) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.insight.players.insert(name.into());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::servers::restarts::defaults;

    rsfx::import!({ Restarts } from "@amberite/contracts/core");

    use crate::{daemon::paths::Paths, db};

    #[test]
    fn three_crashes_in_ten_minutes_is_the_limit() {
        assert!(may_restart_after_crash(1));
        assert!(may_restart_after_crash(2));
        assert!(!may_restart_after_crash(3));
        assert!(!may_restart_after_crash(4));
    }

    #[test]
    fn a_java_that_hangs_as_a_whole_is_frozen() {
        let none = || Err(RemoteError::TimedOut);
        let mut insight = Insight::default();
        let soon = FROZEN_AFTER - Duration::from_secs(1);
        assert_eq!(insight.update(none(), soon), []);
        assert_eq!(insight.update(none(), FROZEN_AFTER), [Change::Froze]);
        assert!(insight.frozen);
        assert_eq!(insight.update(none(), FROZEN_AFTER * 2), [], "told once");
        let well = Stats {
            players: vec!["Steve".into()],
            ticks_per_second: 20.0,
            tick_time: Duration::ZERO,
            longest_tick: Duration::ZERO,
            memory_used: 0,
            memory_limit: 0,
            frozen_for: Duration::ZERO,
        };
        let joined = Change::Joined("Steve".into());
        assert_eq!(insight.update(Ok(well), Duration::ZERO), [joined]);
        assert!(!insight.frozen);
    }

    async fn crashed(
        db: &sqlx::SqlitePool,
        server: &str,
        ended_at: i64,
    ) -> String {
        let run = uuid::Uuid::new_v4().to_string();
        server_rows::start_run(db, server, &run, ended_at - 1)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE runs SET ended_at = ?, outcome = 'crashed' WHERE id = ?",
        )
        .bind(ended_at)
        .bind(&run)
        .execute(db)
        .await
        .unwrap();
        run
    }

    async fn servers() -> (tempfile::TempDir, Arc<Servers>) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        crate::daemon::folders::create(&paths, None).unwrap();
        let servers = Servers::open_for_test(paths, db::memory().await).await;
        (dir, servers)
    }

    #[tokio::test]
    async fn a_server_that_keeps_crashing_is_left_stopped() {
        let (_dir, servers) = servers().await;
        let db = servers.db.clone();
        let server = servers.create("A").await.unwrap().id;
        // An old crash does not count.
        crashed(&db, &server, now() - 3600).await;
        crashed(&db, &server, now() - 120).await;
        let run = crashed(&db, &server, now() - 60).await;
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert!(!servers.gave_up(&server), "two recent crashes start again");
        let run = crashed(&db, &server, now()).await;
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert!(servers.gave_up(&server));

        // With crash restart off, Core never tries, so it never gives up either.
        let other = servers.create("B").await.unwrap().id;
        restarts::set(
            &db,
            &other,
            &Restarts {
                crash: false,
                ..defaults()
            },
        )
        .await
        .unwrap();
        for ago in [30, 20, 10] {
            let run = crashed(&db, &other, now() - ago).await;
            servers
                .after_crash(&other, &run, servers.generation(&other))
                .await;
        }
        assert!(!servers.gave_up(&other));
        assert!(servers.retries().get(&other).is_none());
    }

    #[tokio::test]
    async fn a_crash_while_starting_queues_one_restart() {
        let (_dir, servers) = servers().await;
        let db = servers.db.clone();
        let server = servers.create("A").await.unwrap().id;
        // A start refused before it ran anything is not a crash, whatever the last run did.
        crashed(&db, &server, now() - 60).await;
        assert!(matches!(
            servers.start(&server).await,
            Err(ServerError::Eula)
        ));
        assert!(servers.retries().is_empty());

        // Java could not start.
        server_rows::start_run(&db, &server, "boot", now())
            .await
            .unwrap();
        let error = ServerError::StartFailed("no such file".into());
        servers.start_failed(&server, "boot", &error).await;
        assert_eq!(
            server_rows::run_outcome(&db, "boot").await.unwrap(),
            Some(Outcome::Crashed)
        );
        assert_eq!(
            servers.retries().get(&server).map(|(run, _)| run.as_str()),
            Some("boot")
        );
    }

    #[tokio::test]
    async fn a_failed_start_closes_only_its_own_run() {
        let (_dir, servers) = servers().await;
        let db = servers.db.clone();
        let server = servers.create("A").await.unwrap().id;
        server_rows::start_run(&db, &server, "boot", now())
            .await
            .unwrap();
        // A run the cleanup must not touch, as a start right after would record.
        server_rows::start_run(&db, &server, "next", now())
            .await
            .unwrap();
        let error = ServerError::StartFailed("no such file".into());
        servers.start_failed(&server, "boot", &error).await;
        assert_eq!(
            server_rows::run_outcome(&db, "boot").await.unwrap(),
            Some(Outcome::Crashed)
        );
        assert_eq!(
            server_rows::open_runs(&db, &server).await.unwrap(),
            ["next"]
        );
    }

    #[tokio::test]
    async fn an_owner_action_while_a_crash_is_handled_wins() {
        let (_dir, servers) = servers().await;
        let db = servers.db.clone();
        let server = servers.create("A").await.unwrap().id;
        let run = crashed(&db, &server, now()).await;
        // The run ended at this count; the owner starts the server while Core reads its runs.
        let generation = servers.generation(&server);
        assert!(matches!(
            servers.start(&server).await,
            Err(ServerError::Eula)
        ));
        servers.after_crash(&server, &run, generation).await;
        assert!(servers.retries().is_empty(), "the old run queues nothing");

        // A retry queued before an owner action is not used after it.
        let generation = servers.generation(&server);
        servers.after_crash(&server, &run, generation).await;
        assert_eq!(servers.retries().len(), 1);
        *servers
            .owner_actions
            .lock()
            .unwrap()
            .entry(server.clone())
            .or_default() += 1;
        assert!(matches!(servers.retry(&server, &run).await, Some(Ok(()))));
        assert!(servers.retries().is_empty());
    }

    #[tokio::test]
    async fn a_server_that_was_to_stop_does_not_start_again() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        for (phase, action, starts) in [
            (Phase::Running, false, true),
            // Its last save hung, so somebody ended Java.
            (Phase::Stopping, false, false),
            // It had crashed already when the owner stopped it.
            (Phase::Running, true, false),
        ] {
            let run = crashed(&servers.db, &server, now()).await;
            servers.pretend_running(&server);
            servers.set_phase(&server, phase);
            let generation = servers.generation(&server);
            if action {
                servers.owner_acted(&server);
            }
            servers.ended(&server, &run, generation).await;
            let queued = servers.take_retry(&server).is_some();
            assert_eq!(queued, starts, "{phase:?} {action}");
            assert_eq!(servers.phase(&server), None);
            sqlx::query("DELETE FROM runs")
                .execute(&servers.db)
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn a_stop_during_a_restart_leaves_the_server_off() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        for stopped in [false, true] {
            servers.pretend_running(&server);
            servers.set_phase(&server, Phase::Stopping);
            servers.restarting().insert(server.clone());
            if stopped {
                // There is no Java to ask.
                assert!(servers.stop(&server).await.is_err());
            }
            servers.pretend_ended(&server);
            let started = servers.start_once_stopped(&server, false).await;
            // The EULA stops a start, so that one tried.
            let tried = matches!(started, Err(ServerError::Eula));
            assert_eq!(tried, !stopped);
        }

        // A version that waited for the stop goes first, and its update starts the server.
        sqlx::query(
            "INSERT INTO follows (server_id, instance_id, instance_name, shared_instance_id, pending) \
             VALUES (?, 'instance', 'Pack', 'share', 1)",
        )
        .bind(&server)
        .execute(&servers.db)
        .await
        .unwrap();
        servers.restarting().insert(server.clone());
        servers.start_once_stopped(&server, false).await.unwrap();
        assert!(servers.starts_after(&server).await.unwrap());
    }

    #[tokio::test]
    async fn a_stop_or_a_kill_during_an_update_leaves_the_server_off() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        sqlx::query(
            "INSERT INTO follows (server_id, instance_id, instance_name, shared_instance_id) \
             VALUES (?, 'instance', 'Pack', 'share')",
        )
        .bind(&server)
        .execute(&servers.db)
        .await
        .unwrap();
        for action in ["none", "stop", "kill", "settings"] {
            sqlx::query("UPDATE follows SET start_after = 1")
                .execute(&servers.db)
                .await
                .unwrap();
            // Core's own stop, which finds no Java.
            servers.stop_for_update(&server).await.unwrap_err();
            let update = servers.hold_for_core(&server).unwrap();
            match action {
                "stop" => servers.stop(&server).await.unwrap(),
                "kill" => servers.kill(&server).await.unwrap(),
                // Turning crash restarts off is an owner's action too, and no stop.
                "settings" => drop(servers.owner_acted(&server)),
                _ => {}
            }
            drop(update);
            let started = servers.start_after_update(&server).await;
            // The EULA stops a start, so that one tried.
            let tried = matches!(started, Err(ServerError::Eula));
            assert_eq!(
                tried,
                ["none", "settings"].contains(&action),
                "{action}"
            );
        }

        // One that still runs does not stop in the middle of its backup.
        sqlx::query("UPDATE follows SET start_after = 1")
            .execute(&servers.db)
            .await
            .unwrap();
        servers.pretend_running(&server);
        let _copying = servers.copying(&server);
        assert!(matches!(
            servers.stop(&server).await,
            Err(ServerError::BackingUp)
        ));
    }

    #[tokio::test]
    async fn a_backup_is_not_an_owner_action() {
        let (dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        let world = servers.paths().server(&server).join("world");
        std::fs::create_dir_all(&world).unwrap();
        std::fs::write(world.join("level.dat"), "level").unwrap();
        let backups = crate::backups::Backups::open(
            servers.paths().clone(),
            servers.db.clone(),
            Arc::clone(&servers),
            rsfx::reactivity::Reactivity::new(),
        )
        .await
        .unwrap();
        let zip = dir.path().join("backup.zip");
        let generation = servers.generation(&server);
        backups.snapshot(&server, &zip, |_| {}).await.unwrap();
        assert_eq!(
            servers.generation(&server),
            generation,
            "it would cancel a crash restart"
        );
    }

    #[tokio::test]
    async fn a_start_waits_for_a_backup_taken_during_an_install() {
        let (dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        let world = servers.paths().server(&server).join("world");
        std::fs::create_dir_all(&world).unwrap();
        std::fs::write(world.join("level.dat"), "level").unwrap();
        let backups = crate::backups::Backups::open(
            servers.paths().clone(),
            servers.db.clone(),
            Arc::clone(&servers),
            rsfx::reactivity::Reactivity::new(),
        )
        .await
        .unwrap();
        let _install = servers.hold(&server).unwrap();

        // A start waits while this is set, also once the install lets go.
        let copying = Arc::new(AtomicBool::new(false));
        let progress = {
            let (servers, server) = (Arc::clone(&servers), server.clone());
            let copying = Arc::clone(&copying);
            move |_| {
                copying.store(servers.is_copying(&server), Ordering::Relaxed);
            }
        };
        let zip = dir.path().join("backup.zip");
        backups.snapshot(&server, &zip, progress).await.unwrap();
        assert!(copying.load(Ordering::Relaxed));
        assert!(!servers.is_copying(&server));
    }

    #[tokio::test]
    async fn a_crash_restart_waits_for_a_backup() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        let run = crashed(&servers.db, &server, now()).await;
        let hold = servers.hold_for_core(&server).unwrap();
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert_eq!(servers.retries().len(), 1);
        // A restart that did not wait has read what it reads by then, and meets the hold.
        let backup = async {
            for _ in 0..2 {
                servers.crash_restart_on(&server).await;
                let row =
                    server_rows::get(&servers.db, &servers.engine, &server);
                row.await.unwrap();
            }
            drop(hold);
        };
        let (retried, ()) = tokio::join!(servers.retry(&server, &run), backup);
        // The EULA stops the start, so it tried.
        assert!(matches!(retried, Some(Err(ServerError::Eula))));
    }

    #[tokio::test]
    async fn a_failed_update_ends_the_crash_restart_that_waited_for_it() {
        use engine::install::{self, stub};

        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        let run = crashed(&servers.db, &server, now()).await;
        stub::installs(&server, [stub::Install::Fail]);
        let update =
            install::install_existing_instance(&servers.engine, &server, false)
                .await
                .unwrap();
        assert!(install::settled(&servers.engine, &update).await.is_err());
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert_eq!(servers.retries().len(), 1);

        assert!(matches!(
            servers.retry(&server, &run).await,
            Some(Err(ServerError::Installing))
        ));
        // One left queued would keep Core from updating itself.
        assert!(!servers.unsettled());
    }

    #[tokio::test]
    async fn a_crash_restart_that_waits_for_an_update_outlives_its_core() {
        let (_dir, servers) = servers().await;
        let server = servers.create("A").await.unwrap().id;
        let run = crashed(&servers.db, &server, now()).await;
        let _update = servers.hold_for_core(&server).unwrap();
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;

        let next = Servers::open(
            servers.paths.clone(),
            servers.db.clone(),
            Arc::clone(&servers.engine),
            crate::servers::CORE_PORT,
            None,
        )
        .await
        .unwrap();
        // The EULA stops the start, so it tried.
        assert!(matches!(
            next.retry(&server, &run).await,
            Some(Err(ServerError::Eula))
        ));
    }

    #[tokio::test]
    async fn a_queued_crash_restart_is_bound_to_its_run() {
        let (_dir, servers) = servers().await;
        let db = servers.db.clone();
        let server = servers.create("A").await.unwrap().id;
        let run = crashed(&db, &server, now()).await;
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        // Pending until it runs, so an update waits for it.
        assert!(servers.unsettled());

        // A stop cancels it, and counts as done, also while an update holds the server.
        let update = servers.hold_for_core(&server).unwrap();
        servers.stop(&server).await.unwrap();
        drop(update);
        assert!(!servers.unsettled());
        assert!(servers.retry(&server, &run).await.is_none());
        assert!(matches!(
            servers.stop(&server).await,
            Err(ServerError::NotRunning)
        ));

        // A retry for another run does nothing.
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert!(servers.retry(&server, "another").await.is_none());

        // Crash restart turned off meanwhile.
        restarts::set(
            &db,
            &server,
            &Restarts {
                crash: false,
                ..defaults()
            },
        )
        .await
        .unwrap();
        assert!(servers.retry(&server, &run).await.is_none());
        assert!(!servers.unsettled());

        // One that still stands starts the server. Here the EULA stops it, so it tried.
        restarts::set(&db, &server, &defaults()).await.unwrap();
        servers
            .after_crash(&server, &run, servers.generation(&server))
            .await;
        assert!(matches!(
            servers.retry(&server, &run).await,
            Some(Err(ServerError::Eula))
        ));
        assert!(!servers.unsettled());
    }
}
