//! The HTTP API: Axum routes, one file per resource. The same router serves Connect (see
//! `network::connect`), HTTPS and the local socket (see `access::local`).
//!
//! Routes only a Core has are `contracts::core` Endpoints, in Modrinth Hosting's shapes. A server's
//! content, share, files, icon and logs are the engine's RPCs, over Connect (`network::connect`).

pub mod activity;
pub mod backups;
pub mod console;
pub mod disk;
pub mod doctor;
pub mod eula;
pub mod events;
mod export;
pub mod follow;
pub mod health;
pub mod insight;
pub mod logs;
pub mod ops;
pub mod pairing;
pub mod performance;
pub mod properties;
pub mod servers;
pub mod sessions;
mod settings;
pub mod startup;
pub mod storage;
#[cfg(test)]
mod tests;
pub mod update;

use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    extract::{DefaultBodyLimit, FromRef},
    http::StatusCode,
    response::IntoResponse,
    routing::{MethodRouter, any, post},
};
use color_eyre::eyre::{Result, eyre};
use contracts::{ApiError, ErrorCode, core::*, server::Mount};
use engine::Engine;
use hyper_util::{
    rt::{TokioExecutor, TokioIo, TokioTimer},
    server::conn::auto::Builder,
    service::TowerToHyperService,
};
use rsfx::http::Handler as _;
use rsfx::rpc::{
    RpcSerialization, RpcServer, RpcServerOptions, serve_socket_annotated,
};
use rsfx::socket::Socket;
use serde::Deserialize;
use sqlx::SqlitePool;
use tokio::io::{AsyncRead, AsyncWrite};
use tower_http::{timeout::TimeoutLayer, trace::TraceLayer};

/// A failure on the Core's side, such as a database or disk error, described by its cause.
/// The engine failed: its error as the API's, coded as the engine classes it.
pub fn api_error(error: engine::Error) -> ApiError {
    tracing::warn!("{error:?}");
    let code = engine::error_code(&error);
    let code = ErrorCode::deserialize(serde::de::value::StrDeserializer::<
        serde::de::value::Error,
    >::new(code))
    .unwrap_or(ErrorCode::Unknown);
    ApiError::new(code, format!("{error:#}"))
}

pub fn internal(error: impl std::fmt::Display) -> ApiError {
    ApiError::new(ErrorCode::InternalError, format!("{error:#}"))
}

/// The longest a request may take, except the routes that wait on a server.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a connection may sit without a request, or take to send one's headers.
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// Bodies are capped at this; upload routes stream to disk with their own cap.
const MAX_BODY: usize = 10 * 1024 * 1024;

/// What every route can reach.
pub struct CoreState {
    pub db: SqlitePool,
    pub engine: Arc<Engine>,
    pub servers: Arc<crate::servers::Servers>,
    pub access: Arc<crate::access::CoreAccess>,
    pub backups: Arc<crate::backups::Backups>,
    /// The Core's events for `/events` sockets: power, server changes, ended ops and backup
    /// progress.
    pub events: tokio::sync::broadcast::Sender<events::CoreEvent>,
    pub update: Arc<crate::update::Updater>,
    pub network: Arc<crate::network::forward::Network>,
    pub storage: Arc<crate::storage::Storage>,
    pub consoles: Arc<events::Consoles>,
    pub ops: ops::Ops,
}

/// The router's state. Routes take `State<Arc<CoreState>>`; [`CoreCaller`](crate::access::CoreCaller)
/// finds the caller through it.
#[derive(Clone)]
pub struct Shared(pub Arc<CoreState>);

impl FromRef<Shared> for Arc<CoreState> {
    fn from_ref(shared: &Shared) -> Self {
        Arc::clone(&shared.0)
    }
}

impl FromRef<Shared> for Arc<Engine> {
    fn from_ref(shared: &Shared) -> Self {
        Arc::clone(&shared.0.engine)
    }
}

/// The engine's RPCs on this Core and its own, behind [`CoreAccess`](crate::access::CoreAccess)
/// and [`RemoteRpcs`](crate::access::RemoteRpcs): over Connect for the App, and at `/rpc` on the
/// router.
pub fn rpcs(state: &Arc<CoreState>) -> Result<RpcServer> {
    let access: Arc<dyn engine::access::Access> = state.access.clone();
    let engine = Arc::clone(&state.engine);
    let builder = RpcServer::builder::<crate::CoreRpcs>()
        // Included handlers keep this builder's options, so it repeats the engine's.
        .options(RpcServerOptions {
            disable_fatal_defects: true,
            ..RpcServerOptions::default()
        })
        .middleware(crate::access::RemoteRpcs)
        .include(|builder| engine::rpc::handlers(builder, engine, access));
    settings::handlers(builder, state)
        .build()
        .map_err(|missing| eyre!("{missing}"))
}

