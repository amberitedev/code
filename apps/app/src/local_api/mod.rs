//! The App's local HTTP API on 127.0.0.1, under a secret first path segment. It binds before Tauri
//! builds, so the native window and tabs know its address before the frontend loads. The Core
//! proxy (`crate::cores::proxy`) binds beside it, on a port of its own, behind the same secret.

mod boot;
pub mod endpoints;
pub mod events;
pub mod guard;
pub mod ops;
#[cfg(test)]
mod tests;

use std::{
    io,
    net::{Ipv4Addr, TcpListener},
    sync::Arc,
};

use axum::{
    Router,
    extract::{FromRef, Request, State},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use contracts::{
    ApiError, Empty, ErrorCode, Json,
    server::{Mount, Req},
};
use engine::{Engine, EventSink};
use serde::Deserialize;
use tauri::{Runtime, plugin::TauriPlugin};
use url::Url;

use crate::{
    accounts,
    cores::{self, Cores},
    desktop::{self, AppSlot, updater::Updater},
    engine_handle::EngineHandle,
    friends, import, launch, library, onboarding,
    presence::Presence,
    screenshots, settings, skins,
    state::Desktop,
    synced_options,
};

use endpoints::{
    boot::{Boot, GetBoot},
    health::CheckHealth,
};
use guard::{APP_ORIGINS, Guard};

pub struct LocalServer {
    pub listener: TcpListener,
    pub secret: String,
    /// Where the frontend loads from in a debug build; its origin may call the server.
    dev_url: Option<Url>,
    proxy: TcpListener,
    cores: Arc<Cores>,
}

impl LocalServer {
    /// `port` and `secret` come from the dev runner; otherwise any free port and a new secret.
    /// `dev_url` is Tauri's configured one, which a release build's config still names.
    pub fn bind(
        port: Option<u16>,
        secret: Option<String>,
        dev_url: Option<Url>,
    ) -> io::Result<Self> {
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, port.unwrap_or(0)))?;
        listener.set_nonblocking(true)?;
        let proxy = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        proxy.set_nonblocking(true)?;
        let secret = secret.unwrap_or_else(new_secret);
        let cores = Arc::new(Cores::new(format!(
            "http://127.0.0.1:{}/{secret}",
            proxy.local_addr()?.port()
        )));
        Ok(Self {
            listener,
            secret,
            dev_url: dev_url.filter(|_| cfg!(debug_assertions)),
            proxy,
            cores,
        })
    }

    pub fn cores(&self) -> Arc<Cores> {
        Arc::clone(&self.cores)
    }

    pub fn port(&self) -> u16 {
        self.listener
            .local_addr()
            .expect("a bound listener has an address")
            .port()
    }

    /// Carries the secret: never log it.
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}/{}", self.port(), self.secret)
    }

    /// `/health`, `/app/boot` and `/events` answer from bind; the routes over the engine wait for
    /// it. `identifier` is Tauri's app identifier, which names the App's data folder.
    pub fn router(
        &self,
        boot: Boot,
        events: events::Events,
        engine: EngineHandle,
        presence: Arc<Presence>,
        app: AppSlot,
        updater: Arc<Updater>,
        identifier: String,
    ) -> Router {
        let guard = Arc::new(Guard::new(
            self.secret.clone(),
            self.port(),
            self.dev_url.as_ref(),
        ));
        let ops = Arc::new(ops::Ops::new(events.app.clone()));
        let state = AppState {
            engine: engine.clone(),
            presence,
            ops,
            updater,
            app: app.clone(),
            events: events.engine.clone(),
        };
        let events = events::routes(events, engine.clone());
        // Updates come without the engine, so a release that cannot start it can still be fixed.
        let updates = ops::routes()
            .merge(desktop::updater::routes())
            .with_state(state.clone());
        // Every other router over AppState merges here: its engine exists only behind
        // wait_for_engine.
        let waiting = Router::new()
            .merge(
                library::routes::routes()
                    .merge(library::install::routes())
                    .merge(library::sharing::routes())
                    .merge(synced_options::routes::routes())
                    .merge(screenshots::routes::routes())
                    .merge(friends::routes::routes())
                    .merge(skins::routes::routes())
                    .merge(desktop::op_routes())
                    .merge(desktop::instance_paths::routes())
                    .merge(accounts::routes::routes())
                    .merge(launch::routes())
                    .merge(settings::routes::routes())
                    .merge(onboarding::routes::routes())
                    .merge(import::routes::routes())
                    .with_state(state)
                    .merge(crate::engine_rpc::routes(
                        crate::engine_rpc::EngineRpc::new(engine.clone()),
                    )),
            )
            .route_layer(middleware::from_fn_with_state(
                engine.clone(),
                wait_for_engine,
            ));
        let routes = Router::new()
            .endpoint::<CheckHealth, _, _>(|_: Req<CheckHealth>| async {
                Empty
            })
            .endpoint::<GetBoot, _, _>(move |_: Req<GetBoot>| {
                let boot = boot.clone();
                async move { Json(boot) }
            })
            .merge(events)
            .merge(waiting)
            .merge(updates)
            .merge(cores::routes(Arc::clone(&self.cores)))
            .merge(settings::routes::startup_routes(identifier))
            .merge(desktop::routes(engine, app, &self.secret));
        Router::new()
            .nest(&format!("/{}", self.secret), routes)
            .layer(middleware::from_fn_with_state(guard, guard::guard))
    }

    /// Hands the main window the base URL before its scripts run. Every webview runs a plugin's
    /// init script, the `signin` window on Microsoft's page included, so the script checks the
    /// webview's label, frame and origin.
    pub fn init_plugin<R: Runtime>(&self) -> TauriPlugin<R> {
        tauri::plugin::Builder::new("local-server")
            .js_init_script(self.init_script())
            .build()
    }

    fn init_script(&self) -> String {
        let origins: Vec<String> = APP_ORIGINS
            .iter()
            .map(ToString::to_string)
            .chain(
                self.dev_url
                    .as_ref()
                    .map(|url| url.origin().ascii_serialization()),
            )
            .collect();
        format!(
            "{{\n{}\nlocalInit({}, {});\n}}",
            include_str!("local-init.js").trim_end(),
            serde_json::Value::from(self.base_url()),
            serde_json::Value::from(origins),
        )
    }

    /// Serves the router and the Core proxy.
    pub async fn serve(self, router: Router) {
        let proxy = tokio::net::TcpListener::from_std(self.proxy)
            .expect("the listener is non-blocking");
        let guard = Guard::new(
            self.secret,
            proxy.local_addr().expect("a bound listener").port(),
            self.dev_url.as_ref(),
        );
        tokio::spawn(cores::proxy::serve(proxy, Arc::new(guard), self.cores));
        let listener = tokio::net::TcpListener::from_std(self.listener)
            .expect("the listener is non-blocking");
        if let Err(error) = axum::serve(listener, router).await {
            tracing::error!(%error, "The App's local server stopped");
        }
    }
}

