//! The App's settings: the shared and client sections of app.db's one settings row. A write
//! invalidates its section's key, and a watch reads the section again on it.

use std::sync::LazyLock;

use futures::Stream;
use rsfx::sql_sqlite::SqliteClient;
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::state::Desktop;

rsfx::import!({ ClientSettings, SharedSettings } from "@amberite/contracts/settings");

/// The key every write of the shared section invalidates.
pub const SHARED: &str = "settings/shared";
/// The key every write of the client section invalidates.
pub const CLIENT: &str = "settings/client";

/// SQLite has no booleans: an integer column reads as JSON `true` or `false`.
fn flag(column: &str) -> String {
    format!("json(CASE WHEN {column} THEN 'true' ELSE 'false' END)")
}

const READ_SHARED: &str = "SELECT json_object(
    'memory', json_object('maximum', mc_memory_max),
    'jvmArgs', json(extra_launch_args),
    'envVars', json(custom_env_vars),
    'hooks', json_object(
        'preLaunch', nullif(hook_pre_launch, ''),
        'wrapper', nullif(hook_wrapper, ''),
        'postExit', nullif(hook_post_exit, '')
    )
) FROM settings";

const WRITE_SHARED: &str = "UPDATE settings SET
    mc_memory_max = ?1 ->> '$.memory.maximum',
    extra_launch_args = jsonb(?1 -> '$.jvmArgs'),
    custom_env_vars = jsonb(?1 -> '$.envVars'),
    hook_pre_launch = ?1 ->> '$.hooks.preLaunch',
    hook_wrapper = ?1 ->> '$.hooks.wrapper',
    hook_post_exit = ?1 ->> '$.hooks.postExit'";

/// Each client setting's key and column, other than those [`READ_CLIENT`] builds itself.
const CLIENT_COLUMNS: &[(&str, &str)] = &[
    ("maxConcurrentDownloads", "max_concurrent_downloads"),
    ("maxConcurrentWrites", "max_concurrent_writes"),
    ("theme", "theme"),
    ("locale", "locale"),
    ("defaultPage", "default_page"),
    ("quickInstanceCount", "quick_instance_count"),
    ("customDir", "custom_dir"),
    ("skippedUpdate", "skipped_update"),
    (
        "pendingUpdateToastForVersion",
        "pending_update_toast_for_version",
    ),
];

/// Each boolean client setting's key and column.
const CLIENT_FLAGS: &[(&str, &str)] = &[
    ("collapsedNavigation", "collapsed_navigation"),
    ("hideNametagSkinsPage", "hide_nametag_skins_page"),
    ("advancedRendering", "advanced_rendering"),
    ("nativeDecorations", "native_decorations"),
    ("toggleSidebar", "toggle_sidebar"),
    ("syncThemeAcrossDevices", "sync_theme_across_devices"),
    ("syncBehaviorAcrossDevices", "sync_behavior_across_devices"),
    ("syncFeaturesAcrossDevices", "sync_features_across_devices"),
    ("showFilesTabInInstances", "show_files_tab_in_instances"),
    ("showWorldsTabInInstances", "show_worlds_tab_in_instances"),
    (
        "showScreenshotsTabInInstances",
        "show_screenshots_tab_in_instances",
    ),
    ("showSkinSelectorInSidebar", "show_skin_selector_in_sidebar"),
    ("showJumpIn", "show_jump_in"),
    ("alwaysShowCopyDetails", "always_show_copy_details"),
    ("hideInstalledModpacks", "hide_installed_modpacks"),
    ("advancedFiltersCollapsed", "advanced_filters_collapsed"),
    (
        "dismissedPhotosensitivityFilterWarning",
        "dismissed_photosensitivity_filter_warning",
    ),
    ("friendsActiveCollapsed", "friends_active_collapsed"),
    ("friendsOnlineCollapsed", "friends_online_collapsed"),
    ("friendsOfflineCollapsed", "friends_offline_collapsed"),
    ("friendsPendingCollapsed", "friends_pending_collapsed"),
    ("telemetry", "telemetry"),
    ("discordRpc", "discord_rpc"),
    ("personalizedAds", "personalized_ads"),
    ("forceFullscreen", "mc_force_fullscreen"),
    ("hideOnProcessStart", "hide_on_process_start"),
    ("refocusOnGameClose", "refocus_on_game_close"),
    ("compactInstanceCards", "compact_instance_cards"),
    ("showPlayTime", "show_play_time"),
    ("warnOnUnknownModpacks", "warn_on_unknown_modpacks"),
    ("skipNonEssentialWarnings", "skip_non_essential_warnings"),
    ("developerMode", "developer_mode"),
];

