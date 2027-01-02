use crate::state::Desktop;

use engine::data::ProcessMetadata;
use engine::instance::{
    LaunchCredentials, LaunchDefaults, LaunchRequest, QuickPlayType,
};
use instances::{
    Hooks, MemorySettings, SandboxMode, SandboxSettings, WindowSize,
};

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
    crate::dev::allow_join(&account, &quick_play)?;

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
            sync::reconcile_synced_packs(engine.synced_options(), instance_id).await
        {
            tracing::warn!(
                "Failed to reconcile synced packs before launching {instance_id}: {error}"
            );
        }
        if let Err(error) = sync::sync_game_options_before_launch(
            engine.synced_options(),
            instance_id,
        )
        .await
        {
            tracing::warn!(
                "Failed to reconcile game options before launching {instance_id}: {error}"
            );
        }
        sync::apply_game_options_launcher_overrides(
            engine.synced_options(),
            instance_id,
            force_fullscreen,
        )
        .await
    })
    .await
}

rsfx::import!({ SandboxSettings as SandboxSection } from "@amberite/contracts/settings");
rsfx::import!({ SandboxMode as Mode } from "@amberite/contracts/engine");

pub(crate) fn sandbox(settings: SandboxSection) -> SandboxSettings {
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
