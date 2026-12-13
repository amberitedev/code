//! The desktop follows engine events: Discord and friends status show the running instance, and
//! the main window hides on launch and returns on exit. Synced options, packs, screenshots,
//! setting labels, onboarding, recent icons and server joins catch up with each instance as it is
//! created, edited, changed on disk, removed, installed, played or closed.

use std::collections::BTreeSet;
use std::sync::Arc;

use engine::data::ProjectType;
use engine::install::{InstallJobKind, InstallJobStatus};
use engine::{
    Event, InstancePayload, InstancePayloadType, ProcessPayload,
    ProcessPayloadType,
};
use tauri::{AppHandle, Manager};
use tokio::sync::broadcast::{Receiver, error::RecvError};

use crate::local_api::events::AppEvent;
use crate::presence::{Presence, show_presence, start_presence};
use crate::state::{Desktop, WeakDesktop};

#[derive(Debug, PartialEq)]
struct Reaction {
    presence: bool,
    window: Option<WindowChange>,
}

#[derive(Debug, PartialEq)]
enum WindowChange {
    Minimize,
    Restore,
}

/// Connects presence, starts synced options and reacts to `events`, which must be subscribed
/// before the engine starts so no event is missed.
pub fn start(
    engine: &Desktop,
    presence: Arc<Presence>,
    app: AppHandle,
    events: Receiver<Event>,
) {
    tauri::async_runtime::spawn(start_presence(
        engine.clone(),
        Arc::clone(&presence),
    ));
    let app_events = engine.app_events().clone();
    crate::synced_options::start_synced_options(engine, move || {
        let _ = app_events.send(AppEvent::GameOptionLocalesUpdated);
    });
    let reconciling = engine.clone();
    tauri::async_runtime::spawn(async move {
        reconcile_instances(&reconciling).await;
    });
    tauri::async_runtime::spawn(react(
        engine.downgrade(),
        presence,
        app,
        events,
    ));
}

async fn react(
    engine: WeakDesktop,
    presence: Arc<Presence>,
    app: AppHandle,
    mut events: Receiver<Event>,
) {
    loop {
        let reaction = match events.recv().await {
            Ok(event) => {
                let Some(engine) = engine.upgrade() else {
                    return;
                };
                if !matches!(
                    event,
                    Event::Log(_)
                        | Event::Loading(_)
                        | Event::FilesChanged { .. }
                ) {
                    tauri::async_runtime::spawn(follow(
                        engine.clone(),
                        event.clone(),
                    ));
                }
                reaction(&engine, &event).await
            }
            Err(RecvError::Lagged(_)) => {
                if let Some(engine) = engine.upgrade() {
                    tauri::async_runtime::spawn(async move {
                        reconcile_instances(&engine).await;
                        if let Err(error) =
                            crate::synced_options::reconcile_all_synced_options(
                                &engine,
                            )
                            .await
                        {
                            tracing::warn!(
                                "Failed to reconcile synced options after missed events: {error}"
                            );
                        }
                    });
                }
                Some(Reaction {
                    presence: true,
                    window: None,
                })
            }
            Err(RecvError::Closed) => return,
        };
        let Some(reaction) = reaction else { continue };
        if reaction.presence
            && let Some(engine) = engine.upgrade()
        {
            show_presence(&engine, &presence).await;
        }
        if let Some(change) = reaction.window {
            change_window(&app, change);
        }
    }
}

async fn reconcile_instances(engine: &Desktop) {
    if let Err(error) = crate::db::reconcile_instances(engine).await {
        tracing::warn!(
            "Failed to catch up with the engine's instances: {error}"
        );
    }
}

async fn reaction(engine: &Desktop, event: &Event) -> Option<Reaction> {
    match event {
        Event::Process(process) => {
            let window = match crate::settings::client(engine.pool()).await {
                Ok(settings) => match process.event {
                    ProcessPayloadType::Launched => settings
                        .hide_on_process_start
                        .then_some(WindowChange::Minimize),
                    ProcessPayloadType::Finished => settings
                        .refocus_on_game_close
                        .then_some(WindowChange::Restore),
                },
                Err(error) => {
                    tracing::warn!("Failed to read window settings: {error}");
                    None
                }
            };
            Some(Reaction {
                presence: true,
                window,
            })
        }
        _ => None,
    }
}

