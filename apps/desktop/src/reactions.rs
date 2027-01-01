//! The desktop follows the engine's live data: Discord and friends status show the running
//! instance, and the main window hides on launch and returns on exit. Synced options, packs,
//! screenshots, setting labels and onboarding catch up with each instance as it is created,
//! edited, changed on disk, removed or closed.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use engine::data::ProjectType;
use engine::state::{InstanceMetadata, ProcessMetadata};
use futures::{Stream, StreamExt};
use tauri::{AppHandle, Manager};

use crate::presence::{Presence, show_playing, start_presence};
use crate::state::{Desktop, WeakDesktop};

#[derive(Debug, PartialEq)]
enum WindowChange {
    Minimize,
    Restore,
}

/// Connects presence, starts synced options and follows the running games, the instance list
/// and `paths`, the files that change in instances.
pub fn start(
    engine: &Desktop,
    presence: Arc<Presence>,
    app: AppHandle,
    paths: impl Stream<Item = engine::ChangedPaths> + Send + 'static,
) {
    tauri::async_runtime::spawn(start_presence(
        engine.clone(),
        Arc::clone(&presence),
    ));
    sync::start_synced_options(engine.synced_options());
    tauri::async_runtime::spawn(catch_up(engine.clone()));
    tauri::async_runtime::spawn(follow_games(
        engine.downgrade(),
        presence,
        app,
        engine.process_manager.watch(),
    ));
    tauri::async_runtime::spawn(follow_instances(
        engine.downgrade(),
        instance_lists(engine),
    ));
    let weak = engine.downgrade();
    tauri::async_runtime::spawn(paths.for_each(move |changed| {
        let engine = weak.upgrade();
        async move {
            if let Some(engine) = engine {
                paths_changed(&engine, &changed.instance_id, &changed.paths)
                    .await;
            }
        }
    }));
}

/// What instances changed while the App was closed.
async fn catch_up(engine: Desktop) {
    if let Ok(instances) =
        engine::state::instances::load_instance_rows(engine.pool()).await
    {
        for instance in instances {
            if let Err(error) =
                crate::screenshots::reconcile_screenshots(&engine, &instance.id)
                    .await
            {
                tracing::warn!(
                    "Failed to reconcile screenshots for {} at startup: {error}",
                    instance.id
                );
            }
        }
    }
    sync::catch_up(engine.synced_options()).await;
}

async fn follow_games(
    engine: WeakDesktop,
    presence: Arc<Presence>,
    app: AppHandle,
    running: impl Stream<Item = Vec<ProcessMetadata>>,
) {
    let mut running = std::pin::pin!(running);
    // The main socket shows the games running when it connects.
    let Some(mut before) = running.next().await else {
        return;
    };
    while let Some(now) = running.next().await {
        let Some(engine) = engine.upgrade() else {
            return;
        };
        let (window, exited) = games_changed(&engine, &before, &now).await;
        show_playing(&presence, &now).await;
        if let Some(change) = window {
            change_window(&app, change);
        }
        for instance_id in exited {
            reconcile_synced_options(&engine, &instance_id).await;
        }
        before = now;
    }
}

/// How the window follows games launching and exiting, and the instances whose game exited.
async fn games_changed(
    engine: &Desktop,
    before: &[ProcessMetadata],
    now: &[ProcessMetadata],
) -> (Option<WindowChange>, Vec<String>) {
    let ids = |games: &[ProcessMetadata]| -> HashSet<uuid::Uuid> {
        games.iter().map(|game| game.uuid).collect()
    };
    let (before_ids, now_ids) = (ids(before), ids(now));
    let launched = now.iter().any(|game| !before_ids.contains(&game.uuid));
    let exited: Vec<_> = before
        .iter()
        .filter(|game| !now_ids.contains(&game.uuid))
        .map(|game| game.instance_id.clone())
        .collect();
    let window = match crate::settings::client(engine.pool()).await {
        Ok(settings) if launched => settings
            .hide_on_process_start
            .then_some(WindowChange::Minimize),
        Ok(settings) if !exited.is_empty() => settings
            .refocus_on_game_close
            .then_some(WindowChange::Restore),
        Ok(_) => None,
        Err(error) => {
            tracing::warn!("Failed to read window settings: {error}");
            None
        }
    };
    (window, exited)
}

/// The instance list now, then after each change. A list that fails to read is skipped.
fn instance_lists(
    engine: &Desktop,
) -> impl Stream<Item = Vec<InstanceMetadata>> + Send + use<> {
    let pool = engine.pool().clone();
    engine
        .pool()
        .reactive([engine::keys::INSTANCES], move || {
            let pool = pool.clone();
            async move {
                let listed = engine::state::list_instances(&pool).await;
                if let Err(error) = &listed {
                    tracing::warn!("Failed to read the instances: {error}");
                }
                Ok::<_, rsfx::Never>(listed.ok())
            }
        })
        .filter_map(|listed| std::future::ready(listed.ok().flatten()))
}

