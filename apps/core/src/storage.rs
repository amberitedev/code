//! Core's side of the store ([`sharing_storage`]): keep `copal store` running, restarting it when
//! it dies, forward `/store/...` to it, keep it to the owner's settings over its local API, and
//! report what it holds to the backend (`ReportStorage`, sent by `access::sync`).
//!
//! The store always runs. The owner's setting only says whether this Core offers storage to
//! other people's shares; off, the Core runs privately and the backend places only its owner's
//! shares here, which the store still holds and Core still reports.
//!
//! In development the store runs as the account running Core. Running it as an OS account of its
//! own, with a folder Core cannot read, is the install-time follow-up the design asks for.

use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    Json,
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderValue, Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use shared::{ApiError, ErrorCode};

rsfx::import!({ StorageStatus } from "@amberite/contracts/core");
use futures::StreamExt;
use hyper_util::{
    client::legacy::{Client as HttpClient, connect::HttpConnector},
    rt::TokioExecutor,
};
use rsfx::http_api::HttpApiClient;
use rsfx::import;
use rsfx::sql_sqlite::SqliteClient;
use sharing_storage::local::{Caps, Client, Status};
use sqlx::SqlitePool;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{Notify, watch},
};
use tracing::{info, warn};

import!({ HeldVersion, Sha256, StoreApi, UploadStatus } from "@amberite/contracts/store");
use store_api::{PullVersionHeaders, PullVersionParams};

rsfx::import!({
    PullOrder, StorageAnswer, StorageReport
} from "@amberite/contracts/backend");

use crate::{
    access::{owed::OwedCall, sync},
    api::internal,
    backups::space,
    daemon::paths::Paths,
};

const GIB: u64 = 1024 * 1024 * 1024;
/// How long the store has to say where it listens.
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// Reports after uploads wait this long, so a burst of them makes one. Pushes wait it out too.
const REPORT_DEBOUNCE: Duration = Duration::from_millis(500);
/// How often everything is reported. Between those only changes are, and the backend sends what
/// there is to drop and pull over the link, at once or as it comes up.
const REPORT_EVERY: Duration = Duration::from_secs(12 * 3600);
/// How long after a failed pull the backend is asked what to pull again.
const PULL_AGAIN_AFTER: Duration = Duration::from_secs(3600);
/// How long an upload's answer waits for the backend to know of it.
const CONFIRM_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a version that just came is kept whatever the backend says. An order to drop it may have
/// been sent before the push that brought it back, and that push may count on this copy alone.
const JUST_CAME: Duration = Duration::from_secs(30);
/// The most a store's answer to an upload weighs: a version's object hashes.
const MAX_UPLOAD_ANSWER: usize = 4 * 1024 * 1024;
/// Headers about one connection, which a proxy must not pass on.
const HOP_HEADERS: [&str; 8] = [
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
];

/// The store's local API, over the pipes of the running `copal store`.
type Local = Client<ChildStdin, ChildStdout>;

/// The cap when the owner set none: a tenth of the free space, at most 20 GiB and at least
/// 10 GiB.
fn default_cap(free: u64) -> u64 {
    (free / 10).clamp(10 * GIB, 20 * GIB)
}

/// The owner's storage settings, as the `core` table keeps them.
#[derive(Debug, Clone, Copy)]
struct Settings {
    /// Offer storage to other people's shares.
    enabled: bool,
    cap: u64,
    egress_cap: u64,
}

/// The running store, while there is one.
#[derive(Clone)]
struct Running {
    port: u16,
    local: Arc<Local>,
}

/// What the backend was told of the store.
#[derive(Default)]
struct Reports {
    /// How many were made. Each is named by its number.
    made: u64,
    /// The last one somebody needs, which may not be made yet.
    wanted: u64,
    /// How often a report of everything was called for.
    resets: u64,
    /// `resets` as the last answered report of everything was made. The backend knows `held` while
    /// they are the same, and a report is of the changes to that.
    known: Option<u64>,
    held: HashSet<String>,
    /// Versions to name again though the backend knows they are held, as a new push may use one,
    /// each up to the report of this number.
    again: HashMap<String, u64>,
    /// When each version of the last [`JUST_CAME`] was uploaded or pulled.
    came: HashMap<String, Instant>,
}

