//! The Core's API: `CoreRpcs` at `/rpc` (see `rpcs`), its big files as `CoreFilesApi` at `/files`,
//! and the pool's store at `/store`. The same router serves Connect (see `network::connect`),
//! HTTPS and the local socket (see `access::local`).

mod activity;
mod backups;
mod console;
pub mod disk;
pub mod doctor;
pub mod eula;
mod files;
pub mod follow;
mod health;
pub mod insight;
pub mod logs;
pub mod pairing;
mod performance;
mod properties;
mod servers;
mod sessions;
mod settings;
mod startup;
mod storage;
#[cfg(test)]
mod tests;
mod update;

use std::{fmt::Display, ops::Deref, sync::Arc, time::Duration};

use axum::{
    Router,
    http::StatusCode,
    response::IntoResponse,
    routing::{MethodRouter, any, post},
};
use color_eyre::eyre::{Result, eyre};
use contracts::{ApiError, ErrorCode, RPC_PROTOCOL, TICKET_HEADER};
use engine::Engine;
use engine::access::Access as _;
use futures::{Stream, StreamExt, TryStreamExt, future::BoxFuture, stream};
use hyper_util::{
    rt::{TokioExecutor, TokioIo, TokioTimer},
    server::conn::auto::Builder,
    service::TowerToHyperService,
};
use rsfx::http::Handler as _;
use rsfx::rpc::{
    Failure, RpcContext, RpcSerialization, RpcServer, RpcServerOptions,
    serve_socket_annotated,
};
use rsfx::socket::Socket;
use sqlx::SqlitePool;
use tokio::io::{AsyncRead, AsyncWrite};
use tower_http::trace::TraceLayer;

use crate::{
    CoreRpcs,
    access::{Caller, Peer, SessionToken, fresh_ticket, local::Local},
    servers::ServerError,
};

pub use console::Consoles;

rsfx::import!({ EngineError, Forbidden, InvalidInput, SessionEnded } from "@amberite/contracts/engine");
rsfx::import!({ FreshTicketNeeded } from "@amberite/contracts/settings");
rsfx::import!({
    EulaNotAccepted, NoPorts, ServerBusy, ServerNotFound, ServerState, StartFailed
} from "@amberite/contracts/core");

impl From<ServerError> for ApiError {
    fn from(error: ServerError) -> Self {
        let code = match &error {
            ServerError::NotFound(_) => ErrorCode::NotFound,
            ServerError::AlreadyRunning => ErrorCode::AlreadyRunning,
            ServerError::Installing => ErrorCode::Installing,
            ServerError::Unmanaged => ErrorCode::NotManaged,
            ServerError::NoPorts => ErrorCode::NoPorts,
            ServerError::Eula => ErrorCode::EulaNotAccepted,
            ServerError::NotRunning
            | ServerError::Starting
            | ServerError::BackingUp
            | ServerError::NotReady(_)
            | ServerError::Shim(_) => ErrorCode::Conflict,
            ServerError::StartFailed(_) | ServerError::Other(_) => {
                ErrorCode::InternalError
            }
        };
        Self::new(code, format!("{error:#}"))
    }
}

/// The engine failed in one of the Core's internals: its error as theirs, coded as the engine
/// classes it.
pub fn api_error(error: engine::Error) -> ApiError {
    tracing::warn!("{error:?}");
    let code = engine::error_code(&error);
    let code =
        serde::Deserialize::deserialize(serde::de::value::StrDeserializer::<
            serde::de::value::Error,
        >::new(code))
        .unwrap_or(ErrorCode::Unknown);
    ApiError::new(code, format!("{error:#}"))
}

/// A failure on the Core's side, such as a database or disk error, described by its cause.
pub fn internal(error: impl Display) -> ApiError {
    ApiError::new(ErrorCode::InternalError, format!("{error:#}"))
}

/// How long a connection may sit without a request, or take to send one's headers.
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// An RPC message over HTTP is capped at this; sockets and `/files` stream.
const MAX_BODY: usize = 10 * 1024 * 1024;

