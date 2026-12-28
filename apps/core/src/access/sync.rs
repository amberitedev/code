//! Backend sync. The backend is a phone book and a notifier: Core tells it where this Core is, on
//! start and on change, never on a timer. Two things also go twice a day: storage reports (see
//! `storage`), so the backend knows which Cores still store files, and the question who may play,
//! as word of a change can be lost.
//!
//! A call that must reach the backend is owed: [`owe`] stores it in `backend_owed` in the same
//! transaction as the change, and [`run`] sends it, retrying with backoff until the backend
//! answers. On every start and reconnect Core also reports its state, so a lost report cannot
//! leave the two apart. When the backend says this Core was removed from its account, Core
//! un-pairs and shows a new pairing code. While it is connected Core also holds the link its
//! owner's devices are introduced on (see `link`).

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

rsfx::import!({ Action, ActionUser } from "@amberite/contracts/core");
use engine::sharing::backend::{Backend, BackendCallError};
use engine::sharing::shares::{Caller, ShareBackend};
use engine::{BackendSession, BackendSessionKind, Sessions};
use rsfx::Never;
use rsfx::rpc::{Member, Rpc, Unary};
use rsfx::schedule::{Options, Schedule};
use sqlx::{SqliteConnection, SqlitePool};
use tokio::sync::watch;
use tracing::{info, warn};

use super::{
    Changed, CoreAccess, activity, link, now, owed::OwedCall, pairing,
};
use crate::{
    network::{connect::Connect, forward::Network, public_ip},
    servers::Servers,
    storage::Storage,
};

rsfx::import!({ BackendError, BackendRpcs, StateReport } from "@amberite/contracts/backend");
rsfx::import!({ Sha256 } from "@amberite/contracts/store");

/// How often Core looks for a new address.
const CHECK_EVERY: Duration = Duration::from_secs(5 * 60);
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// How often Core asks who may play when nobody said that it changed.
const ASK_EVERY: Duration = Duration::from_secs(12 * 3600);

/// Everything sync needs to know about this Core.
pub struct Sync {
    pub db: SqlitePool,
    pub http: reqwest::Client,
    pub backend_url: String,
    pub core_id: String,
    pub cert_fingerprint: String,
    /// The API port and the address it listens on.
    pub port: u16,
    pub bind: IpAddr,
    pub access: Arc<CoreAccess>,
    pub storage: Arc<Storage>,
    /// Their whitelists follow who the backend says may play.
    pub servers: Arc<Servers>,
    /// Told the join IP whenever the addresses are looked up.
    pub network: Arc<Network>,
    /// Where introduced devices connect.
    pub connect: Arc<Connect>,
    /// The engine's, which calls the backend with this Core's key.
    pub sessions: Sessions,
}

/// Owe the backend `call`, in the transaction of the change that needs it. Wake sync with
/// `CoreAccess::owed` once it commits. A report already owed is not owed twice: it sends the state
/// as it is when it goes.
pub async fn owe(
    conn: &mut SqliteConnection,
    call: &OwedCall,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO backend_owed (call, created_at, next_attempt_at) SELECT ?1, ?2, ?2 \
         WHERE NOT (?3 AND EXISTS (SELECT 1 FROM backend_owed WHERE call = ?1))",
    )
    .bind(serde_json::to_string(call).expect("calls serialize"))
    .bind(now())
    .bind(matches!(call, OwedCall::ReportState | OwedCall::ReportStorage))
    .execute(conn)
    .await?;
    Ok(())
}