/// The sandbox column starts as `{}`, so its keys default here.
const SANDBOX_DEFAULTS: &str = r#"{"mode":"never","allowNetwork":true,"allowDownloads":true,"allowDocuments":false,"extraPaths":[]}"#;

static READ_CLIENT: LazyLock<String> = LazyLock::new(|| {
    let mut fields: Vec<String> = CLIENT_COLUMNS
        .iter()
        .map(|(key, column)| format!("'{key}', {column}"))
        .chain(
            CLIENT_FLAGS
                .iter()
                .map(|(key, column)| format!("'{key}', {}", flag(column))),
        )
        .collect();
    fields.extend([
        "'gameResolution', json_object('width', mc_game_resolution_x, 'height', mc_game_resolution_y)".into(),
        format!("'sandbox', json_patch('{SANDBOX_DEFAULTS}', json(sandbox))"),
        "'featureFlags', json(feature_flags)".into(),
        format!(
            "'autoDownloadUpdates', CASE WHEN auto_download_updates IS NOT NULL THEN {} END",
            flag("auto_download_updates")
        ),
    ]);
    format!("SELECT json_object({}) FROM settings", fields.join(", "))
});

static WRITE_CLIENT: LazyLock<String> = LazyLock::new(|| {
    let mut sets: Vec<String> = CLIENT_COLUMNS
        .iter()
        .chain(CLIENT_FLAGS)
        .map(|(key, column)| format!("{column} = ?1 ->> '$.{key}'"))
        .collect();
    sets.extend([
        "mc_game_resolution_x = ?1 ->> '$.gameResolution.width'".into(),
        "mc_game_resolution_y = ?1 ->> '$.gameResolution.height'".into(),
        "sandbox = jsonb(?1 -> '$.sandbox')".into(),
        "feature_flags = jsonb(?1 -> '$.featureFlags')".into(),
        "auto_download_updates = ?1 ->> '$.autoDownloadUpdates'".into(),
    ]);
    format!("UPDATE settings SET {}", sets.join(", "))
});

