use crate::state::Desktop;

use axum::{Router, extract::State};
use contracts::{
    ApiError, Empty, Json,
    server::{Mount, Req},
};
use engine::data::ProcessMetadata;
use engine::instance::{
    LaunchCredentials, LaunchDefaults, LaunchRequest, QuickPlayType,
};
use engine::server_address::ServerAddress;
use engine::state::{
    Hooks, MemorySettings, SandboxMode, SandboxSettings, WindowSize,
};

use crate::local_api::{
    AppState,
    endpoints::launch::{JoinServer, JoinSingleplayerWorld, PlayInstance},
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .endpoint::<PlayInstance, _, _>(play_instance)
        .endpoint::<JoinServer, _, _>(join_server)
        .endpoint::<JoinSingleplayerWorld, _, _>(join_singleplayer_world)
}

async fn play_instance(
    State(engine): State<Desktop>,
    request: Req<PlayInstance>,
) -> Result<Json<ProcessMetadata>, ApiError> {
    let play = request.body;
    let quick_play = match play.server_address {
        Some(address) => {
            QuickPlayType::Server(ServerAddress::Unresolved(address))
        }
        None => QuickPlayType::None,
    };
    launch(&engine, &play.instance_id, quick_play)
        .await
        .map(Json)
        .map_err(crate::accounts::api_error)
}

async fn join_server(
    State(engine): State<Desktop>,
    request: Req<JoinServer>,
) -> Result<Empty, ApiError> {
    let join = request.body;
    let address = ServerAddress::Unresolved(join.address);
    launch(&engine, &join.instance_id, QuickPlayType::Server(address))
        .await
        .map(|_| Empty)
        .map_err(crate::accounts::api_error)
}

async fn join_singleplayer_world(
    State(engine): State<Desktop>,
    request: Req<JoinSingleplayerWorld>,
) -> Result<Empty, ApiError> {
    let join = request.body;
    let world = QuickPlayType::Singleplayer(join.world);
    launch(&engine, &join.instance_id, world)
        .await
        .map(|_| Empty)
        .map_err(crate::accounts::api_error)
}

/// Launches an instance as the active Minecraft account, after applying this desktop's pending
/// skin, synced packs, game options and launch settings.
pub async fn launch(
    engine: &Desktop,
    instance_id: &str,
    quick_play: QuickPlayType,
) -> engine::Result<ProcessMetadata> {
    let account = crate::accounts::minecraft_auth::default_credential(engine)
        .await?
        .ok_or(engine::ErrorKind::NotLoggedIn)?;

    let shared = crate::settings::shared(engine.pool()).await?;
    let settings = crate::settings::client(engine.pool()).await?;
    let force_fullscreen = settings.force_fullscreen;
    let profile = account.maybe_online_profile().await;
    let request = LaunchRequest {
        credentials: LaunchCredentials {
            username: profile.name.clone(),
            uuid: profile.id,
            access_token: account.access_token.clone(),
        },
        defaults: LaunchDefaults {
            extra_launch_args: shared.jvm_args,
            custom_env_vars: shared.env_vars,
            memory: MemorySettings {
                maximum: shared.memory.maximum,
            },
            game_resolution: WindowSize(
                settings.game_resolution.width,
                settings.game_resolution.height,
            ),
            hooks: Hooks {
                pre_launch: shared.hooks.pre_launch,
                wrapper: shared.hooks.wrapper,
                post_exit: shared.hooks.post_exit,
            },
            sandbox: sandbox(settings.sandbox),
        },
        quick_play,
    };
    engine::instance::launch(engine.engine(), instance_id, request, async || {
        crate::skins::minecraft_skins::flush_pending_skin_change(engine).await?;
        if let Err(error) =
            crate::synced_options::reconcile_synced_packs(engine, instance_id).await
        {
            tracing::warn!(
                "Failed to reconcile synced packs before launching {instance_id}: {error}"
            );
        }
        if let Err(error) = crate::synced_options::sync_game_options_before_launch(
            engine,
            instance_id,
        )
        .await
        {
            tracing::warn!(
                "Failed to reconcile game options before launching {instance_id}: {error}"
            );
        }
        crate::synced_options::apply_game_options_launcher_overrides(
            engine,
            instance_id,
            force_fullscreen,
        )
        .await
    })
    .await
}

rsfx::import!({ SandboxSettings as SandboxSection } from "@amberite/contracts/settings");
rsfx::import!({ SandboxMode as Mode } from "@amberite/contracts/engine");

fn sandbox(settings: SandboxSection) -> SandboxSettings {
    SandboxSettings {
        mode: match settings.mode {
            Mode::Never => SandboxMode::Never,
            Mode::Unrecognized => SandboxMode::Unrecognized,
            Mode::Always => SandboxMode::Always,
        },
        allow_network: settings.allow_network,
        allow_downloads: settings.allow_downloads,
        allow_documents: settings.allow_documents,
        extra_paths: settings.extra_paths,
    }
}