async fn follow_instances(
    engine: WeakDesktop,
    lists: impl Stream<Item = Vec<InstanceMetadata>>,
) {
    let mut lists = std::pin::pin!(lists);
    let mut instances = Instances::default();
    while let Some(list) = lists.next().await {
        let Some(engine) = engine.upgrade() else {
            return;
        };
        instances.follow(&engine, &list).await;
    }
}

/// The instances last seen, by id, with what synced options read of each.
#[derive(Default)]
struct Instances(Option<HashMap<String, serde_json::Value>>);

impl Instances {
    /// Catches up with `list`. The first list only reconciles the App's rows, which the startup
    /// passes of synced options and screenshots then follow.
    async fn follow(&mut self, engine: &Desktop, list: &[InstanceMetadata]) {
        let now: HashMap<_, _> = list
            .iter()
            .map(|metadata| {
                (metadata.instance.id.clone(), synced_inputs(metadata))
            })
            .collect();
        let ids_changed = self.0.as_ref().is_none_or(|before| {
            before.len() != now.len()
                || now.keys().any(|id| !before.contains_key(id))
        });
        if ids_changed
            && let Err(error) = crate::db::reconcile_instances(engine).await
        {
            tracing::warn!(
                "Failed to catch up with the engine's instances: {error}"
            );
        }
        if let Some(before) = &self.0 {
            for (id, inputs) in &now {
                match before.get(id) {
                    None => created(engine, id).await,
                    Some(previous) if previous != inputs => {
                        reconcile_synced_options(engine, id).await;
                    }
                    Some(_) => {}
                }
            }
            for id in before.keys().filter(|id| !now.contains_key(*id)) {
                removed(engine, id).await;
            }
        }
        self.0 = Some(now);
    }
}

/// What synced options read of an instance, so an edit to anything else, such as its play time,
/// does not reconcile it again.
fn synced_inputs(metadata: &InstanceMetadata) -> serde_json::Value {
    serde_json::json!([
        metadata.instance.install_stage,
        metadata.instance.path,
        metadata.applied_content_set.id,
        metadata.applied_content_set.game_version,
        metadata.applied_content_set.loader,
        metadata.link,
        metadata.launch_overrides,
    ])
}

async fn created(engine: &Desktop, instance_id: &str) {
    if let Err(error) = crate::onboarding::mark_created_instance(engine).await {
        tracing::warn!(
            "Failed to mark instance creation in onboarding checklist: {error}"
        );
    }
    reconcile_synced_options(engine, instance_id).await;
}

async fn removed(engine: &Desktop, instance_id: &str) {
    engine.forget_instance(instance_id);
    if let Err(error) = sync::remove_generated_instance_files(
        instance_id,
        engine.synced_options(),
    )
    .await
    {
        tracing::warn!(
            "Synced options could not catch up with {instance_id}: {error}"
        );
    }
}

async fn reconcile_synced_options(engine: &Desktop, instance_id: &str) {
    if let Err(error) = sync::reconcile_instance_synced_options(
        engine.synced_options(),
        instance_id,
    )
    .await
    {
        tracing::warn!(
            "Synced options could not catch up with {instance_id}: {error}"
        );
    }
}

async fn paths_changed(engine: &Desktop, instance_id: &str, paths: &[String]) {
    let mut option_files = BTreeSet::new();
    let (mut packs, mut locales, mut screenshots) = (false, false, false);
    for path in paths {
        let first = path.split('/').next().unwrap_or_default();
        match first {
            "options.txt" => {
                locales = true;
                option_files.insert(first);
            }
            "command_history.txt" | "hotbar.nbt" | "servers.dat" => {
                option_files.insert(first);
            }
            "screenshots" => screenshots = true,
            _ if ProjectType::iterator()
                .any(|project_type| project_type.get_folder() == first) =>
            {
                locales = true;
                packs |= matches!(first, "resourcepacks" | "datapacks");
            }
            _ => {}
        }
    }
    if packs {
        sync::queue_synced_pack_reconciliation(
            engine.synced_options(),
            instance_id,
        );
    }
    if locales {
        sync::queue_game_locale_index(engine.synced_options());
    }
    if screenshots
        && let Err(error) =
            crate::screenshots::reconcile_screenshots(engine, instance_id).await
    {
        tracing::warn!(
            "Failed to reconcile screenshots after filesystem change: {error}"
        );
    }
    for file_name in option_files {
        if let Err(error) = sync::reconcile_synced_option_file(
            engine.synced_options(),
            instance_id,
            file_name,
        )
        .await
        {
            tracing::warn!(
                "Failed to reconcile {file_name} after filesystem change: {error}"
            );
        }
    }
}

