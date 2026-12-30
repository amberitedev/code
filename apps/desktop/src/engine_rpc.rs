//! The App's RPCs for its windows, through rsfx's Tauri plugin. The plugin's app server is the
//! desktop host's own `DesktopRpcs`, which answer before the engine starts. The engine starts
//! after the plugin registers, so its RPCs are not the app server: a window opens the `engine`
//! socket, which waits for the engine and then speaks NDJSON; the dev fixtures open it through
//! rsfx's dev server. `core/<id>` reaches the same RPCs on a paired Core, over Connect.

use std::sync::Arc;

use engine::access::{Access, BoxFuture, Caller};
use futures::{Stream, StreamExt as _, stream};
use rsfx::Never;
use rsfx::rpc::{Failure, RpcServerBuilder};
use rsfx::rpc::{
    RpcContext, RpcSerialization, RpcServer, RpcServerOptions, serve_socket,
};
use rsfx::socket::Socket;
use tauri::{Runtime, plugin::Plugin};
use tokio::sync::OnceCell;

use crate::{
    cores::Cores, engine_handle::EngineHandle, presence::Presence, settings,
    state::Desktop,
};

rsfx::import!({ EngineError, EngineRpcs } from "@amberite/contracts/engine");

use crate::DesktopRpcs;
use crate::desktop_rpcs::{
    GetClientSettings, GetSharedSettings, RetryStartup, SetClientSettings,
    SetSharedSettings, WatchClientSettings, WatchSharedSettings, WatchStartup,
};

/// A window's NDJSON frames can carry a whole file chunk.
const SOCKET_BUFFER: usize = 1 << 20;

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

    /// Why the window cannot have the engine yet, ready to show.
    async fn server(&self) -> Result<RpcServer, String> {
        self.server
            .get_or_try_init(async || {
                let desktop = self
                    .engine
                    .ready()
                    .await
                    .map_err(|error| error.description)?;
                serve(&desktop)
            })
            .await
            .cloned()
    }
}