/// What every handler can reach.
pub struct CoreState {
    pub db: SqlitePool,
    pub engine: Arc<Engine>,
    pub servers: Arc<crate::servers::Servers>,
    pub access: Arc<crate::access::CoreAccess>,
    pub backups: Arc<crate::backups::Backups>,
    pub update: Arc<crate::update::Updater>,
    pub network: Arc<crate::network::forward::Network>,
    pub storage: Arc<crate::storage::Storage>,
    pub consoles: Arc<Consoles>,
}

/// What every handler holds. Each module adds its handlers as methods.
#[derive(Clone)]
pub struct Core(pub Arc<CoreState>);

impl Deref for Core {
    type Target = CoreState;

    fn deref(&self) -> &CoreState {
        &self.0
    }
}

impl Core {
    /// The caller, if it is the owner. A session that ended or someone else is refused.
    pub async fn owner<E>(
        &self,
        call: &RpcContext,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden>,
    {
        let caller = self.access.caller(call).await.map_err(refused)?;
        engine::access::Access::require(&*self.access, &caller, None)
            .await
            .map_err(refused)?;
        Ok(caller)
    }

    /// As [`Self::owner`], for a call that also needs a fresh ticket from the backend in the
    /// `x-amberite-ticket` header. The CLI on this machine needs none.
    pub async fn dangerous<E>(
        &self,
        call: &RpcContext,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden> + From<FreshTicketNeeded>,
    {
        let caller = self.owner(call).await?;
        fresh_ticket(self, &caller, call.headers().get(TICKET_HEADER))
            .await
            .map_err(|error| match error.error {
                ErrorCode::InternalError => die(error.description),
                _ => fail(FreshTicketNeeded {}),
            })?;
        Ok(caller)
    }

    /// As [`Self::owner`], and `server` exists.
    pub async fn on_server<E>(
        &self,
        call: &RpcContext,
        server: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden> + From<ServerNotFound>,
    {
        let caller = self.owner(call).await?;
        self.server_exists(server).await?;
        Ok(caller)
    }

    /// As [`Self::dangerous`], and `server` exists.
    pub async fn dangerous_on_server<E>(
        &self,
        call: &RpcContext,
        server: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded>
            + From<Forbidden>
            + From<FreshTicketNeeded>
            + From<ServerNotFound>,
    {
        let caller = self.dangerous(call).await?;
        self.server_exists(server).await?;
        Ok(caller)
    }

    async fn server_exists<E>(&self, server: &str) -> Result<(), Failure<E>>
    where
        E: From<ServerNotFound>,
    {
        let found = sqlx::query("SELECT 1 FROM servers WHERE id = ?1")
            .bind(server)
            .fetch_optional(&self.db)
            .await
            .map_err(die)?;
        match found {
            Some(_) => Ok(()),
            None => Err(not_found(server)),
        }
    }

    /// Resolves once the session that made `call` ends.
    pub fn ended(&self, call: &RpcContext) -> BoxFuture<'static, ()> {
        Arc::clone(&self.access).ended(call)
    }
}

/// The host's refusal of a caller, as the access errors a call declares.
fn refused<E>(error: EngineError) -> Failure<E>
where
    E: From<SessionEnded> + From<Forbidden>,
{
    match error {
        EngineError::SessionEnded(error) => fail(error),
        EngineError::Forbidden(error) => fail(error),
        error => die(format!("{error:?}")),
    }
}

/// The call's typed `error`.
pub fn fail<E: From<T>, T>(error: T) -> Failure<E> {
    Failure::Fail(error.into())
}

/// A failure the call has no typed error for, such as reading core.db: a bug, not an answer.
pub fn die<E>(error: impl Display) -> Failure<E> {
    let message = format!("{error:#}");
    tracing::warn!("{message}");
    Failure::die(message)
}

/// An [`ApiError`] from the Core's internals, for a call that declares none of its codes.
pub fn died<E>(error: ApiError) -> Failure<E> {
    die(error.description)
}

/// An [`ApiError`] whose `InvalidInput` code the call declares as `InvalidInput`.
pub fn invalid<E: From<InvalidInput>>(error: ApiError) -> Failure<E> {
    match error.error {
        ErrorCode::InvalidInput => fail(InvalidInput {
            message: error.description,
        }),
        _ => died(error),
    }
}

pub fn not_found<E: From<ServerNotFound>>(server: &str) -> Failure<E> {
    fail(ServerNotFound {
        server_id: server.to_owned(),
    })
}

/// What [`crate::servers::Servers`] refused, as a call on `server` declares it.
pub fn busy<E>(server: &str, error: ServerError) -> Failure<E>
where
    E: From<ServerNotFound> + From<ServerBusy>,
{
    let state = match error {
        ServerError::NotFound(_) => return not_found(server),
        ServerError::AlreadyRunning => ServerState::Running,
        ServerError::NotRunning => ServerState::NotRunning,
        ServerError::Starting => ServerState::Starting,
        ServerError::Installing => ServerState::Installing,
        ServerError::BackingUp => ServerState::BackingUp,
        ServerError::Unmanaged => ServerState::Unmanaged,
        error => return die(error),
    };
    fail(ServerBusy {
        server_id: server.to_owned(),
        state,
    })
}

/// [`busy`], for a call that starts a server.
pub fn not_started<E>(server: &str, error: ServerError) -> Failure<E>
where
    E: From<ServerNotFound>
        + From<ServerBusy>
        + From<EulaNotAccepted>
        + From<NoPorts>
        + From<StartFailed>,
{
    match error {
        ServerError::Eula => fail(EulaNotAccepted {}),
        ServerError::NoPorts => fail(NoPorts {}),
        ServerError::StartFailed(detail) => fail(StartFailed {
            server_id: server.to_owned(),
            detail,
        }),
        error => busy(server, error),
    }
}

/// Ends `stream` once `ended` resolves, failing it with `SessionEnded` so the client signs in
/// again.
pub fn until_ended<T, E>(
    stream: impl Stream<Item = Result<T, Failure<E>>> + Send + 'static,
    ended: BoxFuture<'static, ()>,
) -> impl Stream<Item = Result<T, Failure<E>>> + Send + 'static
where
    T: Send + 'static,
    E: From<SessionEnded> + Send + 'static,
{
    let stream = Box::pin(stream.take_until(ended));
    stream::unfold(Some(stream), |state| async move {
        let mut stream = state?;
        match stream.next().await {
            Some(item) => Some((item, Some(stream))),
            None if stream.is_stopped() => Some((
                Err(fail(SessionEnded {
                    message: "This session ended. Sign in again.".into(),
                })),
                None,
            )),
            None => None,
        }
    })
}

/// A stream that starts once `check` lets the caller in.
pub fn checked<T, E, S>(
    check: impl Future<Output = Result<Caller, Failure<E>>> + Send + 'static,
    then: impl FnOnce(Caller) -> S + Send + 'static,
) -> impl Stream<Item = Result<T, Failure<E>>> + Send + 'static
where
    T: Send + 'static,
    E: Send + 'static,
    S: Stream<Item = Result<T, Failure<E>>> + Send + 'static,
{
    stream::once(async move { check.await.map(then) }).try_flatten()
}

/// Adds unary handlers that are methods of [`Core`]: `async fn(&self, Payload, RpcContext) ->
/// Result<Success, Failure<E>>`.
macro_rules! unary {
    ($builder:expr, $core:expr, [$($method:ident),+ $(,)?]) => {{
        let builder = $builder;
        $(
            let builder = builder.handle({
                let core = $core.clone();
                move |payload, call| {
                    let core = core.clone();
                    async move { core.$method(payload, call).await }
                }
            });
        )+
        builder
    }};
}

/// Adds stream handlers that are methods of [`Core`]: `fn(&self, Payload, RpcContext) -> impl
/// Stream<Item = Result<Success, Failure<E>>> + Send + 'static`. Each ends with the session.
macro_rules! streams {
    ($builder:expr, $core:expr, [$($method:ident),+ $(,)?]) => {{
        let builder = $builder;
        $(
            let builder = builder.handle_stream({
                let core = $core.clone();
                move |payload, call: rsfx::rpc::RpcContext| {
                    let ended = core.ended(&call);
                    $crate::api::until_ended(core.$method(payload, call), ended)
                }
            });
        )+
        builder
    }};
}

pub(crate) use {streams, unary};

/// The engine's RPCs on this Core and its own, behind [`CoreAccess`](crate::access::CoreAccess)
/// and [`RemoteRpcs`](crate::access::RemoteRpcs).
pub fn rpcs(state: &Arc<CoreState>) -> Result<RpcServer> {
    let access: Arc<dyn engine::access::Access> = state.access.clone();
    let engine = Arc::clone(&state.engine);
    let core = Core(Arc::clone(state));
    let builder = RpcServer::builder::<CoreRpcs>()
        // Included handlers keep this builder's options, so it repeats the engine's.
        .options(RpcServerOptions {
            disable_fatal_defects: true,
            ..RpcServerOptions::default()
        })
        .middleware(crate::access::RemoteRpcs)
        .include(|builder| engine::rpc::handlers(builder, engine, access));
    let builder = settings::register(builder, &core);
    let builder = health::register(builder, &core);
    let builder = sessions::register(builder, &core);
    let builder = activity::register(builder, &core);
    let builder = pairing::register(builder, &core);
    let builder = insight::register(builder, &core);
    let builder = doctor::register(builder, &core);
    let builder = disk::register(builder, &core);
    let builder = storage::register(builder, &core);
    let builder = logs::register(builder, &core);
    let builder = eula::register(builder, &core);
    let builder = update::register(builder, &core);
    let builder = servers::register(builder, &core);
    let builder = follow::register(builder, &core);
    let builder = startup::register(builder, &core);
    let builder = properties::register(builder, &core);
    let builder = performance::register(builder, &core);
    let builder = console::register(builder, &core);
    backups::register(builder, &core)
        .build()
        .map_err(|missing| eyre!("{missing}"))
}

/// `rpc` as NDJSON POSTs, for the dev fixtures on this computer's HTTPS. A `GET` upgrades to a
/// socket of RPCs instead ([`RPC_PROTOCOL`]), as the App opens over Connect and the CLI on the
/// local socket. Every call authenticates itself, so a socket opens before signing in.
fn rpc_route(rpc: &RpcServer) -> MethodRouter {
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
    .get(move |mut request: axum::extract::Request| {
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
            if let Some(local) = request.extensions().get::<Local>() {
                annotations.insert(*local);
            }
            if let Some(peer) = request.extensions().get::<Peer>() {
                annotations.insert(*peer);
            }
            if let Some(token) = request
                .headers()
                .get(AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("Bearer "))
            {
                annotations.insert(SessionToken(token.to_owned()));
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
    })
}

/// Every route. Each call checks its caller itself (see `access`); the network listener adds
/// its own checks on top (see `network::tls`).
pub fn router(state: Arc<CoreState>, rpc: &RpcServer) -> Result<Router> {
    let files = files::app(Core(Arc::clone(&state)))?;
    let store = Arc::clone(&state);
    Ok(Router::new()
        // Effect's HTTP protocol posts to `/rpc/`.
        .route("/rpc", rpc_route(rpc))
        .route("/rpc/", rpc_route(rpc))
        .route(
            "/files/{*rest}",
            any(move |request: axum::extract::Request| {
                let files = files.clone();
                async move {
                    let (parts, body) = request.into_parts();
                    let body =
                        rsfx::http::Body::stream(body.into_data_stream());
                    files
                        .call(axum::http::Request::from_parts(parts, body))
                        .await
                        .map(axum::body::Body::new)
                        .into_response()
                }
            }),
        )
        // The pool's store streams uploads and downloads of any size, with its own caps. It is a
        // pass-through to the `copal store` process, which mounts its own Endpoints.
        .route(
            "/store/{*rest}",
            any(move |request: axum::extract::Request| {
                let state = Arc::clone(&store);
                async move { storage::forward(&state, request).await }
            }),
        )
        .layer(TraceLayer::new_for_http().make_span_with(
            |request: &axum::extract::Request| {
                tracing::debug_span!(
                    "request",
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            },
        )))
}

/// Serve HTTP/1 or HTTP/2, with upgrades for RPC sockets, on one connection. A connection that
/// sends no request for [`IDLE_TIMEOUT`] is closed.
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