fn change_window(app: &AppHandle, change: WindowChange) {
    if crate::dev::window_hidden() {
        return;
    }
    // The ads webview makes "main" a multi-webview window, which only get_window finds.
    let Some(window) = app.get_window("main") else {
        return;
    };
    let changed = match change {
        WindowChange::Minimize => window.minimize(),
        WindowChange::Restore => {
            window.unminimize().and_then(|()| window.set_focus())
        }
    };
    if let Err(error) = changed {
        tracing::warn!("Failed to change the main window: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use engine::data::{ClientConfig, InstanceKind, InstanceLink, ModLoader};
    use engine::instance;
    use engine::state::Stop;

    rsfx::import!({ IconBackground, IconConfig } from "@amberite/contracts/icons");

    fn game(uuid: u128) -> ProcessMetadata {
        ProcessMetadata {
            uuid: uuid::Uuid::from_u128(uuid),
            instance_id: "instance".to_string(),
            instance_path: "instance".to_string(),
            instance_name: "Instance".to_string(),
            start_time: chrono::Utc::now(),
            stop: Stop::Ask,
        }
    }

    #[tokio::test]
    async fn the_window_follows_games_and_its_settings() {
        engine::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::data_dir::tests::open(dir.path(), None)
            .await
            .unwrap();
        let (none, one) = (vec![], vec![game(1)]);

        for (hide, refocus, on_launch, on_exit) in [
            (true, false, Some(WindowChange::Minimize), None),
            (false, true, None, Some(WindowChange::Restore)),
        ] {
            let mut settings =
                crate::settings::client(engine.pool()).await.unwrap();
            settings.hide_on_process_start = hide;
            settings.refocus_on_game_close = refocus;
            crate::settings::set_client(&engine, settings)
                .await
                .unwrap();

            assert_eq!(
                games_changed(&engine, &none, &one).await,
                (on_launch, vec![])
            );
            assert_eq!(
                games_changed(&engine, &one, &none).await,
                (on_exit, vec!["instance".to_string()])
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn created_and_removed_instances_are_followed() {
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::hooks::tests::offline_engine(dir.path()).await;
        let mut instances = Instances::default();
        let list = async || instance::list(&engine).await.unwrap();
        instances.follow(&engine, &list().await).await;
        let icon = IconConfig {
            background: IconBackground::Color {
                value: "#123456".to_string(),
            },
            symbol: "cube".to_string(),
        };
        let created = instance::create(
            &engine,
            InstanceKind::Client(ClientConfig {}),
            "Followed".to_string(),
            "1.21.1".to_string(),
            ModLoader::Vanilla,
            None,
            None,
            Some(icon.clone()),
            InstanceLink::Unmanaged,
            None,
            None,
        )
        .await
        .unwrap();
        let id = created.instance.id;

        let onboarding = async || {
            crate::onboarding::state::get_onboarding_checklist(engine.db())
                .await
                .unwrap()
                .has_created_instance
        };
        let synced = async || {
            sync::state::all_instance_synced_options(engine.db())
                .await
                .unwrap()
                .contains_key(&id)
        };
        assert!(!onboarding().await);
        instances.follow(&engine, &list().await).await;
        assert!(onboarding().await);
        assert!(synced().await);
        let joined = chrono::Utc::now();
        engine
            .worlds
            .lists()
            .record_join(&id, "play.example", 25565, joined)
            .await;
        let joins = async || {
            crate::library::join_log::joins(engine.db(), &id)
                .await
                .unwrap()
        };
        assert!(!joins().await.is_empty());
        let favorites = crate::library::groups::FAVORITES_GROUP_ID.to_string();
        crate::library::groups::set_group_memberships(
            &engine,
            vec![crate::library::groups::InstanceGroupMembershipUpdate {
                instance_id: id.clone(),
                group_ids: vec![favorites.clone()],
            }],
        )
        .await
        .unwrap();
        let groups = async || {
            crate::library::groups::list_memberships(engine.db())
                .await
                .unwrap()
        };
        assert_eq!(groups().await[&id], [favorites]);

        let generated =
            sync::get_synced_options_folder(engine.synced_options())
                .await
                .unwrap()
                .join("servers/generated")
                .join(id.replace(':', "_"));
        std::fs::create_dir_all(&generated).unwrap();
        let hidden = crate::library::hidden_instances::set_instance_hidden(
            "user",
            &id,
            true,
            engine.db(),
        );
        hidden.await.unwrap();
        instance::remove(&engine, &id).await.unwrap();
        instances.follow(&engine, &list().await).await;
        assert!(!generated.exists());
        let hidden = crate::library::hidden_instances::get_hidden_instance_ids(
            "user",
            engine.db(),
        );
        assert!(hidden.await.unwrap().is_empty());
        assert!(!synced().await);
        assert!(joins().await.is_empty());
        assert!(groups().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn playing_an_instance_does_not_reconcile_it() {
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::hooks::tests::offline_engine(dir.path()).await;
        let mut played = crate::hooks::tests::create(&engine).await;
        let before = synced_inputs(&played);
        played.instance.recent_time_played += 90;
        played.instance.last_played = Some(chrono::Utc::now());
        assert_eq!(synced_inputs(&played), before);
        played.applied_content_set.game_version = "1.20.1".to_string();
        assert_ne!(synced_inputs(&played), before);
    }
}