/// `rpc` as NDJSON POSTs, for whoever reaches the router: the CLI on the local socket, which is
/// the Core's own user, and the dev fixtures on this computer's HTTPS. A `GET` upgrades to a
/// socket of RPCs instead ([`RPC_PROTOCOL`]), as the App opens over Connect.
fn rpc_route(rpc: &RpcServer) -> MethodRouter<Shared> {
    let handler = rpc.http_handler(RpcSerialization::Ndjson);
    let socket = rpc.clone();
    post(move |request: axum::extract::Request| {
        let handler = handler.clone();
        async move {
            let (parts, body) = request.into_parts();
            let Ok(body) = axum::body::to_bytes(body, MAX_BODY).await else {
                return StatusCode::PAYLOAD_TOO_LARGE.into_response();
            };
            let request = axum::http::Request::from_parts(
                parts,
                rsfx::http::Body::full(body),
            );
            handler
                .call(request)
                .await
                .map(axum::body::Body::new)
                .into_response()
        }
    })
    .get(
        // The caller is checked before upgrading, so an ended session gets its 401; every call
        // on the socket authenticates again, as a POST does.
        move |_: crate::access::CoreCaller,
              mut request: axum::extract::Request| {
            let rpc = socket.clone();
            async move {
                use axum::http::header::{AUTHORIZATION, CONNECTION, UPGRADE};
                let asked = request
                    .headers()
                    .get(UPGRADE)
                    .is_some_and(|asked| asked == RPC_PROTOCOL);
                let upgrade = request
                    .extensions_mut()
                    .remove::<hyper::upgrade::OnUpgrade>();
                let (true, Some(upgrade)) = (asked, upgrade) else {
                    return StatusCode::UPGRADE_REQUIRED.into_response();
                };
                let mut annotations = rsfx::http::http::Extensions::new();
                if let Some(local) =
                    request.extensions().get::<crate::access::local::Local>()
                {
                    annotations.insert(*local);
                }
                if let Some(token) = request
                    .headers()
                    .get(AUTHORIZATION)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.strip_prefix("Bearer "))
                {
                    annotations
                        .insert(crate::access::SessionToken(token.to_owned()));
                }
                tokio::spawn(async move {
                    if let Ok(upgraded) = upgrade.await {
                        serve_socket_annotated(
                            rpc,
                            Socket::from_stream(TokioIo::new(upgraded)),
                            RpcSerialization::Ndjson,
                            annotations,
                        )
                        .await;
                    }
                });
                (
                    StatusCode::SWITCHING_PROTOCOLS,
                    [(UPGRADE, RPC_PROTOCOL), (CONNECTION, "upgrade")],
                )
                    .into_response()
            }
        },
    )
}

/// Every route. Each one checks its caller itself (see `access`); the network listener adds its
/// own checks on top (see `network::tls`).
pub fn router(state: Arc<CoreState>, rpc: &RpcServer) -> Router {
    timed_routes(Router::new())
        // Applies to the routes above only.
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            REQUEST_TIMEOUT,
        ))
        .merge(untimed_routes(Router::new()))
        // A call can stream or install for as long as it takes; the body is capped above.
        // Effect's HTTP protocol posts to `/rpc/`.
        .route("/rpc", rpc_route(rpc))
        .route("/rpc/", rpc_route(rpc))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        // Uploads stream to disk with their own cap: the disk's free space (`archive::room`).
        .endpoint::<InstallModpackFile, _, _>(servers::install_modpack_file)
        // The pool's store streams uploads and downloads of any size, with its own caps. It is a
        // pass-through to the `copal store` process, which mounts its own Endpoints.
        .route("/store/{*rest}", any(storage::forward))
        .layer(DefaultBodyLimit::disable())
        .with_state(Shared(state))
        .layer(TraceLayer::new_for_http().make_span_with(
            |request: &axum::extract::Request| {
                tracing::debug_span!(
                    "request",
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            },
        ))
}

