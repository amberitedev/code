//! What Core does while a server runs: read its console for players, check its health for
//! freezes (see `insight`), and start it again after a crash.

use std::{
    collections::HashMap,
    pin::Pin,
    sync::{
        Arc, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use tokio::sync::mpsc;
use tracing::{info, warn};

use super::{
    Lifecycle, Phase, ServerError, Servers, console,
    insight::{self, Insight, Line},
    player_files::Entry,
    players::Account,
    restarts,
    shim::Message,
};
use crate::{
    access::now,
    servers::server_rows::{self, Outcome},
};

/// Crashes within [`CRASH_WINDOW`] after which Core leaves a server stopped.
pub const CRASH_LIMIT: i64 = 3;
pub const CRASH_WINDOW: Duration = Duration::from_secs(10 * 60);
/// How long Core waits before starting a crashed server again.
const CRASH_DELAY: Duration = Duration::from_secs(5);

/// Tells one run's console follower from the next run's.
static RUNS: AtomicU64 = AtomicU64::new(0);

/// What Core knows about a running server, for the run `run`.
pub(super) struct Watched {
    run: u64,
    pub insight: Insight,
    /// The whitelist as the game last read it, once Core had it do so.
    whitelist: Option<Vec<Entry>>,
    /// Whom Core took off it and has yet to send away.
    leaving: Vec<Account>,
}

/// Whether a server that crashed `recent` times within [`CRASH_WINDOW`], counting the crash just
/// now, may start again.
pub fn may_restart_after_crash(recent: i64) -> bool {
    recent < CRASH_LIMIT
}

impl Servers {
    /// A run started or was adopted: follow its console and tell subscribers. An adopted run
    /// printed its "Done" line before this Core read the console, so it counts as ready.
    pub(super) fn on_running(&self, id: &str, adopted: bool) {
        let run = RUNS.fetch_add(1, Ordering::Relaxed);
        self.watched().insert(
            id.into(),
            Watched {
                run,
                insight: Insight {
                    ready: adopted,
                    ..Insight::default()
                },
                whitelist: None,
                leaving: Vec::new(),
            },
        );
        let _ = self.events.send(Lifecycle::Running(id.into()));
        if let Some(me) = self.me.upgrade() {
            tokio::spawn(me.follow(id.to_owned(), run));
        }
    }

    /// A run ended: forget its console, tell subscribers, and start it again after a crash.
    /// `generation` is the server's owner-action count as it left `live`.
    pub(super) async fn ended(&self, id: &str, generation: u64) {
        self.watched().remove(id);
        let _ = self.events.send(Lifecycle::Ended(id.into()));
        if let Ok(Some(run)) = server_rows::last_ended(&self.db, id).await {
            self.after_crash(id, &run, generation).await;
        }
    }

    fn watched(&self) -> MutexGuard<'_, HashMap<String, Watched>> {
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

    /// What a running server's console said, `None` when it does not run.
    pub fn insight(&self, id: &str) -> Option<Insight> {
        self.watched()
            .get(id)
            .map(|watched| watched.insight.clone())
    }

    /// Which run of the server Core follows, `None` when it does not run. A task that outlives
    /// a run checks this before acting for it.
    pub fn run_of(&self, id: &str) -> Option<u64> {
        self.watched().get(id).map(|watched| watched.run)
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

    /// The servers that are running, not starting, stopping, or unmanaged.
    pub fn running(&self) -> Vec<String> {
        self.live()
            .iter()
            .filter(|(_, live)| live.phase == Phase::Running)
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
        self.retries().remove(id).is_some()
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
            {
                // Under the lock starts and owner actions take.
                let live = self.live();
                // Core may hold the server meanwhile, such as for a backup; the restart waits.
                let started = live
                    .get(id)
                    .is_some_and(|live| live.phase != Phase::Installing);
                if started || self.generation(id) != generation {
                    return;
                }
                if !may_restart_after_crash(recent) {
                    warn!(
                        server = %id,
                        "crashed {recent} times in 10 minutes; left stopped with its crash report"
                    );
                    self.gave_up
                        .lock()
                        .expect("not poisoned")
                        .insert(id.into());
                    return;
                }
                self.retries().insert(id.into(), (run.into(), generation));
            }
            let Some(me) = self.me.upgrade() else { return };
            let (id, run) = (id.to_owned(), run.to_owned());
            tokio::spawn(async move {
                tokio::time::sleep(CRASH_DELAY).await;
                if let Some(Err(error)) = me.retry(&id, &run).await {
                    warn!(server = %id, %error, "could not start again after a crash");
                }
            });
        })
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
            self.retries().remove(id);
            return None;
        }
        info!(server = %id, "starting again after a crash");
        // `start` takes the retry under the lock it starts with, so a stop that came first
        // wins.
        Some(self.start_inner(id, Some(run)).await)
    }

    async fn crash_restart_on(&self, id: &str) -> bool {
        restarts::get(&self.db, id)
            .await
            .is_ok_and(|restarts| restarts.crash)
    }

    /// Follow run `run`'s console until it ends: players from its lines, and Core's health
    /// check once it is ready and every [`insight::CHECK_EVERY`] after, with a look at whether the
    /// game has read its whitelist.
    async fn follow(self: Arc<Self>, id: String, run: u64) {
        let path = self.paths.console_log(&id);
        // An adopted run is ready already. A new one may have printed its "Done" line by now.
        let end = if self.insight(&id).is_some_and(|insight| insight.ready) {
            console::tail(&path, 0).map_or(0, |(_, end)| end)
        } else {
            0
        };
        let (sender, mut lines) = mpsc::channel(256);
        console::follow(path, end, sender);
        let mut check = tokio::time::interval(insight::CHECK_EVERY);
        loop {
            let ask = tokio::select! {
                line = lines.recv() => {
                    let Some(line) = line else { return };
                    let mut watched = self.watched();
                    let Some(this) = watched.get_mut(&id).filter(|this| this.run == run) else {
                        return;
                    };
                    let was_ready = this.insight.ready;
                    let action = match this.insight.read(&line, now()) {
                        Line::Joined(name) => Some(Action::PlayerJoined { name }),
                        Line::Left(name) => Some(Action::PlayerLeft { name }),
                        _ => None,
                    };
                    if let Some(action) = action {
                        self.recorder.note(ActionUser::Core {}, Some(&id), action);
                        self.list_changed();
                    }
                    !was_ready && this.insight.ready
                }
                _ = check.tick() => {
                    let mut watched = self.watched();
                    let Some(this) = watched.get_mut(&id).filter(|this| this.run == run) else {
                        return;
                    };
                    let was_frozen = this.insight.frozen;
                    this.insight.check_frozen(now());
                    if this.insight.frozen && !was_frozen {
                        warn!(server = %id, "stopped answering; marked frozen");
                        self.recorder.note(ActionUser::Core {}, Some(&id), Action::ServerFrozen {});
                    }
                    this.insight.ready
                }
            };
            if ask && self.phase(&id) == Some(Phase::Running) {
                let _ = self.tell(&id, Message::HealthCheck).await;
                let me = Arc::clone(&self);
                let id = id.clone();
                // Beside the console, whose lines are not to wait for it.
                tokio::spawn(async move { me.check_players(&id).await });
            }
        }
    }
}