async fn follow(engine: Desktop, event: Event) {
    let (instance_id, result) = match event {
        Event::Instance(InstancePayload { instance_id, event }) => {
            let result = match event {
                InstancePayloadType::Created => {
                    if let Err(error) =
                        crate::synced_options::state::insert_default_instance_sync_preferences(
                            &instance_id,
                            engine.db(),
                        )
                        .await
                    {
                        tracing::warn!(
                            "Failed to give {instance_id} the default synced options: {error}"
                        );
                    }
                    if let Err(error) =
                        crate::onboarding::mark_created_instance(&engine).await
                    {
                        tracing::warn!(
                            "Failed to mark instance creation in onboarding checklist: {error}"
                        );
                    }
                    if let Err(error) =
                        remember_icon(&engine, &instance_id).await
                    {
                        tracing::warn!(
                            "Failed to add {instance_id}'s icon to the recent icons: {error}"
                        );
                    }
                    crate::synced_options::reconcile_instance_synced_options(
                        &engine,
                        &instance_id,
                    )
                    .await
                }
                InstancePayloadType::ServerJoined {
                    host,
                    port,
                    timestamp,
                } => {
                    record_join(&engine, &instance_id, &host, port, &timestamp)
                        .await;
                    return;
                }
                InstancePayloadType::Edited => {
                    crate::synced_options::reconcile_instance_synced_options(
                        &engine,
                        &instance_id,
                    )
                    .await
                }
                InstancePayloadType::Removed => {
                    engine.forget_instance(&instance_id);
                    if let Err(error) =
                        crate::db::forget_instance(engine.db(), &instance_id)
                            .await
                    {
                        tracing::warn!(
                            "Failed to forget instance {instance_id}: {error}"
                        );
                    }
                    crate::synced_options::remove_generated_instance_files(
                        &instance_id,
                        &engine,
                    )
                    .await
                }
                _ => Ok(()),
            };
            (instance_id, result)
        }
        Event::Process(ProcessPayload {
            instance_id,
            event: ProcessPayloadType::Finished,
            ..
        }) => {
            let result =
                crate::synced_options::reconcile_instance_synced_options(
                    &engine,
                    &instance_id,
                )
                .await;
            (instance_id, result)
        }
        Event::InstallJob(job)
            if matches!(job.status, InstallJobStatus::Succeeded) =>
        {
            crate::synced_options::queue_game_locale_index(&engine);
            if let Some(instance_id) = &job.instance_id
                && matches!(job.kind, InstallJobKind::BulkUpdateContent)
            {
                crate::synced_options::reconcile_synced_packs_after_content_change(
                    &engine,
                    instance_id,
                )
                .await;
            }
            return;
        }
        Event::PathsChanged { instance_id, paths } => {
            paths_changed(&engine, &instance_id, &paths).await;
            return;
        }
        _ => return,
    };
    if let Err(error) = result {
        tracing::warn!(
            "Synced options could not catch up with {instance_id}: {error}"
        );
    }
}

async fn record_join(
    engine: &Desktop,
    instance_id: &str,
    host: &str,
    port: u16,
    timestamp: &str,
) {
    let recorded = match chrono::DateTime::parse_from_rfc3339(timestamp) {
        Ok(time) => {
            crate::library::join_log::record(
                engine.db(),
                instance_id,
                host,
                port,
                time.to_utc(),
            )
            .await
        }
        Err(error) => Err(anyhow::Error::new(error)),
    };
    if let Err(error) = recorded {
        tracing::warn!("Failed to record joining {host}:{port}: {error}");
    }
}