pub fn plugin<R: Runtime>(
    rpc: EngineRpc,
    cores: Arc<Cores>,
    presence: Arc<Presence>,
    accounts: crate::accounts::rpc::AccountsHost,
    host: crate::desktop::rpc::Host,
) -> impl Plugin<R> {
    let startup = rpc.engine.clone();
    let app_server = RpcServer::builder::<DesktopRpcs>()
        // As the engine's: a defect fails only its own call, not every stream the window follows.
        .options(RpcServerOptions {
            disable_fatal_defects: true,
            ..RpcServerOptions::default()
        })
        .handle_stream({
            let startup = startup.clone();
            move |_: WatchStartup, _| startup.watch().map(Ok)
        })
        .handle({
            let startup = startup.clone();
            move |_: RetryStartup, _| {
                startup.retry();
                async { Ok(()) }
            }
        })
        .include({
            let startup = startup.clone();
            |builder| crate::screenshots::rpc::handlers(builder, startup)
        })
        .include({
            let startup = startup.clone();
            |builder| crate::library::rpc::handlers(builder, startup)
        })
        .include(|builder| {
            crate::live::rpc::handlers(builder, startup.clone(), presence)
        })
        .include(|builder| settings_handlers(builder, startup))
        .include(|builder| crate::accounts::rpc::handlers(builder, accounts))
        .include(|builder| {
            crate::skins::rpc::handlers(builder, rpc.engine.clone())
        })
        .include(|builder| crate::desktop::rpc::handlers(builder, host))
        .include(|builder| crate::cores::handlers(builder, Arc::clone(&cores)))
        .build()
        .expect("a handler for each of DesktopRpcs");
    rsfx_platform_tauri::Builder::new(app_server)
        // The App registers its own single-instance and deep-link plugins.
        .single_instance(false)
        .deep_links(false)
        .dev_port(0)
        .key_value_store(crate::key_value_store::app_db(rpc.engine.clone()))
        .socket("engine", move |_| {
            let rpc = rpc.clone();
            async move {
                let server = rpc.server().await?;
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

/// The App's settings, once its database is open: they wait for the engine to start.
fn settings_handlers(
    builder: RpcServerBuilder<DesktopRpcs>,
    startup: EngineHandle,
) -> RpcServerBuilder<DesktopRpcs> {
    let ready = move || {
        let startup = startup.clone();
        async move {
            startup
                .ready()
                .await
                .map_err(|error| Failure::die(error.description))
        }
    };
    builder
        .handle({
            let ready = ready.clone();
            move |_: GetSharedSettings, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await?;
                    settings::shared(desktop.engine().pool()).await.map_err(die)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |SetSharedSettings { settings }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await?;
                    settings::set_shared(desktop.engine().pool(), &settings)
                        .await
                        .map_err(die)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |_: GetClientSettings, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await?;
                    settings::client(desktop.engine().pool()).await.map_err(die)
                }
            }
        })
        .handle({
            let ready = ready.clone();
            move |SetClientSettings { settings }, _| {
                let ready = ready();
                async move {
                    let desktop = ready.await?;
                    settings::set_client(&desktop, settings).await.map_err(die)
                }
            }
        })
        .handle_stream({
            let ready = ready.clone();
            move |_: WatchSharedSettings, _| {
                watch(ready(), |desktop| {
                    settings::watch_shared(desktop.engine().pool())
                })
            }
        })
        .handle_stream(move |_: WatchClientSettings, _| {
            watch(ready(), |desktop| {
                settings::watch_client(desktop.engine().pool())
            })
        })
}

/// A watch of one settings section, once the engine is ready.
fn watch<T, S>(
    ready: impl Future<Output = Result<Desktop, Failure<Never>>> + Send + 'static,
    section: fn(&Desktop) -> S,
) -> impl Stream<Item = Result<T, Failure<Never>>> + Send + 'static
where
    T: Send + 'static,
    S: Stream<Item = engine::Result<T>> + Send + 'static,
{
    stream::once(ready).flat_map(move |desktop| match desktop {
        Ok(desktop) => section(&desktop)
            .map(|item| item.map_err(die))
            .left_stream(),
        Err(failure) => stream::once(async { Err(failure) }).right_stream(),
    })
}

/// Reading or writing app.db failed: a bug, not an answer.
fn die(error: engine::Error) -> Failure<Never> {
    Failure::die(format!("{error:#}"))
}

fn serve(desktop: &Desktop) -> Result<RpcServer, String> {
    engine::rpc::handlers(
        RpcServer::builder::<EngineRpcs>(),
        Arc::clone(desktop.engine()),
        Arc::new(AppAccess),
    )
    .build()
    .map_err(|missing| missing.to_string())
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

#[cfg(test)]
mod tests {
    use super::*;
    use engine::data::InstanceSyncedOption;
    use engine::install::stub::{self, Install};
    use rsfx::rpc::RpcClient;

    rsfx::import!({ CopyInstance } from "@amberite/contracts/engine");

    #[tokio::test(flavor = "multi_thread")]
    async fn a_duplicate_keeps_its_sources_sync_choices() {
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::hooks::tests::offline_engine(dir.path()).await;
        let source = crate::hooks::tests::create(&engine).await.instance.id;
        crate::db::reconcile_instances(&engine).await.unwrap();
        let screenshots = InstanceSyncedOption::Screenshots;
        sync::stop_instance_option(
            engine.synced_options(),
            &source,
            screenshots,
        )
        .await
        .unwrap();

        let (ours, theirs) = tokio::io::duplex(SOCKET_BUFFER);
        tokio::spawn(serve_socket(
            serve(&engine).unwrap(),
            Socket::from_stream(theirs),
            RpcSerialization::Ndjson,
        ));
        let client: RpcClient<EngineRpcs> = RpcClient::socket(
            Socket::from_stream(ours),
            RpcSerialization::Ndjson,
        );
        stub::installs("local:duplicate", [Install::Succeed]);
        client
            .call(engine_rpcs::CopyInstance(CopyInstance {
                instance_id: "local:duplicate".into(),
                source_instance_id: source.clone(),
                name: "Duplicate".into(),
            }))
            .await
            .unwrap();
        crate::db::reconcile_instances(&engine).await.unwrap();

        let chosen = sync::state::all_instance_synced_options(engine.db())
            .await
            .unwrap();
        assert!(!chosen[&source].screenshots);
        assert!(chosen[&source].resource_packs);
        assert_eq!(chosen["local:duplicate"], chosen[&source]);
    }
}