impl Reports {
    /// What a report of a store holding `versions` names: those and no list of what is gone, or
    /// only the changes once the backend knows the rest.
    fn changes(
        &self,
        mut versions: Vec<HeldVersion>,
    ) -> (Vec<HeldVersion>, Option<Vec<Sha256>>) {
        if self.known != Some(self.resets) {
            return (versions, None);
        }
        let held = roots(&versions);
        versions.retain(|HeldVersion { root, .. }| {
            !self.held.contains(&root.0) || self.again.contains_key(&root.0)
        });
        let gone = self.held.difference(&held).cloned().map(Sha256);
        (versions, Some(gone.collect()))
    }

    fn came(&mut self, root: String) {
        self.came.retain(|_, at| at.elapsed() < JUST_CAME);
        self.came.insert(root, Instant::now());
    }

    /// The backend said to drop `dropped` and no longer counts them as held, so a store that has one
    /// again is news.
    fn forget(&mut self, dropped: &[String]) {
        for root in dropped {
            self.held.remove(root);
        }
    }

    /// The backend answered `report`, and to drop `dropped`. Whether somebody needs a later one.
    fn answered(&mut self, report: Report, dropped: &[String]) -> bool {
        if report.report.gone.is_none() {
            self.known = Some(report.resets);
        }
        self.held = report.held;
        self.forget(dropped);
        self.again.retain(|_, number| *number > report.number);
        self.wanted > report.number
    }
}

fn roots(versions: &[HeldVersion]) -> HashSet<String> {
    versions
        .iter()
        .map(|version| version.root.0.clone())
        .collect()
}

/// A report on its way to the backend.
pub struct Report {
    pub report: StorageReport,
    number: u64,
    resets: u64,
    held: HashSet<String>,
}

pub struct Storage {
    db: SqlitePool,
    paths: Paths,
    core_id: String,
    backend_url: Option<String>,
    /// Installed as a service, which the backend requires of a Core holding others' files.
    service: bool,
    default_cap: u64,
    running: watch::Sender<Option<Running>>,
    /// A forwarded upload may have stored something.
    stored: Notify,
    /// Wakes backend sync (`CoreAccess::owed`).
    owed: Arc<Notify>,
    pulling: Mutex<HashSet<String>>,
    /// A failed pull waits to ask the backend again, for all of them.
    pulls_again: AtomicBool,
    reports: Mutex<Reports>,
    /// The number of the last report the backend answered.
    answered: watch::Sender<u64>,
    forwarder: HttpClient<HttpConnector, Body>,
    pull: rsfx::http::HttpClient,
}

impl Storage {
    pub fn new(
        db: SqlitePool,
        paths: Paths,
        core_id: String,
        backend_url: Option<String>,
        service: bool,
        owed: Arc<Notify>,
    ) -> Self {
        let free = space::free(&paths.store())
            .or_else(|_| space::free(paths.root()))
            .unwrap_or(0);
        Self {
            db,
            paths,
            core_id,
            backend_url,
            service,
            default_cap: default_cap(free),
            running: watch::channel(None).0,
            stored: Notify::new(),
            owed,
            pulling: Mutex::default(),
            pulls_again: AtomicBool::new(false),
            reports: Mutex::default(),
            answered: watch::channel(0).0,
            forwarder: HttpClient::builder(TokioExecutor::new()).build_http(),
            pull: rsfx::http::HttpClient::new(),
        }
    }

    /// The backend's root, unless none is set.
    pub fn backend_url(&self) -> Option<&str> {
        self.backend_url.as_deref()
    }