/// Puts a new instance's created icon among the icon editor's recents.
async fn remember_icon(
    engine: &Desktop,
    instance_id: &str,
) -> engine::Result<()> {
    let Some(config) = engine::instance::get(engine, instance_id)
        .await?
        .and_then(|metadata| metadata.icon_config)
    else {
        return Ok(());
    };
    crate::library::recent_icons::record(&config, engine.db()).await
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
        crate::synced_options::queue_synced_pack_reconciliation(
            engine,
            instance_id,
        );
    }
    if locales {
        crate::synced_options::queue_game_locale_index(engine);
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
        if let Err(error) = crate::synced_options::reconcile_synced_option_file(
            engine,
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
    use engine::data::{IconBackground, IconConfig, InstanceLink, ModLoader};
    use engine::{ProcessPayload, instance};

    fn process(event: ProcessPayloadType) -> Event {
        Event::Process(ProcessPayload {
            instance_id: "instance".to_string(),
            uuid: uuid::Uuid::nil().to_string(),
            event,
            crashed: false,
            message: String::new(),
        })
    }

    #[tokio::test]
    async fn process_events_update_presence_and_follow_the_window_settings() {
        engine::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::data_dir::tests::open(dir.path(), None)
            .await
            .unwrap();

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

            for (event, window) in [
                (ProcessPayloadType::Launched, on_launch),
                (ProcessPayloadType::Finished, on_exit),
            ] {
                assert_eq!(
                    reaction(&engine, &process(event)).await,
                    Some(Reaction {
                        presence: true,
                        window,
                    })
                );
            }
        }
    }

    async fn next_instance_event(
        events: &mut Receiver<Event>,
        wanted: fn(&InstancePayloadType) -> bool,
    ) -> Event {
        loop {
            let event = events.recv().await.unwrap();
            if let Event::Instance(payload) = &event
                && wanted(&payload.event)
            {
                return event;
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn created_and_removed_instances_are_followed() {
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::hooks::tests::offline_engine(dir.path()).await;
        let mut events = engine.events.subscribe();
        let icon = IconConfig {
            background: IconBackground::Color {
                value: "#123456".to_string(),
            },
            symbol: "cube".to_string(),
        };
        let created = instance::create(
            &engine,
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

        let event = next_instance_event(&mut events, |event| {
            matches!(event, InstancePayloadType::Created)
        })
        .await;
        let onboarding = async || {
            crate::onboarding::get(&engine)
                .await
                .unwrap()
                .has_created_instance
        };
        let synced = async || {
            crate::synced_options::state::all_instance_synced_options(
                engine.db(),
            )
            .await
            .unwrap()
            .contains_key(&id)
        };
        assert!(!onboarding().await);
        follow(engine.clone(), event).await;
        assert!(onboarding().await);
        assert!(synced().await);
        let recents = crate::library::recent_icons::list(engine.db());
        assert_eq!(recents.await.unwrap(), [icon]);
        let joined = Event::Instance(InstancePayload {
            instance_id: id.clone(),
            event: InstancePayloadType::ServerJoined {
                host: "play.example".to_string(),
                port: 25565,
                timestamp: "2026-01-02T03:04:05+00:00".to_string(),
            },
        });
        follow(engine.clone(), joined).await;
        let joins = async || {
            crate::library::join_log::joins(engine.db(), &id)
                .await
                .unwrap()
        };
        assert_eq!(
            joins().await[&("play.example".to_string(), 25565)].to_rfc3339(),
            "2026-01-02T03:04:05+00:00"
        );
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
            crate::synced_options::get_synced_options_folder(&engine)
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
        let folder = instance::get_full_path(&engine, &id).await.unwrap();
        instance::remove(&engine, &id).await.unwrap();
        let removed = next_instance_event(&mut events, |event| {
            matches!(event, InstancePayloadType::Removed)
        })
        .await;
        follow(engine.clone(), removed).await;
        assert!(!generated.exists());
        let hidden = crate::library::hidden_instances::get_hidden_instance_ids(
            "user",
            engine.db(),
        );
        assert!(hidden.await.unwrap().is_empty());
        assert!(!synced().await);
        assert!(joins().await.is_empty());
        assert!(groups().await.is_empty());

        // An edit can still be in flight for an instance removed under it.
        let edited = Event::Instance(InstancePayload {
            instance_id: id.clone(),
            event: InstancePayloadType::Edited,
        });
        follow(engine.clone(), edited).await;
        assert!(!folder.exists());
        crate::synced_options::reconcile_instance_synced_options(&engine, &id)
            .await
            .unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn following_a_synced_instance_settles() {
        let dir = tempfile::tempdir().unwrap();
        let engine = crate::hooks::tests::offline_engine(dir.path()).await;
        let id = crate::hooks::tests::create(&engine).await.instance.id;
        // A library that places packs makes every pack pass emit Synced.
        let packs = crate::synced_options::get_synced_options_folder(&engine)
            .await
            .unwrap()
            .join("packs");
        std::fs::create_dir_all(&packs).unwrap();
        std::fs::write(
            packs.join("packs.json"),
            format!(r#"{{"packs":{{}},"instances":{{"{id}":{{}}}}}}"#),
        )
        .unwrap();
        crate::synced_options::start_synced_options(&engine, || {});
        let mut events = engine.events.subscribe();

        follow(
            engine.clone(),
            Event::Instance(InstancePayload {
                instance_id: id.clone(),
                event: InstancePayloadType::Synced,
            }),
        )
        .await;
        let mut synced = 0;
        while let Ok(event) = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            events.recv(),
        )
        .await
        {
            let event = event.unwrap();
            if matches!(
                &event,
                Event::Instance(InstancePayload {
                    event: InstancePayloadType::Synced,
                    ..
                })
            ) {
                synced += 1;
                assert!(synced < 5, "following Synced keeps re-running packs");
            }
            follow(engine.clone(), event).await;
        }
    }
}