/// Forget the owner and everything that came from them, in the caller's transaction: their key,
/// owed calls and every session. Send [`Changed::Everyone`] once it
/// commits. Used when the backend says this Core was removed, and by `DELETE /pairing`.
pub async fn unpair(conn: &mut SqliteConnection) -> sqlx::Result<()> {
    for statement in [
        "UPDATE core SET owner_user_id = NULL, backend_key = NULL WHERE id = 1",
        "DELETE FROM backend_owed",
        "DELETE FROM sessions",
    ] {
        sqlx::query(statement).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Where the App reaches this Core.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Addresses {
    local: String,
    public: Option<String>,
}

/// Why sync lost the backend.
#[derive(Debug)]
enum Lost {
    /// No answer, or a failure worth retrying. Sync reconnects with backoff.
    Unreachable(String),
    /// The backend no longer knows this Core.
    Removed,
}

/// How one call went wrong.
#[derive(Debug)]
enum Failure {
    Lost(Lost),
    /// The backend refused this call for good. It is dropped.
    Refused(String),
}

/// How a call to the backend failed. `CoreRemoved` means the backend no longer knows this Core. A
/// refused key is retried: only that un-pairs, so a single refusal wipes nothing. A call that
/// breaks the contract never succeeds, so it is dropped.
fn failure(error: BackendCallError) -> Failure {
    let problem = error.to_string();
    if let BackendCallError::Invalid(_) = error {
        return Failure::Refused(problem);
    }
    match error.refused() {
        Some(BackendError::CoreRemoved(_)) => Failure::Lost(Lost::Removed),
        Some(
            BackendError::InvalidCredentials(_)
            | BackendError::RateLimited(_)
            | BackendError::Unavailable(_),
        )
        | None => Failure::Lost(Lost::Unreachable(problem)),
        Some(_) => Failure::Refused(problem),
    }
}

/// How soon Core tries again to have a server follow who it is shared with. That costs the backend
/// nothing.
fn share_again() -> Schedule {
    Schedule::exponential(Duration::from_secs(10))
        .min(Schedule::spaced(Duration::from_secs(300)))
}

/// The waits between tries: 10 seconds, doubling, at most an hour.
fn backoff() -> Schedule {
    Schedule::exponential(Duration::from_secs(10))
        .min(Schedule::spaced(Duration::from_secs(3600)))
}

/// Keep the backend current for as long as Core runs: pair, connect, then send owed calls as they
/// come.
pub async fn run(sync: Arc<Sync>) {
    let (sender, addresses) = watch::channel(sync.addresses(None).await);
    tokio::spawn(Arc::clone(&sync).watch_addresses(sender));
    loop {
        let address = addresses.borrow().local.clone();
        pairing::pair(&pairing::Pairing {
            db: &sync.db,
            http: &sync.http,
            backend_url: &sync.backend_url,
            core_id: &sync.core_id,
            address: &address,
            cert_fingerprint: &sync.cert_fingerprint,
            new_code: &sync.access.new_code,
        })
        .await;
        // Paired but the key cannot be read: wait rather than spin.
        let read_key = || async { sync.key().await.ok_or(()) };
        let Ok(key) = rsfx::retry(read_key, backoff()).await else {
            continue;
        };
        // A Core just paired is new to the backend.
        sync.storage.owe_whole_report().await;
        // The link runs beside owed calls and retries on its own, so a call the backend keeps
        // failing does not keep the owner's devices from being introduced. Any one ending
        // means the backend removed this Core.
        tokio::select! {
            () = sync.serve(&key, &addresses) => {}
            () = link::hold(&sync, &key) => {}
            () = sync.follow_players(&key) => {}
        }
        sync.unpair().await;
    }
}

impl Sync {
    /// Report this Core's state, then send owed calls as they come, reconnecting with backoff
    /// whenever the backend is lost, until it says this Core was removed. Each loss starts the
    /// backoff again.
    async fn serve(&self, key: &str, addresses: &watch::Receiver<Addresses>) {
        let outage = AtomicBool::new(false);
        let lost = |problem: String| {
            let first = !outage.swap(true, Ordering::Relaxed);
            async move {
                warn!(%problem, "lost the backend, reconnecting");
                if first {
                    let lost = Action::ConnectionLost { problem };
                    activity::log(&self.db, ActionUser::Core {}, None, lost)
                        .await;
                }
            }
        };
        let connect = || async {
            let connected = self.connect(key, addresses).await;
            if let Err(Lost::Unreachable(problem)) = &connected {
                lost(problem.clone()).await;
            }
            connected
        };
        let session = || async {
            rsfx::retry(
                connect,
                Options::new()
                    .schedule(backoff())
                    .r#while(|lost| matches!(lost, Lost::Unreachable(_))),
            )
            .await?;
            if outage.swap(false, Ordering::Relaxed) {
                let restored = Action::ConnectionRestored {};
                activity::log(&self.db, ActionUser::Core {}, None, restored)
                    .await;
            }
            info!("connected to the backend");
            match self.serve_owed(key, addresses).await {
                Lost::Unreachable(problem) => {
                    lost(problem).await;
                    Ok(())
                }
                Lost::Removed => Err(Lost::Removed),
            }
        };
        // Ends only once the backend says this Core was removed.
        let _ = rsfx::repeat(session, Schedule::forever()).await;
    }

    /// Ask who may play whenever that may have changed, and have the whitelists follow, until the
    /// backend says this Core was removed.
    async fn follow_players(&self, key: &str) {
        self.access.players.notified().await;
        'ask: loop {
            let ask = || async {
                self.call(key, backend_rpcs::ListPlayerAccounts).await
            };
            let answer = rsfx::retry(
                ask,
                Options::new().schedule(backoff()).r#while(|failure| {
                    matches!(failure, Failure::Lost(Lost::Unreachable(_)))
                }),
            );
            // A change meanwhile, or the link coming back, asks at once: a retry can be an hour off.
            let answer = tokio::select! {
                answer = answer => answer,
                () = self.access.players.notified() => continue,
            };
            match answer {
                // Not cut short by a change: that would leave a server half done.
                Ok(accounts) => {
                    let asked = Instant::now();
                    let mut tries = 0;
                    while !self.servers.share_players(&accounts).await
                        && let Some(wait) = share_again().delay(tries)
                    {
                        tries += 1;
                        tokio::select! {
                            () = rsfx::clock::sleep(wait) => {}
                            () = self.access.players.notified() => continue 'ask,
                        }
                        if asked.elapsed() > ASK_EVERY {
                            continue 'ask;
                        }
                    }
                }
                Err(Failure::Lost(Lost::Removed)) => return,
                Err(failure) => {
                    warn!(?failure, "could not ask who may play");
                }
            }
            tokio::select! {
                () = rsfx::clock::sleep(ASK_EVERY) => {}
                () = self.access.players.notified() => {}
            }
        }
    }

    /// The backend key, which the engine is given too.
    async fn key(&self) -> Option<String> {
        let key: Option<String> =
            sqlx::query_scalar("SELECT backend_key FROM core WHERE id = 1")
                .fetch_optional(&self.db)
                .await
                .ok()
                .flatten()
                .flatten();
        self.sessions.set_backend_session(
            key.clone().zip(self.backend_url.parse().ok()).map(
                |(bearer, base_url)| BackendSession {
                    base_url,
                    bearer,
                    kind: BackendSessionKind::CoreKey,
                },
            ),
        );
        key
    }

    /// This Core's addresses now. A failed public lookup keeps `previous`: no answer is not a
    /// change.
    async fn addresses(&self, previous: Option<&str>) -> Addresses {
        let local = if self.bind.is_unspecified() {
            public_ip::local_ipv4()
                .map_or(IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V4)
        } else {
            self.bind
        };
        let found = if local.is_loopback() {
            None
        } else {
            public_ip::find(match local {
                IpAddr::V4(v4) => Some(v4),
                IpAddr::V6(_) => None,
            })
            .await
        };
        // Players join at the public address; a Core with none is joined on its own network.
        match found {
            Some(ip) => self.network.set_join_ip(ip),
            None if previous.is_none() => self.network.set_join_ip(local),
            None => {}
        }
        let public = found
            .map(|ip| self.url(ip))
            .or_else(|| previous.map(str::to_owned));
        Addresses {
            local: self.url(local),
            public,
        }
    }

    fn url(&self, ip: IpAddr) -> String {
        format!("https://{}", SocketAddr::new(ip, self.port))
    }

    /// Look for a new address every few minutes and owe a state report when it changed.
    async fn watch_addresses(
        self: Arc<Self>,
        sender: watch::Sender<Addresses>,
    ) {
        let check = || async {
            let previous = sender.borrow().public.clone();
            let next = self.addresses(previous.as_deref()).await;
            if *sender.borrow() == next {
                return Ok::<_, Never>(());
            }
            info!(local = %next.local, public = ?next.public, "this Core's address changed");
            sender.send_replace(next);
            let owed = async {
                let mut conn = self.db.acquire().await?;
                owe(&mut conn, &OwedCall::ReportState).await
            };
            match owed.await {
                Ok(()) => self.access.owed.notify_one(),
                Err(error) => warn!(%error, "could not owe a state report"),
            }
            Ok(())
        };
        let _ = rsfx::schedule(check, Schedule::spaced(CHECK_EVERY)).await;
    }

    /// Report this Core's state, as on every start and reconnect.
    async fn connect(
        &self,
        key: &str,
        addresses: &watch::Receiver<Addresses>,
    ) -> Result<(), Lost> {
        let result = async {
            // This report covers any already owed.
            sqlx::query("DELETE FROM backend_owed WHERE call = ?")
                .bind(
                    serde_json::to_string(&OwedCall::ReportState)
                        .expect("calls serialize"),
                )
                .execute(&self.db)
                .await
                .map_err(|error| {
                    Failure::Lost(Lost::Unreachable(error.to_string()))
                })?;
            let state = self.state(&addresses.borrow());
            self.call(key, backend_rpcs::ReportState(state)).await
        };
        match result.await {
            Ok(()) => Ok(()),
            Err(Failure::Lost(lost)) => Err(lost),
            // The backend refusing this Core's own state is not something a retry soon fixes.
            Err(Failure::Refused(problem)) => Err(Lost::Unreachable(problem)),
        }
    }

    fn state(&self, addresses: &Addresses) -> StateReport {
        StateReport {
            version: env!("CARGO_PKG_VERSION").into(),
            address: addresses.local.clone(),
            public_address: addresses.public.clone(),
            cert_fingerprint: Sha256(self.cert_fingerprint.clone()),
        }
    }

    /// Send owed calls as they come due, until the backend is lost.
    async fn serve_owed(
        &self,
        key: &str,
        addresses: &watch::Receiver<Addresses>,
    ) -> Lost {
        loop {
            // The owner removed this Core from its account through the API: pair again.
            if matches!(pairing::paired(&self.db).await, Ok(false)) {
                return Lost::Removed;
            }
            let wait = match self.send_due(key, addresses).await {
                Ok(wait) => wait,
                Err(lost) => return lost,
            };
            tokio::select! {
                () = self.access.owed.notified() => {}
                () = tokio::time::sleep(wait) => {}
            }
        }
    }

    /// Send every owed call that is due, oldest first. Returns how long until the next one is.
    async fn send_due(
        &self,
        key: &str,
        addresses: &watch::Receiver<Addresses>,
    ) -> Result<Duration, Lost> {
        let db_error =
            |error: sqlx::Error| Lost::Unreachable(error.to_string());
        loop {
            let now = now();
            // Strictly in order: a later call never overtakes one waiting to retry.
            let next: Option<(i64, String, i64, i64)> = sqlx::query_as(
                "SELECT id, call, attempts, next_attempt_at FROM backend_owed \
                 ORDER BY id LIMIT 1",
            )
            .fetch_optional(&self.db)
            .await
            .map_err(db_error)?;
            let Some((id, call, attempts, due)) = next else {
                return Ok(Duration::from_secs(86_400));
            };
            if due > now {
                return Ok(Duration::from_secs((due - now) as u64));
            }
            let current = addresses.borrow().clone();
            let sent = match serde_json::from_str(&call) {
                Ok(call) => self.send(key, &call, &current).await,
                Err(error) => {
                    Err(Failure::Refused(format!("unreadable call ({error})")))
                }
            };
            match sent {
                Ok(()) | Err(Failure::Refused(_)) => {
                    if let Err(Failure::Refused(problem)) = &sent {
                        warn!(%problem, call, "the backend refused an owed call; dropped");
                    }
                    sqlx::query("DELETE FROM backend_owed WHERE id = ?")
                        .bind(id)
                        .execute(&self.db)
                        .await
                        .map_err(db_error)?;
                }
                Err(Failure::Lost(lost)) => {
                    let attempts =
                        u32::try_from(attempts + 1).unwrap_or(u32::MAX);
                    sqlx::query(
                        "UPDATE backend_owed SET attempts = ?, next_attempt_at = ? WHERE id = ?",
                    )
                    .bind(attempts)
                    .bind(now + backoff().delay(attempts).unwrap_or_default().as_secs() as i64)
                    .bind(id)
                    .execute(&self.db)
                    .await
                    .map_err(db_error)?;
                    return Err(lost);
                }
            }
        }
    }

    async fn send(
        &self,
        key: &str,
        call: &OwedCall,
        addresses: &Addresses,
    ) -> Result<(), Failure> {
        match call {
            OwedCall::DeleteShare { share_id } => {
                // A share already gone counts as deleted.
                let shares = ShareBackend {
                    backend: self.backend(key).map_err(failure)?,
                    caller: Caller::Core,
                };
                engine::sharing::shares::delete_share(&shares, share_id)
                    .await
                    .map_err(failure)
            }
            OwedCall::ForgetPlayers {
                server_id,
                share_id,
            } => {
                let forget = backend_rpcs::ForgetPlayers {
                    server_id: server_id.clone(),
                    share_id: share_id.clone(),
                };
                self.call(key, forget).await
            }
            OwedCall::ReportState => {
                let state = self.state(addresses);
                self.call(key, backend_rpcs::ReportState(state)).await
            }
            OwedCall::ReportStorage => {
                // A store that does not answer owes a report again once it runs. A report owed
                // while one is on its way is this call still, so it goes here.
                while let Some(report) = self.storage.report().await {
                    let sent =
                        backend_rpcs::ReportStorage(report.report.clone());
                    let answer = self.call(key, sent).await?;
                    if !self.storage.answered(report, answer) {
                        break;
                    }
                }
                Ok(())
            }
        }
    }

    /// Send one call with this Core's key and return the backend's answer when it succeeded.
    async fn call<R>(
        &self,
        key: &str,
        payload: R,
    ) -> Result<R::Success, Failure>
    where
        R: Rpc<Kind = Unary> + Member<BackendRpcs>,
    {
        self.backend(key)
            .map_err(failure)?
            .call(payload)
            .await
            .map_err(failure)
    }

    fn backend(&self, key: &str) -> Result<Backend, BackendCallError> {
        let backend = Backend::new(
            &self.backend_url,
            Some(key),
            crate::daemon::USER_AGENT,
        )?;
        Ok(backend.timeout(CALL_TIMEOUT))
    }

    /// Forget the owner and everything that came from them: their key, owed calls and every
    /// session. Servers and files stay. A new owner pairs the Core again.
    async fn unpair(&self) {
        let clear = || async {
            let mut tx = crate::db::write(&self.db).await?;
            // `DELETE /pairing` un-paired already, and recorded who did.
            let paired: bool = sqlx::query_scalar(
                "SELECT owner_user_id IS NOT NULL FROM core WHERE id = 1",
            )
            .fetch_one(&mut *tx)
            .await?;
            if paired {
                activity::record(
                    &mut tx,
                    ActionUser::Core {},
                    None,
                    &Action::CoreRemoved {},
                )
                .await?;
            }
            unpair(&mut tx).await?;
            tx.commit().await
        };
        let tried = || async {
            clear()
                .await
                .inspect_err(|error| warn!(%error, "could not un-pair"))
        };
        if rsfx::retry(tried, backoff()).await.is_ok() {
            self.sessions.set_backend_session(None);
            let _ = self.access.changed.send(Changed::Everyone);
            println!(
                "\nThis Core was removed from its account. Its servers and files are untouched; pair it again to use it from the App.\n"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use engine::sharing::backend::fake::FakeBackend;
    use rsfx::rpc::rpc_group;

    use super::*;
    use crate::db;

    rsfx::import!({
        CoreRemoved, InvalidInput, Unavailable, UnavailableReason
    } from "@amberite/contracts/backend");
    use backend_rpcs::{DeleteServerShare, ForgetPlayers, ReportState};

    rpc_group!(struct CoreCalls { ReportState, ForgetPlayers, DeleteServerShare });

    /// A backend that records every call and answers from `fake`, and its URL.
    async fn backend(fake: &FakeBackend) -> String {
        let server = fake
            .server::<CoreCalls>()
            .handle(fake.handler::<ReportState>())
            .handle(fake.handler::<ForgetPlayers>())
            .handle(fake.handler::<DeleteServerShare>())
            .build()
            .unwrap();
        fake.serve(server).await
    }

    async fn sync(url: String) -> Sync {
        let db = db::memory().await;
        let core_id = db::core_id(&db).await.unwrap();
        sqlx::query(
            "UPDATE core SET owner_user_id = 'owner', backend_key = 'amc_key'",
        )
        .execute(&db)
        .await
        .unwrap();
        let keys = crate::access::keys::load(db.clone(), None).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let servers = Servers::open_for_test(
            crate::daemon::paths::Paths::new(dir.path()),
            db.clone(),
        )
        .await;
        let access = Arc::new(CoreAccess::new(db.clone(), keys));
        let network = Arc::new(Network::off(db.clone()));
        Sync {
            connect: Arc::new(
                Connect::open(
                    (Ipv4Addr::LOCALHOST, 0).into(),
                    connect::Identity::generate().unwrap(),
                    Arc::clone(&network),
                )
                .unwrap(),
            ),
            network,
            servers,
            storage: Arc::new(Storage::new(
                db.clone(),
                crate::daemon::paths::Paths::new(dir.path()),
                core_id.clone(),
                None,
                false,
                Arc::new(tokio::sync::Notify::new()),
            )),
            db,
            http: crate::network::http().build().unwrap(),
            backend_url: url,
            core_id,
            cert_fingerprint: "f".repeat(64),
            port: 16662,
            bind: IpAddr::V4(Ipv4Addr::LOCALHOST),
            access,
            sessions: Sessions::new(None),
        }
    }

    async fn owed(sync: &Sync) -> Vec<(String, i64)> {
        sqlx::query_as("SELECT call, attempts FROM backend_owed ORDER BY id")
            .fetch_all(&sync.db)
            .await
            .unwrap()
    }

    fn addresses() -> watch::Receiver<Addresses> {
        watch::channel(Addresses {
            local: "https://127.0.0.1:16662".into(),
            public: None,
        })
        .1
    }

    #[test]
    fn a_call_that_breaks_the_contract_is_dropped() {
        let failed =
            failure(BackendCallError::Invalid("too many versions".into()));
        assert!(matches!(failed, Failure::Refused(_)), "{failed:?}");
    }

    #[tokio::test]
    async fn connecting_reports_state() {
        let fake = FakeBackend::default();
        let sync = sync(backend(&fake).await).await;
        let mut conn = sync.db.acquire().await.unwrap();
        owe(&mut conn, &OwedCall::ReportState).await.unwrap();
        owe(&mut conn, &OwedCall::ReportState).await.unwrap();
        drop(conn);
        assert_eq!(
            owed(&sync).await.len(),
            1,
            "one state report is owed at most"
        );

        sync.connect("amc_key", &addresses()).await.unwrap();
        let calls = fake.calls();
        assert_eq!(fake.tags(), ["ReportState"]);
        assert_eq!(calls[0].authorization.as_deref(), Some("Bearer amc_key"));
        assert_eq!(calls[0].payload["address"], "https://127.0.0.1:16662");
        assert_eq!(calls[0].payload["certFingerprint"], "f".repeat(64));
        assert!(
            owed(&sync).await.is_empty(),
            "the report covered the owed one"
        );
    }

    #[tokio::test]
    async fn owed_calls_retry_with_backoff_until_the_backend_answers() {
        let fake = FakeBackend::default();
        fake.fail::<ForgetPlayers>(BackendError::Unavailable(Unavailable {
            reason: UnavailableReason::CoreOffline,
            message: "down".into(),
        }));
        let sync = sync(backend(&fake).await).await;
        let forget = |server_id: &str| OwedCall::ForgetPlayers {
            server_id: server_id.into(),
            share_id: None,
        };
        let mut conn = sync.db.acquire().await.unwrap();
        owe(&mut conn, &forget("s1")).await.unwrap();
        owe(&mut conn, &forget("s2")).await.unwrap();
        owe(
            &mut conn,
            &OwedCall::DeleteShare {
                share_id: "share-1".into(),
            },
        )
        .await
        .unwrap();
        drop(conn);

        // The backend fails the first call: it waits, and nothing after it overtakes it.
        let lost = sync.send_due("amc_key", &addresses()).await.unwrap_err();
        assert!(matches!(lost, Lost::Unreachable(_)));
        assert_eq!(owed(&sync).await[0].1, 1);
        let wait = sync.send_due("amc_key", &addresses()).await.unwrap();
        assert_eq!(fake.calls().len(), 1, "held behind the retry");
        assert!(
            wait > Duration::from_secs(5)
                && wait <= backoff().delay(1).unwrap()
        );

        // Once due, all go in order, and the list is empty.
        sqlx::query("UPDATE backend_owed SET next_attempt_at = 0")
            .execute(&sync.db)
            .await
            .unwrap();
        sync.send_due("amc_key", &addresses()).await.unwrap();
        assert!(owed(&sync).await.is_empty());
        let sent: Vec<_> = fake
            .calls()
            .into_iter()
            .map(|call| {
                let id =
                    call.payload.get("serverId").or(call.payload.get("id"));
                (call.tag, id.and_then(|id| id.as_str()).map(str::to_owned))
            })
            .collect();
        let sent: Vec<_> =
            sent.iter().map(|(tag, id)| (*tag, id.as_deref())).collect();
        assert_eq!(
            sent,
            [
                ("ForgetPlayers", Some("s1")),
                ("ForgetPlayers", Some("s1")),
                ("ForgetPlayers", Some("s2")),
                ("DeleteServerShare", Some("share-1")),
            ]
        );
    }

    #[tokio::test]
    async fn a_refused_call_is_dropped_and_a_removed_core_unpairs() {
        let fake = FakeBackend::default();
        fake.fail::<ReportState>(BackendError::InvalidInput(InvalidInput {
            message: "no".into(),
        }))
        .fail::<ReportState>(BackendError::CoreRemoved(
            CoreRemoved {
                message: "removed".into(),
            },
        ));
        let sync = sync(backend(&fake).await).await;
        sqlx::query(
            "INSERT INTO servers (id, port) VALUES ('s1', 25565); \
             INSERT INTO sessions VALUES ('x', x'00', 'owner', 'Laptop', 0, 0, 9999999999)",
        )
        .execute(&sync.db)
        .await
        .unwrap();
        let mut conn = sync.db.acquire().await.unwrap();
        owe(&mut conn, &OwedCall::ReportState).await.unwrap();
        drop(conn);
        sync.send_due("amc_key", &addresses()).await.unwrap();
        assert!(owed(&sync).await.is_empty(), "a refusal is never retried");

        assert_eq!(sync.key().await.as_deref(), Some("amc_key"));
        assert_eq!(sync.sessions.backend().unwrap().bearer, "amc_key");
        let mut changed = sync.access.changed.subscribe();
        let lost = sync.connect("amc_key", &addresses()).await.unwrap_err();
        assert!(matches!(lost, Lost::Removed));
        sync.unpair().await;
        assert_eq!(changed.recv().await.unwrap(), Changed::Everyone);
        assert!(sync.sessions.backend().is_none(), "the engine kept the key");
        assert_eq!(sync.key().await, None);
        let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions")
            .fetch_one(&sync.db)
            .await
            .unwrap();
        assert_eq!(sessions, 0);
        let servers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM servers")
            .fetch_one(&sync.db)
            .await
            .unwrap();
        assert_eq!(servers, 1, "servers stay");
    }

    #[test]
    fn backoff_doubles_up_to_an_hour() {
        let backoff = backoff();
        assert_eq!(backoff.delay(0), Some(Duration::from_secs(10)));
        assert_eq!(backoff.delay(1), Some(Duration::from_secs(20)));
        assert_eq!(backoff.delay(30), Some(Duration::from_secs(3600)));
    }
}