    /// Run the store, and report to the backend after uploads and twice a day.
    pub fn start(self: &Arc<Self>) {
        tokio::spawn(Arc::clone(self).supervise());
        let storage = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                storage.stored.notified().await;
                tokio::time::sleep(REPORT_DEBOUNCE).await;
                storage.owe_report().await;
            }
        });
        let storage = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(REPORT_EVERY).await;
                storage.owe_whole_report().await;
            }
        });
    }

    async fn settings(&self) -> sqlx::Result<Settings> {
        let (enabled, cap, egress_cap): (bool, Option<i64>, i64) = sqlx::query_as(
            "SELECT storage_enabled, storage_cap, storage_egress_cap FROM core WHERE id = 1",
        )
        .fetch_one(&self.db)
        .await?;
        Ok(Settings {
            enabled,
            cap: cap.map_or(self.default_cap, |cap| cap.max(0) as u64),
            egress_cap: egress_cap.max(0) as u64,
        })
    }

    fn port(&self) -> Option<u16> {
        self.running.borrow().as_ref().map(|running| running.port)
    }

    /// Keep the store running: start it, and start it again with backoff when it exits.
    async fn supervise(self: Arc<Self>) {
        let mut failures = 0u32;
        loop {
            let settings = match self.settings().await {
                Ok(settings) => settings,
                Err(error) => {
                    warn!(%error, "could not read the storage settings");
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    continue;
                }
            };
            let started = Instant::now();
            let (mut child, running) = match self.spawn(settings).await {
                Ok(started) => started,
                Err(error) => {
                    failures += 1;
                    warn!(%error, "could not start the store");
                    tokio::time::sleep(backoff(failures)).await;
                    continue;
                }
            };
            info!(port = running.port, "the store for shared files is running");
            let local = Arc::clone(&running.local);
            self.running.send_replace(Some(running));
            // Caps changed while the store started reached no running store: pass them now.
            if let Ok(now) = self.settings().await
                && (now.cap, now.egress_cap)
                    != (settings.cap, settings.egress_cap)
                && let Err(error) = local
                    .config(Caps {
                        cap: now.cap,
                        egress_cap: now.egress_cap,
                    })
                    .await
            {
                warn!(%error, "could not pass the new caps to the store");
            }
            if self.store_status().await.is_some() {
                self.owe_whole_report().await;
            }
            let status = child.wait().await;
            warn!(?status, "the store stopped");
            self.running.send_replace(None);
            failures = if started.elapsed() > Duration::from_secs(60) {
                1
            } else {
                failures + 1
            };
            tokio::time::sleep(backoff(failures)).await;
        }
    }

    /// Start `copal store` and connect to its local API.
    async fn spawn(
        &self,
        settings: Settings,
    ) -> std::io::Result<(Child, Running)> {
        let mut command = Command::new(std::env::current_exe()?);
        command
            .arg("store")
            .arg("--data-dir")
            .arg(self.paths.store())
            .args(["--core-id", &self.core_id])
            .args([
                "--backend-url",
                self.backend_url.as_deref().unwrap_or("none"),
            ])
            .args(["--cap", &settings.cap.to_string()])
            .args(["--egress-cap", &settings.egress_cap.to_string()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // Core may have no console; the store must not open one.
        #[cfg(windows)]
        command.creation_flags(
            windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
        );
        // A local backend means local Cores, whose addresses are private.
        if self
            .backend_url
            .as_deref()
            .is_some_and(|url| url.starts_with("http://"))
        {
            command.arg("--allow-private-sources");
        }
        let mut child = command.spawn()?;
        // The store's log goes into Core's.
        let stderr = child.stderr.take().expect("stderr is piped");
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                info!(target: "copal::store", "{line}");
            }
        });
        let stdin = child.stdin.take().expect("stdin is piped");
        let stdout = child.stdout.take().expect("stdout is piped");
        let connected =
            tokio::time::timeout(START_TIMEOUT, Client::connect(stdin, stdout))
                .await
                .unwrap_or_else(|_| {
                    Err(std::io::Error::other(
                        "the store did not say where it listens in time",
                    ))
                });
        match connected {
            Ok((local, port)) => Ok((
                child,
                Running {
                    port,
                    local: Arc::new(local),
                },
            )),
            Err(error) => {
                let _ = child.kill().await;
                Err(error)
            }
        }
    }

    /// The running store. One that is starting, as right after Core starts, gets a few seconds to
    /// come up first: the backend's orders may come before it.
    async fn running(&self) -> Result<Running, String> {
        let mut running = self.running.subscribe();
        let _ = tokio::time::timeout(
            Duration::from_secs(10),
            running.wait_for(Option::is_some),
        )
        .await;
        let running = running.borrow().clone();
        running.ok_or_else(|| "the store is not running".into())
    }

    /// The running store's local API ([`Self::running`]).
    async fn local(&self) -> Result<Arc<Local>, String> {
        self.running().await.map(|running| running.local)
    }

    /// What the store holds, or `None` when it does not answer. Never waits for a store that is
    /// not running, so the owner's storage settings answer while it is down.
    async fn store_status(&self) -> Option<Status> {
        let running = self.running.borrow().clone();
        let status = match running {
            Some(running) => running.local.status().await,
            None => Err("the store is not running".into()),
        };
        status
            .inspect_err(|error| {
                warn!(%error, "the store did not answer its status");
            })
            .ok()
    }

    /// What `GetStorage` answers.
    pub async fn status(&self) -> Result<StorageStatus, ApiError> {
        let settings = self.settings().await.map_err(internal)?;
        let running = self.store_status().await;
        let free = match &running {
            Some(status) => status.free,
            None => space::free(&self.paths.store()).unwrap_or(0),
        };
        Ok(StorageStatus {
            enabled: settings.enabled,
            cap: settings.cap,
            egress_cap: settings.egress_cap,
            used: running.as_ref().map_or(0, |status| status.used),
            free,
            egress_today: running
                .as_ref()
                .map_or(0, |status| status.egress_today),
            service: self.service,
            versions: running
                .as_ref()
                .map_or(0, |status| status.versions.len() as u64),
        })
    }

    /// After each change of the storage settings, pass the caps to the running store and tell
    /// the backend. A store that is not running starts with the new caps.
    pub fn follow(self: &Arc<Self>, sql: &SqliteClient) {
        let storage = Arc::clone(self);
        let changes = crate::settings::changes(sql, |settings| {
            (
                settings.storage_enabled,
                settings.storage_cap,
                settings.storage_egress_cap,
            )
        });
        tokio::spawn(async move {
            let mut changes = std::pin::pin!(changes);
            while changes.next().await.is_some() {
                storage.settings_changed().await;
            }
        });
    }

    async fn settings_changed(&self) {
        let running = self.running.borrow().clone();
        if let Some(running) = running
            && let Ok(settings) = self.settings().await
            && let Err(error) = running
                .local
                .config(Caps {
                    cap: settings.cap,
                    egress_cap: settings.egress_cap,
                })
                .await
        {
            warn!(%error, "could not pass the new caps to the store");
        }
        self.owe_whole_report().await;
    }

    fn reports(&self) -> std::sync::MutexGuard<'_, Reports> {
        self.reports.lock().expect("not poisoned")
    }

    /// Owe the backend a report of everything the store holds.
    pub async fn owe_whole_report(&self) {
        self.reports().resets += 1;
        self.owe_report().await;
    }

    /// Owe the backend a storage report. A Core without a backend reports nothing.
    pub async fn owe_report(&self) {
        if self.backend_url.is_none() {
            return;
        }
        {
            let mut reports = self.reports();
            reports.wanted = reports.made + 1;
        }
        let owed = async {
            let mut conn = self.db.acquire().await?;
            sync::owe(&mut conn, &OwedCall::ReportStorage).await
        };
        match owed.await {
            Ok(()) => self.owed.notify_one(),
            Err(error) => warn!(%error, "could not owe a storage report"),
        }
    }

    /// What `ReportStorage` sends now: what the store holds, whether or not this Core offers
    /// storage to others, or only what changed of it once the backend knows the rest. `None` while
    /// the store does not answer: its next start owes a report again.
    pub async fn report(&self) -> Option<Report> {
        // Counted before the store is read: whoever waits for a later report finds what they
        // stored before that in it.
        let number = {
            let mut reports = self.reports();
            reports.made += 1;
            reports.made
        };
        let settings = self.settings().await.ok()?;
        let status = self.store_status().await?;
        let held = roots(&status.versions);
        let reports = self.reports();
        let (versions, gone) = reports.changes(status.versions);
        let resets = reports.resets;
        drop(reports);
        Some(Report {
            report: StorageReport {
                enabled: settings.enabled,
                service: self.service,
                cap: status.cap,
                used: status.used,
                free: status.free,
                egress_cap: status.egress_cap,
                egress_today: status.egress_today,
                versions,
                gone,
            },
            number,
            resets,
            held,
        })
    }

    /// The backend answered `report`. Whether somebody still needs a later one.
    pub fn answered(
        self: &Arc<Self>,
        report: Report,
        answer: StorageAnswer,
    ) -> bool {
        let number = report.number;
        let wanted = self.reports().answered(report, &answer.drop);
        self.answered.send_replace(number);
        self.follow_orders(answer.drop, answer.pull);
        wanted
    }

    /// Wait until the backend knows the store holds the version `root`, which it now does. False
    /// when it does not in time.
    async fn confirm(&self, root: String) -> bool {
        if self.backend_url.is_none() {
            return false;
        }
        let number = {
            let mut reports = self.reports();
            let number = reports.made + 1;
            reports.came(root.clone());
            reports.again.insert(root, number);
            number
        };
        self.stored.notify_one();
        let mut answered = self.answered.subscribe();
        let told = answered.wait_for(|answered| *answered >= number);
        matches!(tokio::time::timeout(CONFIRM_TIMEOUT, told).await, Ok(Ok(_)))
    }

    /// Those of `drop` that are not on their way here and did not just come.
    fn droppable(&self, mut drop: Vec<String>) -> Vec<String> {
        let pulling = self.pulling.lock().expect("not poisoned");
        let reports = self.reports();
        drop.retain(|root| {
            let came = reports.came.get(root);
            !pulling.contains(root)
                && came.is_none_or(|at| at.elapsed() >= JUST_CAME)
        });
        drop
    }

    /// Do what the backend says: drop versions and pull others, in the background. A finished pull
    /// owes a report of its own.
    pub fn follow_orders(
        self: &Arc<Self>,
        drop: Vec<String>,
        pull: Vec<PullOrder>,
    ) {
        if drop.is_empty() && pull.is_empty() {
            return;
        }
        let storage = Arc::clone(self);
        let made = {
            let mut reports = self.reports();
            reports.forget(&drop);
            reports.made
        };
        // Before the task runs, so an earlier order to drop one of these passes it over.
        let pull: Vec<_> = {
            let mut pulling = self.pulling.lock().expect("not poisoned");
            pull.into_iter()
                .filter(|order| pulling.insert(order.root.clone()))
                .collect()
        };
        tokio::spawn(async move {
            if !drop.is_empty() {
                let ordered = drop.len();
                let dropped = match storage.local().await {
                    Ok(local) => {
                        let drop = storage.droppable(drop);
                        if drop.len() < ordered {
                            tokio::spawn(Arc::clone(&storage).ask_again());
                        }
                        local.drop_versions(drop).await
                    }
                    Err(error) => Err(error),
                };
                if let Err(error) = dropped {
                    warn!(%error, "could not drop versions");
                }
                // A report made meanwhile may have named what is now dropped.
                if storage.reports().made > made {
                    storage.owe_report().await;
                }
            }
            for order in pull {
                tokio::spawn(Arc::clone(&storage).pull(order));
            }
        });
    }

    /// The answer to a report of everything names a version kept by [`JUST_CAME`] if it is still to go.
    async fn ask_again(self: Arc<Self>) {
        tokio::time::sleep(JUST_CAME).await;
        self.owe_whole_report().await;
    }

    async fn pull(self: Arc<Self>, order: PullOrder) {
        let complete = async {
            let root =
                shared::Hash::parse(&order.root).ok_or("not a version")?;
            let port = self.running().await?.port;
            let store = StoreApi::client(HttpApiClient::with_http_client(
                format!("http://127.0.0.1:{port}"),
                self.pull.clone(),
            ));
            store
                .pull_version(
                    PullVersionParams { root: root.into() },
                    PullVersionHeaders {
                        authorization: Some(format!("Bearer {}", order.ticket)),
                        x_forwarded_for: None,
                    },
                )
                .await
                .map(|pulled| pulled.complete)
                .map_err(|error| error.to_string())
        };
        let result: Result<bool, String> = complete.await;
        if matches!(result, Ok(true)) {
            self.reports().came(order.root.clone());
        }
        self.pulling
            .lock()
            .expect("not poisoned")
            .remove(&order.root);
        match result {
            Ok(true) => {
                info!(root = %order.root, "pulled a version");
                return self.owe_report().await;
            }
            Ok(false) => warn!(root = %order.root, "a pull ended incomplete"),
            Err(error) => warn!(root = %order.root, %error, "a pull failed"),
        }
        if self.pulls_again.swap(true, Ordering::Relaxed) {
            return;
        }
        tokio::time::sleep(PULL_AGAIN_AFTER).await;
        self.pulls_again.store(false, Ordering::Relaxed);
        self.owe_whole_report().await;
    }

    /// Forward a request under `/store/` to the store as it is, with `caller` as
    /// `X-Forwarded-For`, and stream the answer back. Core reads only the answer to an upload, to
    /// add whether the backend knows of the version.
    pub async fn forward(&self, request: Request, caller: IpAddr) -> Response {
        match self.port() {
            Some(port) => self.forward_to(port, request, caller).await,
            None => unavailable(
                "This Core's storage is not running. Try again shortly.",
            ),
        }
    }

    /// The store's `answer` to an upload of the version `root`, once the backend knows the store
    /// has it whole.
    async fn upload_answer(&self, root: String, answer: Bytes) -> Bytes {
        let Ok(mut status) = serde_json::from_slice::<UploadStatus>(&answer)
        else {
            return answer;
        };
        if !status.complete {
            return answer;
        }
        status.confirmed = Some(self.confirm(root).await);
        serde_json::to_vec(&status).map_or(answer, Bytes::from)
    }

    async fn forward_to(
        &self,
        port: u16,
        mut request: Request,
        caller: IpAddr,
    ) -> Response {
        let path = request
            .uri()
            .path_and_query()
            .map_or("/", |path| path.as_str())
            .to_owned();
        let uploading = (request.method() == Method::POST)
            .then(|| uploading(request.uri().path()))
            .flatten();
        *request.uri_mut() =
            Uri::try_from(format!("http://127.0.0.1:{port}{path}"))
                .expect("a path Core received is a valid URI");
        let headers = request.headers_mut();
        for name in HOP_HEADERS {
            headers.remove(name);
        }
        headers.remove(header::HOST);
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_str(&caller.to_string())
                .expect("an IP is a valid header"),
        );
        match self.forwarder.request(request).await {
            Ok(response) => {
                let (mut parts, body) = response.into_parts();
                for name in HOP_HEADERS {
                    parts.headers.remove(name);
                }
                let mut body = Body::new(body);
                if let Some(root) =
                    uploading.filter(|_| parts.status.is_success())
                {
                    match axum::body::to_bytes(body, MAX_UPLOAD_ANSWER).await {
                        Ok(answer) => {
                            parts.headers.remove(header::CONTENT_LENGTH);
                            body = Body::from(
                                self.upload_answer(root, answer).await,
                            );
                        }
                        Err(error) => {
                            warn!(%error, "the store's answer to an upload broke off");
                            return unavailable(
                                "This Core's storage did not answer. Try again shortly.",
                            );
                        }
                    }
                }
                Response::from_parts(parts, body)
            }
            Err(error) => {
                warn!(%error, "the store did not answer a forwarded request");
                unavailable(
                    "This Core's storage did not answer. Try again shortly.",
                )
            }
        }
    }
}