/// The routes that answer within the request timeout.
fn timed_routes<M: Mount<Shared>>(mount: M) -> M {
    mount
        .endpoint::<CheckHealth, _, _>(health::get)
        .endpoint::<EventSocket, _, _>(events::socket)
        .endpoint::<SignIn, _, _>(sessions::sign_in)
        .endpoint::<ListSessions, _, _>(sessions::list)
        .endpoint::<SignOut, _, _>(sessions::sign_out)
        .endpoint::<RevokeSession, _, _>(sessions::revoke)
        .endpoint::<ListActivity, _, _>(activity::list)
        .endpoint::<ListEventLog, _, _>(activity::events)
        .endpoint::<GetPairing, _, _>(pairing::get)
        .endpoint::<RequestPairingCode, _, _>(pairing::new_code)
        .endpoint::<Unpair, _, _>(pairing::remove)
        .endpoint::<GetUpdate, _, _>(update::get)
        .endpoint::<ChangeUpdateSettings, _, _>(update::settings)
        .endpoint::<CheckForUpdate, _, _>(update::check)
        .endpoint::<RollBack, _, _>(update::rollback)
        .endpoint::<GetStorage, _, _>(storage::get)
        .endpoint::<ChangeStorage, _, _>(storage::settings)
        .endpoint::<CleanContent, _, _>(disk::clean_content)
        .endpoint::<SetContentKeepLimit, _, _>(disk::set_keep_limit)
        .endpoint::<GetEula, _, _>(eula::get)
        .endpoint::<AcceptEula, _, _>(eula::post)
        .endpoint::<GetLogs, _, _>(logs::get)
        .endpoint::<GetPerformance, _, _>(performance::get)
        .endpoint::<SetMemory, _, _>(performance::set_memory)
        .endpoint::<SetRestarts, _, _>(performance::set_restarts)
        .endpoint::<SendCommand, _, _>(console::send)
        .endpoint::<SetFlags, _, _>(performance::set_flags)
        .endpoint::<GetInsight, _, _>(insight::get)
        .endpoint::<GetMachine, _, _>(insight::machine)
        .endpoint::<ListServers, _, _>(servers::list)
        .endpoint::<CreateServer, _, _>(servers::create)
        .endpoint::<GetServer, _, _>(servers::get)
        .endpoint::<ChangeServer, _, _>(servers::change)
        .endpoint::<DeleteServer, _, _>(servers::delete)
        .endpoint::<GetStartup, _, _>(startup::get)
        .endpoint::<ChangeStartup, _, _>(startup::change)
        .endpoint::<GetProperties, _, _>(properties::get)
        .endpoint::<ChangeProperties, _, _>(properties::change)
        .endpoint::<ListBackups, _, _>(backups::list)
        .endpoint::<CreateBackup, _, _>(backups::create)
        .endpoint::<ChangeBackupOptions, _, _>(backups::change_options)
        .endpoint::<DeleteBackups, _, _>(backups::delete_many)
        .endpoint::<RenameBackup, _, _>(backups::rename)
        .endpoint::<DeleteBackup, _, _>(backups::delete)
        .endpoint::<RestoreBackup, _, _>(backups::restore)
        .endpoint::<RetryBackup, _, _>(backups::retry)
        .endpoint::<AckOperation, _, _>(backups::ack)
        .endpoint::<CancelOperation, _, _>(backups::cancel)
        .endpoint::<SetJava, _, _>(startup::set_java_path)
        // Long ops answer 202 at once and end on the socket (`ops`).
        .endpoint::<ListOps, _, _>(ops::list)
        .endpoint::<ChangePower, _, _>(servers::power)
        .endpoint::<CheckReachability, _, _>(insight::check)
        .endpoint::<InstallLoader, _, _>(servers::install)
}

/// The `untimed` routes but uploads: each answers once its work is done.
fn untimed_routes<M: Mount<Shared>>(mount: M) -> M {
    mount
        // An update answers once it is installed, just before the Core restarts into it.
        .endpoint::<InstallUpdate, _, _>(update::apply)
        // A push uploads the server's files and waits for the store to confirm them.
        .endpoint::<ShareServer, _, _>(servers::share)
        // Following an instance reads its share's version first.
        .endpoint::<FollowInstance, _, _>(follow::follow)
        // Asks the router and the backend, and measures folders, now.
        .endpoint::<GetDoctor, _, _>(doctor::get)
        .endpoint::<GetDiskUsage, _, _>(disk::get)
        // Downloads stream for as long as they take.
        .endpoint::<DownloadBackup, _, _>(backups::download_backup)
        .endpoint::<DownloadWorld, _, _>(backups::download_world)
        .endpoint::<ExportModpack, _, _>(export::export_mrpack)
}

/// Serve HTTP/1 or HTTP/2, with upgrades for the `/events` socket, on one connection. A connection
/// that sends no request for [`IDLE_TIMEOUT`] is closed.
pub async fn serve_connection<I>(io: I, router: Router) -> Result<()>
where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let mut builder = Builder::new(TokioExecutor::new());
    builder
        .http1()
        .timer(TokioTimer::new())
        .header_read_timeout(IDLE_TIMEOUT);
    builder
        .serve_connection_with_upgrades(
            TokioIo::new(io),
            TowerToHyperService::new(router),
        )
        .await
        .map_err(|error| eyre!("{error}"))
}