/// What the routes over the engine read.
#[derive(Clone)]
pub struct AppState {
    engine: EngineHandle,
    presence: Arc<Presence>,
    ops: Arc<ops::Ops>,
    updater: Arc<Updater>,
    app: AppSlot,
    events: EventSink,
}

impl FromRef<AppState> for Desktop {
    fn from_ref(state: &AppState) -> Self {
        state
            .engine
            .try_get()
            .expect("wait_for_engine holds these routes until the engine is up")
    }
}

impl FromRef<AppState> for Arc<Engine> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(Desktop::from_ref(state).engine())
    }
}

impl FromRef<AppState> for Arc<Presence> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.presence)
    }
}

impl FromRef<AppState> for Arc<ops::Ops> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.ops)
    }
}

impl FromRef<AppState> for Arc<Updater> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.updater)
    }
}

impl FromRef<AppState> for EventSink {
    fn from_ref(state: &AppState) -> Self {
        state.events.clone()
    }
}

impl FromRef<AppState> for AppSlot {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.app)
    }
}

/// An engine failure as the local API reports it, coded by [`engine::error_code`].
pub fn api_error(error: engine::Error) -> ApiError {
    tracing::warn!("{error:?}");
    let code = engine::error_code(&error);
    let code = ErrorCode::deserialize(serde::de::value::StrDeserializer::<
        serde::de::value::Error,
    >::new(code))
    .unwrap_or(ErrorCode::Unknown);
    ApiError::new(code, format!("{error:#}"))
}

/// [`api_error`], with a person's bad input as `InvalidInput` and a readable reason.
pub fn input_error(error: engine::Error) -> ApiError {
    if engine::error_kinds(&error)
        .any(|kind| matches!(kind, engine::ErrorKind::InputError(_)))
    {
        // Upstream's "invalid input: " tells the person reading the reason nothing.
        let reason = format!("{error:#}").replace("invalid input: ", "");
        let mut chars = reason.chars();
        let reason = chars
            .next()
            .map(|first| first.to_uppercase().chain(chars).collect())
            .unwrap_or(reason);
        return ApiError::new(ErrorCode::InvalidInput, reason);
    }
    api_error(error)
}

async fn wait_for_engine(
    State(engine): State<EngineHandle>,
    request: Request,
    next: Next,
) -> Response {
    match engine.ready().await {
        Ok(_) => next.run(request).await,
        Err(error) => error.into_response(),
    }
}

fn new_secret() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