/// The version a `POST` to `path` sends objects of, or asks which are missing.
fn uploading(path: &str) -> Option<String> {
    let version = path.strip_prefix("/store/versions/")?;
    let root = version.strip_suffix("/have").unwrap_or(version);
    shared::Hash::parse(root).map(|root| root.to_string())
}

fn unavailable(description: &str) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(ApiError::new(ErrorCode::Conflict, description)),
    )
        .into_response()
}

/// Wait before starting the store again after `failures` failed starts in a row: 2 seconds,
/// doubling, at most five minutes.
fn backoff(failures: u32) -> Duration {
    Duration::from_secs((1u64 << failures.min(9)).min(300))
}

#[cfg(test)]
pub mod tests {
    use std::collections::BTreeSet;

    use axum::{Router, http::HeaderMap, routing::any};
    use http_body_util::BodyExt;

    use super::*;
    use crate::db;

    /// Storage that is never started, as tests use it.
    pub async fn storage(dir: &std::path::Path) -> Arc<Storage> {
        let db = db::memory().await;
        let core_id = db::core_id(&db).await.unwrap();
        Arc::new(Storage::new(
            db,
            Paths::new(dir),
            core_id,
            None,
            false,
            Arc::new(Notify::new()),
        ))
    }

    #[test]
    fn the_default_cap_is_a_tenth_of_free_space_within_bounds() {
        assert_eq!(default_cap(0), 10 * GIB);
        assert_eq!(default_cap(150 * GIB), 15 * GIB);
        assert_eq!(default_cap(1000 * GIB), 20 * GIB);
    }

