//! The engine's RPCs for the App's windows, through rsfx's Tauri plugin. The engine starts after
//! the plugin registers, so its RPCs are not the plugin's app server: a window opens the `engine`
//! socket, which waits for the engine and then speaks NDJSON. `core/<id>` reaches the same RPCs on
//! a paired Core, over Connect.

use std::sync::Arc;

use engine::access::{Access, BoxFuture, Caller};
use rsfx::rpc::{RpcContext, RpcSerialization, RpcServer, serve_socket};
use rsfx::socket::Socket;
use tauri::{Runtime, plugin::Plugin};
use tokio::sync::OnceCell;

use crate::{cores::Cores, engine_handle::EngineHandle};

rsfx::import!({ EngineError, EngineRpcs } from "@amberite/contracts/engine");

rsfx::rpc_group!(
    struct DesktopRpcs {}
);

/// A window's NDJSON frames can carry a whole file chunk.
const SOCKET_BUFFER: usize = 1 << 20;

pub fn plugin<R: Runtime>(
    engine: EngineHandle,
    cores: Arc<Cores>,
) -> impl Plugin<R> {
    let server = Arc::new(OnceCell::<RpcServer>::new());
    let app_server = RpcServer::builder::<DesktopRpcs>()
        .build()
        .expect("DesktopRpcs has no RPCs to miss");
    rsfx_platform_tauri::Builder::new(app_server)
        // The App registers its own single-instance and deep-link plugins.
        .single_instance(false)
        .deep_links(false)
        .dev_port(0)
        .socket("engine", move |_| {
            let engine = engine.clone();
            let server = Arc::clone(&server);
            async move {
                let server = server
                    .get_or_try_init(async || {
                        let desktop =
                            engine.ready().await.map_err(|e| e.description)?;
                        engine::rpc::handlers(
                            RpcServer::builder::<EngineRpcs>(),
                            Arc::clone(desktop.engine()),
                            Arc::new(AppAccess),
                        )
                        .build()
                        .map_err(|missing| missing.to_string())
                    })
                    .await?
                    .clone();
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
