//! The App's RPCs for its windows, through rsfx's Tauri plugin. The plugin's app server is the
//! desktop host's own `DesktopRpcs`, which answer before the engine starts. The engine starts
//! after the plugin registers, so its RPCs are not the app server: a window opens the `engine`
//! socket, which waits for the engine and then speaks NDJSON. `core/<id>` reaches the same RPCs on
//! a paired Core, over Connect.

use std::sync::Arc;

use axum::{
    Router, extract::Request, http::StatusCode, response::IntoResponse,
    routing::post,
};
use contracts::{ApiError, ErrorCode};
use engine::access::{Access, BoxFuture, Caller};
use futures::StreamExt as _;
use rsfx::http::Handler as _;
use rsfx::rpc::{RpcContext, RpcSerialization, RpcServer, serve_socket};
use rsfx::socket::Socket;
use tauri::{Runtime, plugin::Plugin};
use tokio::sync::OnceCell;

use crate::{cores::Cores, engine_handle::EngineHandle};

rsfx::import!({ EngineError, EngineRpcs } from "@amberite/contracts/engine");
rsfx::import!({ DesktopRpcs } from "@amberite/contracts/desktop");

use desktop_rpcs::{RetryStartup, WatchStartup};

/// A window's NDJSON frames can carry a whole file chunk.
const SOCKET_BUFFER: usize = 1 << 20;
/// What one `/rpc` POST may carry: its calls, with their file chunks.
const MAX_BODY: usize = 64 << 20;

/// The engine's RPC server, built once the engine has started.
#[derive(Clone)]
pub struct EngineRpc {
    engine: EngineHandle,
    server: Arc<OnceCell<RpcServer>>,
}

impl EngineRpc {
    pub fn new(engine: EngineHandle) -> Self {
        Self {
            engine,
            server: Arc::default(),
        }
    }

    async fn server(&self) -> Result<RpcServer, ApiError> {
        self.server
            .get_or_try_init(async || {
                let desktop = self.engine.ready().await?;
                engine::rpc::handlers(
                    RpcServer::builder::<EngineRpcs>(),
                    Arc::clone(desktop.engine()),
                    Arc::new(AppAccess),
                )
                .build()
                .map_err(|missing| {
                    ApiError::new(ErrorCode::InternalError, missing.to_string())
                })
            })
            .await
            .cloned()
    }
}

pub fn plugin<R: Runtime>(rpc: EngineRpc, cores: Arc<Cores>) -> impl Plugin<R> {
    let startup = rpc.engine.clone();
    let app_server = RpcServer::builder::<DesktopRpcs>()
        .handle_stream({
            let startup = startup.clone();
            move |_: WatchStartup, _| startup.watch().map(Ok)
        })
        .handle(move |_: RetryStartup, _| {
            startup.retry();
            async { Ok(()) }
        })
        .build()
        .expect("a handler for each of DesktopRpcs");
    rsfx_platform_tauri::Builder::new(app_server)
        // The App registers its own single-instance and deep-link plugins.
        .single_instance(false)
        .deep_links(false)
        .dev_port(0)
        .socket("engine", move |_| {
            let rpc = rpc.clone();
            async move {
                let server = rpc.server().await.map_err(|e| e.description)?;
                let (window, ours) = tokio::io::duplex(SOCKET_BUFFER);
                tokio::spawn(serve_socket(
                    server,
                    Socket::from_stream(ours),
                    RpcSerialization::Ndjson,
                ));
                Ok::<_, String>(window)
            }
        })
        .socket("core", move |request| {
            let cores = Arc::clone(&cores);
            async move { cores.open_rpc(&request.path).await }
        })
        .build()
}

/// `POST /rpc` on the local API: the engine's RPCs as NDJSON, for what reaches the App without a
/// window, such as the dev fixtures.
pub fn routes(rpc: EngineRpc) -> Router {
    let handler = post(move |request: Request| {
        let rpc = rpc.clone();
        async move {
            let server = match rpc.server().await {
                Ok(server) => server,
                Err(error) => return error.into_response(),
            };
            let (parts, body) = request.into_parts();
            let Ok(body) = axum::body::to_bytes(body, MAX_BODY).await else {
                return StatusCode::PAYLOAD_TOO_LARGE.into_response();
            };
            let request =
                Request::from_parts(parts, rsfx::http::Body::full(body));
            server
                .http_handler(RpcSerialization::Ndjson)
                .call(request)
                .await
                .map(axum::body::Body::new)
                .into_response()
        }
    });
    // Effect's HTTP protocol posts to `/rpc/`.
    Router::new()
        .route("/rpc", handler.clone())
        .route("/rpc/", handler)
}

/// The App's one local user may do everything.
struct AppAccess;

impl Access for AppAccess {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async { Ok(Caller::Local) })
    }

    fn require<'a>(
        &'a self,
        _: &'a Caller,
        _: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>> {
        Box::pin(async { Ok(()) })
    }
}