    #[test]
    fn a_report_names_only_what_the_backend_does_not_know() {
        let held = |names: &[&str]| {
            let version = |name: &&str| HeldVersion {
                root: Sha256((*name).into()),
                bytes: 1,
            };
            names.iter().map(version).collect::<Vec<_>>()
        };
        let mut reports = Reports::default();
        // Sends a report of a store holding `names`, and answers what it named.
        let send = |reports: &mut Reports, names: &[&str]| {
            reports.made += 1;
            let (versions, gone) = reports.changes(held(names));
            let report = Report {
                report: StorageReport {
                    enabled: true,
                    service: true,
                    cap: 0,
                    used: 0,
                    free: 0,
                    egress_cap: 0,
                    egress_today: 0,
                    versions: versions.clone(),
                    gone: gone.clone(),
                },
                number: reports.made,
                resets: reports.resets,
                held: roots(&held(names)),
            };
            let named = (
                roots(&versions).into_iter().collect::<BTreeSet<_>>(),
                gone.map(|gone| gone.into_iter().map(|root| root.0).collect()),
            );
            (report, named)
        };
        let set = |names: &[&str]| {
            names
                .iter()
                .map(ToString::to_string)
                .collect::<BTreeSet<_>>()
        };
        let list = |names: &[&str]| -> Option<Vec<String>> {
            Some(names.iter().map(ToString::to_string).collect())
        };

        let (report, named) = send(&mut reports, &["a", "b"]);
        assert_eq!(named, (set(&["a", "b"]), None), "the first is of it all");
        reports.answered(report, &["b".into()]);

        let (report, named) = send(&mut reports, &["c"]);
        assert_eq!(named, (set(&["c"]), list(&["a"])), "then only changes");
        // Another push of `c`'s files waits for a report made after it.
        reports.again.insert("c".into(), reports.made + 1);
        reports.answered(report, &[]);
        let (report, named) = send(&mut reports, &["c"]);
        assert_eq!(named, (set(&["c"]), list(&[])));
        reports.answered(report, &[]);
        assert_eq!(send(&mut reports, &["c"]).1, (set(&[]), list(&[])));
        // Dropped on the link and uploaded again since, so it is new to the backend.
        reports.forget(&["c".into()]);
        assert_eq!(send(&mut reports, &["c"]).1, (set(&["c"]), list(&[])));

        reports.resets += 1;
        assert_eq!(send(&mut reports, &["c"]).1, (set(&["c"]), None));
    }