async fn read<T>(sql: &SqliteClient, query: &'static str) -> engine::Result<T>
where
    T: rsfx::schema::Schema + DeserializeOwned + 'static,
{
    let row: String = sqlx::query_scalar(query).fetch_one(sql).await?;
    rsfx::schema::decode_str(&row).map_err(|error| {
        anyhow::anyhow!("the settings row does not decode: {error}")
    })
}

async fn write(
    sql: &SqliteClient,
    key: &str,
    query: &'static str,
    settings: &impl Serialize,
) -> engine::Result<()> {
    let settings = serde_json::to_string(settings)?;
    let write = sqlx::query(query).bind(settings).execute(sql);
    sql.reactivity()
        .mutation([key], async { write.await.map(drop) })
        .await?;
    Ok(())
}

pub async fn shared(sql: &SqliteClient) -> engine::Result<SharedSettings> {
    read(sql, READ_SHARED).await
}

pub async fn client(sql: &SqliteClient) -> engine::Result<ClientSettings> {
    read(sql, &READ_CLIENT).await
}

pub async fn set_shared(
    sql: &SqliteClient,
    settings: &SharedSettings,
) -> engine::Result<()> {
    write(sql, SHARED, WRITE_SHARED, settings).await
}

/// Writes the client section as it is, with none of [`set_client`]'s follow-ups.
pub async fn write_client(
    sql: &SqliteClient,
    settings: &ClientSettings,
) -> engine::Result<()> {
    write(sql, CLIENT, &WRITE_CLIENT, settings).await
}

/// The shared section now, then after each write.
pub fn watch_shared(
    sql: &SqliteClient,
) -> impl Stream<Item = engine::Result<SharedSettings>> + Send + use<> {
    let reader = sql.clone();
    sql.reactive([SHARED], move || {
        let sql = reader.clone();
        async move { shared(&sql).await }
    })
}

/// The client section now, then after each write.
pub fn watch_client(
    sql: &SqliteClient,
) -> impl Stream<Item = engine::Result<ClientSettings>> + Send + use<> {
    let reader = sql.clone();
    sql.reactive([CLIENT], move || {
        let sql = reader.clone();
        async move { client(&sql).await }
    })
}

/// Writes the client section, and carries a fullscreen change to the synced game options and
/// a telemetry change to crash reports.
#[tracing::instrument(skip_all)]
pub async fn set_client(
    state: &Desktop,
    settings: ClientSettings,
) -> engine::Result<()> {
    let sql = state.engine().pool();
    let _guard = state.synced_options().lock().await;
    let current = client(sql).await?;
    let synced =
        crate::synced_options::state::game_options_sync_is_enabled(state.db())
            .await?;
    let current_fullscreen = if synced {
        crate::synced_options::shared_fullscreen_value(state)
            .await?
            .unwrap_or(current.force_fullscreen)
    } else {
        current.force_fullscreen
    };
    let shared_fullscreen_changed =
        if synced && current_fullscreen != settings.force_fullscreen {
            crate::synced_options::update_shared_fullscreen_from_app(
                state,
                settings.force_fullscreen,
            )
            .await?
        } else {
            false
        };
    write_client(sql, &settings).await?;
    engine::crash_reports::set_enabled(settings.telemetry);

    if shared_fullscreen_changed {
        let result =
            crate::synced_options::sync_all_participating_instances(state)
                .await;
        if result.failed > 0 {
            tracing::warn!(
                "Fullscreen was saved, but {} synced instance(s) could not be updated",
                result.failed
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use futures::StreamExt;

    use super::*;

    #[tokio::test]
    async fn each_section_reads_back_what_was_written() {
        let dir = tempfile::tempdir().unwrap();
        let sql = crate::db::open(dir.path()).await.unwrap();

        let mut shared = super::shared(&sql).await.unwrap();
        shared.memory.maximum = 6144;
        shared.jvm_args = vec!["-Dfoo=bar".into()];
        shared.env_vars = vec![("KEY".into(), "value".into())];
        shared.hooks.wrapper = Some("gamemoderun".into());
        set_shared(&sql, &shared).await.unwrap();
        assert_eq!(super::shared(&sql).await.unwrap(), shared);

        let mut client = super::client(&sql).await.unwrap();
        client.locale = "fr-FR".into();
        client.discord_rpc = !client.discord_rpc;
        client.game_resolution.width = 1920;
        client.sandbox.allow_documents = true;
        client
            .feature_flags
            .insert("localhost_sign_in".into(), true);
        client.auto_download_updates = Some(false);
        client.custom_dir = Some("D:/Games".into());
        write_client(&sql, &client).await.unwrap();
        assert_eq!(super::client(&sql).await.unwrap(), client);
    }

    #[tokio::test]
    async fn a_watch_sends_the_section_then_each_write() {
        let dir = tempfile::tempdir().unwrap();
        let sql = crate::db::open(dir.path()).await.unwrap();
        let mut watch = Box::pin(watch_client(&sql));
        let mut client = watch.next().await.unwrap().unwrap();

        client.telemetry = !client.telemetry;
        write_client(&sql, &client).await.unwrap();

        assert_eq!(watch.next().await.unwrap().unwrap(), client);
    }
}