#[cfg(test)]
impl Servers {
    /// Pretend a new run of the server started, as far as Core's own records go. Holding the
    /// returned shim lock keeps the watcher from ending it.
    pub(super) fn pretend_running(&self, id: &str) -> std::fs::File {
        let lock = super::shim::try_lock(&self.paths, id).unwrap().unwrap();
        self.live().insert(
            id.into(),
            super::Live {
                phase: Phase::Running,
                child: None,
            },
        );
        self.on_running(id, true);
        lock
    }

    pub(super) fn pretend_frozen(&self, id: &str) {
        if let Some(watched) = self.watched().get_mut(id) {
            watched.insight.frozen = true;
            // Nobody follows this run, so nobody finds it well again.
            watched.run = u64::MAX;
        }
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

        // The shim died before Java ran: no status file, so the run crashed.
        server_rows::start_run(&db, &server, "boot", now())
            .await
            .unwrap();
        servers.start_failed(&server, "boot").await;
        assert_eq!(
            server_rows::run_outcome(&db, "boot").await.unwrap(),
            Some(Outcome::Crashed)
        );
        assert_eq!(
            servers.retries().get(&server).map(|(run, _)| run.as_str()),
            Some("boot")
        );
        // The watcher never saw the run, and the scan finds nothing open: one restart.
        servers.scan().await.unwrap();
        assert_eq!(servers.retries().len(), 1);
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
        servers.start_failed(&server, "boot").await;
        assert_eq!(
            server_rows::run_outcome(&db, "boot").await.unwrap(),
            Some(Outcome::Crashed)
        );
        assert_eq!(
            server_rows::open_runs(&db, &server, i64::MAX)
                .await
                .unwrap(),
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