    #[tokio::test]
    async fn a_late_order_to_drop_spares_what_came_since() {
        let dir = tempfile::tempdir().unwrap();
        let storage = storage(dir.path()).await;
        storage.reports().came("pushed again".into());
        let earlier = Instant::now().checked_sub(JUST_CAME).unwrap();
        storage
            .reports()
            .came
            .insert("came earlier".into(), earlier);
        storage.pulling.lock().unwrap().insert("pulling".into());
        let order = ["pushed again", "came earlier", "pulling", "old"];
        let dropped = storage.droppable(order.map(String::from).to_vec());
        assert_eq!(dropped, ["came earlier", "old"]);
    }

    #[tokio::test]
    async fn requests_are_forwarded_with_the_caller_s_address() {
        let dir = tempfile::tempdir().unwrap();
        let storage = storage(dir.path()).await;
        let request = || {
            Request::builder()
                .method(Method::POST)
                .uri("/store/versions/x?y=1")
                .header("x-forwarded-for", "1.1.1.1")
                .body(Body::from("the body"))
                .unwrap()
        };
        let stopped = storage
            .forward(request(), IpAddr::from([203, 0, 113, 5]))
            .await;
        assert_eq!(stopped.status(), StatusCode::SERVICE_UNAVAILABLE);

        let echo = Router::new().fallback(any(
            |uri: Uri, headers: HeaderMap, body: String| async move {
                format!(
                    "{uri} {} {body}",
                    headers["x-forwarded-for"].to_str().unwrap()
                )
            },
        ));
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, echo).await });
        let response = storage
            .forward_to(port, request(), IpAddr::from([203, 0, 113, 5]))
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body, "/store/versions/x?y=1 203.0.113.5 the body");
    }
}
