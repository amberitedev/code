//! The App's side of the engine's instance changes. Synced options, packs and servers keep up
//! through modpack updates, removals, content changes and server-list edits.

use std::path::Path;
use std::sync::{Arc, OnceLock, Weak};

use engine::{
    Engine, InstanceHooks, PackOverrides, PackServers, SavedSecrets,
    access::BoxFuture,
    instances::{
        diagnostics::Secrets,
        worlds::{ServerJoins, ServerLists},
    },
    server_list::{DesyncServerMode, ServerListError, ServerRecord},
};
use instances::{InstanceMetadata, SandboxMode};
use quartz_nbt::NbtCompound;
use sync::SyncedOptions;
use uuid::Uuid;

use crate::accounts::state::Credentials;
use crate::state::DesktopState;

rsfx::import!({ ContentRow } from "@amberite/contracts/engine");

pub struct DesktopHooks {
    engine: OnceLock<Weak<Engine>>,
    state: Arc<DesktopState>,
}

impl DesktopHooks {
    pub fn new(state: Arc<DesktopState>) -> Self {
        Self {
            engine: OnceLock::new(),
            state,
        }
    }

    /// The engine these hooks serve, which is alive while it calls them.
    fn engine(&self) -> Arc<Engine> {
        self.engine
            .get()
            .and_then(Weak::upgrade)
            .expect("the engine binds its hooks and outlives their calls")
    }

    fn synced(&self) -> SyncedOptions {
        SyncedOptions::new(
            self.engine(),
            Arc::clone(&self.state.synced_options),
        )
    }
}

impl InstanceHooks for DesktopHooks {
    fn bind(&self, engine: Weak<Engine>) {
        let _ = self.engine.set(engine);
    }

    fn before_pack_update<'a>(
        &'a self,
        _: &'a Engine,
        instance_id: &'a str,
    ) -> BoxFuture<'a, engine::Result<()>> {
        Box::pin(async move {
            if sync::state::is_server(&self.synced(), instance_id).await? {
                return Ok(());
            }
            sync::prepare_instance_update(&self.synced(), instance_id).await
        })
    }

    fn minecraft_token<'a>(
        &'a self,
        account: Uuid,
    ) -> BoxFuture<'a, engine::Result<Option<String>>> {
        Box::pin(async move {
            let account =
                Credentials::renewed(account, &self.state.accounts).await?;
            Ok(account.map(|account| account.access_token))
        })
    }

    fn sandbox_mode(&self) -> BoxFuture<'_, engine::Result<SandboxMode>> {
        Box::pin(async {
            let engine = self.engine();
            let settings = crate::settings::client(engine.pool()).await?;
            Ok(crate::launch::sandbox(settings.sandbox).mode)
        })
    }

    fn after_pack_update<'a>(
        &'a self,
        _: &'a Engine,
        instance_id: &'a str,
        overrides: PackOverrides,
    ) -> BoxFuture<'a, engine::Result<()>> {
        Box::pin(async move {
            let synced = self.synced();
            if sync::state::is_server(&synced, instance_id).await? {
                return Ok(());
            }
            match overrides.servers {
                PackServers::Untouched => {}
                PackServers::Ignored => {
                    sync::discard_modpack_servers(instance_id, &synced).await?;
                }
                PackServers::Pack(list) => {
                    sync::capture_modpack_server_override(
                        &synced,
                        instance_id,
                        list,
                    )
                    .await?;
                }
            }
            if let Err(error) = sync::capture_game_options_pack_base(
                &synced,
                instance_id,
                overrides.game_options,
            )
            .await
            {
                tracing::warn!(
                    "The pack was applied, but its options.txt could not be captured for game-settings sync: {error}"
                );
            }
            sync::reconcile_instance_after_pack_update(&synced, instance_id)
                .await
        })
    }

    fn copied<'a>(
        &'a self,
        source: &'a str,
        copy: &'a str,
    ) -> BoxFuture<'a, engine::Result<()>> {
        Box::pin(async move {
            sync::state::copy_instance_rows(&self.synced(), source, copy).await
        })
    }

    fn removing<'a>(&'a self) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async {
            Box::new(self.state.synced_options.lock().await) as Box<dyn Send>
        })
    }

    fn decorate_content<'a>(
        &'a self,
        instance_id: &'a str,
        rows: &'a mut [ContentRow],
    ) -> BoxFuture<'a, engine::Result<()>> {
        Box::pin(async move {
            sync::decorate_content(instance_id, rows, &self.synced()).await
        })
    }

    fn installed<'a>(&'a self, _: &'a Engine, _: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            sync::queue_game_locale_index(&self.synced());
        })
    }

    fn content_installed<'a>(
        &'a self,
        _: &'a Engine,
        instance_id: &'a str,
        path: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            sync::sync_new_pack(&self.synced(), instance_id, path).await
        })
    }

    fn content_changed<'a>(
        &'a self,
        _: &'a Engine,
        instance_id: &'a str,
        paths: &'a [&'a str],
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            if paths.iter().any(|path| sync::is_pack_path(path)) {
                sync::reconcile_synced_packs_after_content_change(
                    &self.synced(),
                    instance_id,
                )
                .await;
            }
        })
    }
}

impl Secrets for DesktopHooks {
    fn saved(&self) -> BoxFuture<'_, engine::Result<SavedSecrets>> {
        Box::pin(async {
            crate::accounts::saved_secrets(
                &self.state.accounts,
                &self.engine().sessions,
            )
            .await
        })
    }
}

impl ServerLists for DesktopHooks {
    fn server_joins<'a>(
        &'a self,
        instance_id: &'a str,
    ) -> BoxFuture<'a, Result<ServerJoins, ServerListError>> {
        Box::pin(async {
            Ok(crate::library::join_log::joins(&self.state.db, instance_id)
                .await?)
        })
    }

    fn record_join<'a>(
        &'a self,
        instance_id: &'a str,
        host: &'a str,
        port: u16,
        time: chrono::DateTime<chrono::Utc>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let recorded = crate::library::join_log::record(
                &self.state.db,
                instance_id,
                host,
                port,
                time,
            );
            if let Err(error) = recorded.await {
                tracing::warn!(
                    "Failed to record joining {host}:{port}: {error}"
                );
            }
        })
    }

    fn list_servers<'a>(
        &'a self,
        metadata: &'a InstanceMetadata,
        _: &'a Path,
    ) -> BoxFuture<'a, Result<Vec<ServerRecord>, ServerListError>> {
        Box::pin(async move {
            let synced = self.synced();
            let Some(metadata) =
                sync::state::with_synced_options(&synced, metadata).await?
            else {
                return Ok(Vec::new());
            };
            Ok(sync::list_server_records(&metadata, &synced).await?)
        })
    }

    fn add_server<'a>(
        &'a self,
        metadata: &'a InstanceMetadata,
        _: &'a Path,
        data: NbtCompound,
    ) -> BoxFuture<'a, Result<String, ServerListError>> {
        Box::pin(async move {
            let synced = self.synced();
            let Some(metadata) =
                sync::state::with_synced_options(&synced, metadata).await?
            else {
                return Err(ServerListError::NoList);
            };
            Ok(sync::add_user_server(&metadata, data, &synced).await?)
        })
    }

    fn ensure_managed_server<'a>(
        &'a self,
        metadata: &'a InstanceMetadata,
        _: &'a Path,
        data: NbtCompound,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            let synced = self.synced();
            let Some(metadata) =
                sync::state::with_synced_options(&synced, metadata).await?
            else {
                return Ok(());
            };
            Ok(sync::ensure_managed_server(&metadata, data, &synced).await?)
        })
    }

    fn update_server<'a>(
        &'a self,
        metadata: &'a InstanceMetadata,
        _: &'a Path,
        index: usize,
        name: String,
        address: String,
        accept_textures: Option<bool>,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            let synced = self.synced();
            let Some(metadata) =
                sync::state::with_synced_options(&synced, metadata).await?
            else {
                return Err(ServerListError::NoList);
            };
            Ok(sync::update_server_by_index(
                &metadata,
                index,
                name,
                address,
                accept_textures,
                &synced,
            )
            .await?)
        })
    }

    fn remove_server<'a>(
        &'a self,
        metadata: &'a InstanceMetadata,
        _: &'a Path,
        index: usize,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            let synced = self.synced();
            let Some(metadata) =
                sync::state::with_synced_options(&synced, metadata).await?
            else {
                return Err(ServerListError::NoList);
            };
            Ok(sync::remove_server_by_index(&metadata, index, &synced).await?)
        })
    }

    fn remove_managed_servers<'a>(
        &'a self,
        instance_id: &'a str,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            if sync::state::is_server(&self.synced(), instance_id).await? {
                return Ok(());
            }
            Ok(sync::remove_managed_servers(instance_id, &self.synced())
                .await?)
        })
    }

    fn discard_modpack_servers<'a>(
        &'a self,
        instance_id: &'a str,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            if sync::state::is_server(&self.synced(), instance_id).await? {
                return Ok(());
            }
            Ok(sync::discard_modpack_servers(instance_id, &self.synced())
                .await?)
        })
    }

    fn desync_server<'a>(
        &'a self,
        instance_id: &'a str,
        server_id: &'a str,
        mode: DesyncServerMode,
    ) -> BoxFuture<'a, Result<(), ServerListError>> {
        Box::pin(async move {
            Ok(sync::desync_server(
                &self.synced(),
                instance_id,
                server_id,
                mode,
            )
            .await?)
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::state::Desktop;
    use engine::{GameOptionsPackSource, PackGameOptions, instance};
    use instances::{
        ClientConfig, InstanceKind, InstanceLink, InstanceSyncedOption,
        ModLoader, ServerConfig,
    };

    /// The App's engine, with the synced options that need Mojang's version manifest turned off
    /// so nothing reaches the network.
    pub(crate) async fn offline_engine(dir: &Path) -> Desktop {
        let engine = crate::data_dir::tests::open(dir, None).await.unwrap();
        for option in [
            InstanceSyncedOption::GameOptions,
            InstanceSyncedOption::CommandHistory,
            InstanceSyncedOption::MultiplayerServers,
            InstanceSyncedOption::CreativeHotbars,
        ] {
            sync::set_global_synced_option(
                engine.synced_options(),
                option,
                false,
                None,
            )
            .await
            .unwrap();
        }
        engine
    }

    pub(crate) async fn create(engine: &Desktop) -> InstanceMetadata {
        create_as(engine, InstanceKind::Client(ClientConfig {})).await
    }

    async fn create_as(
        engine: &Desktop,
        kind: InstanceKind,
    ) -> InstanceMetadata {
        instance::create(
            engine,
            kind,
            "Followed".to_string(),
            "1.21.1".to_string(),
            ModLoader::Vanilla,
            None,
            None,
            None,
            InstanceLink::Unmanaged,
            None,
            None,
        )
        .await
        .unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_recorded_join_is_one_the_engine_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let id = create(&engine).await.instance.id;
        let time = chrono::DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
            .unwrap()
            .to_utc();
        let lists = engine.worlds.lists();
        lists.record_join(&id, "play.example", 25565, time).await;
        let joins = lists.server_joins(&id).await.unwrap();
        assert_eq!(joins[&("play.example".to_owned(), 25565)], time);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_list_call_it_refuses_says_why() {
        use engine::instances::worlds::WorldsError;

        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let metadata = create(&engine).await;
        let id = metadata.instance.id.clone();

        let none = engine.worlds.remove_server(&id, 0).await.unwrap_err();
        assert!(matches!(
            none,
            WorldsError::Servers(ServerListError::NoServerThere)
        ));
        // Syncing is off for this instance.
        let unsynced = engine
            .worlds
            .lists()
            .desync_server(
                &id,
                "server",
                DesyncServerMode::KeepInOtherInstances,
            )
            .await
            .unwrap_err();
        assert!(matches!(unsynced, ServerListError::NotSyncing));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_gets_none_of_a_players_files() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let player = create(&engine).await;
        let server =
            create_as(&engine, InstanceKind::Server(ServerConfig::new(25565)))
                .await;
        let id = server.instance.id.as_str();
        let synced = sync::state::list_instances(engine.synced_options())
            .await
            .unwrap();
        assert_eq!(
            synced
                .iter()
                .map(|synced| synced.instance.id.as_str())
                .collect::<Vec<_>>(),
            [player.instance.id.as_str()]
        );
        assert!(
            sync::state::get_instance(engine.synced_options(), id)
                .await
                .unwrap()
                .is_none()
        );

        let hooks = engine.hooks();
        let ensure_server = async |id: &str| {
            engine
                .worlds
                .ensure_managed_server(id, "Play".into(), "play.example".into())
                .await
                .unwrap();
        };
        let folder = async |id: &str| {
            instance::get_full_path(&engine, id).await.unwrap()
        };
        // What the same calls do to a player's instance.
        ensure_server(&player.instance.id).await;
        let played = folder(&player.instance.id).await;
        assert!(played.join("servers.dat").exists());

        ensure_server(id).await;
        let lists = engine.worlds.lists();
        let entry = engine::server_list::server_data(
            "Play".into(),
            "play.example".into(),
            None,
        );
        let file = folder(id).await.join("servers.dat");
        assert!(lists.add_server(&server, &file, entry).await.is_err());
        // An update of the server's pack, as the engine runs it around the pack's files.
        hooks.before_pack_update(&engine, id).await.unwrap();
        let overrides = PackOverrides {
            servers: PackServers::Pack(None),
            game_options: None,
        };
        hooks
            .after_pack_update(&engine, id, overrides)
            .await
            .unwrap();
        lists.discard_modpack_servers(id).await.unwrap();
        lists.remove_managed_servers(id).await.unwrap();
        sync::reconcile_instance_synced_options(engine.synced_options(), id)
            .await
            .unwrap();
        let folder = folder(id).await;
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pack_update_keeps_a_changed_options_value() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let id = create(&engine).await.instance.id;
        let options = instance::get_full_path(&engine, &id)
            .await
            .unwrap()
            .join("options.txt");
        std::fs::write(&options, "fov:0.75\n").unwrap();

        engine
            .hooks()
            .before_pack_update(&engine, &id)
            .await
            .unwrap();
        std::fs::write(&options, "fov:0.0\n").unwrap();
        let overrides = PackOverrides {
            servers: PackServers::Untouched,
            game_options: None,
        };
        engine
            .hooks()
            .after_pack_update(&engine, &id, overrides)
            .await
            .unwrap();

        assert_eq!(std::fs::read_to_string(&options).unwrap(), "fov:0.75\n");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_packs_options_are_the_instances_only_where_it_has_none() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let id = create(&engine).await.instance.id;
        let options = instance::get_full_path(&engine, &id)
            .await
            .unwrap()
            .join("options.txt");
        let hooks = engine.hooks();
        let update = async |document: &str| {
            hooks.before_pack_update(&engine, &id).await.unwrap();
            let overrides = PackOverrides {
                servers: PackServers::Untouched,
                game_options: Some(PackGameOptions {
                    source: GameOptionsPackSource::OverridesYosbr,
                    document: Some(document.into()),
                    keybindings: None,
                }),
            };
            hooks
                .after_pack_update(&engine, &id, overrides)
                .await
                .unwrap();
            std::fs::read_to_string(&options).unwrap()
        };
        assert_eq!(update("fov:0.0\n").await, "fov:0.0\n");
        std::fs::write(&options, "fov:0.75\n").unwrap();
        assert_eq!(update("fov:0.5\n").await, "fov:0.75\n");

        let base: Vec<u8> = sqlx::query_scalar(
            "SELECT document FROM instance_game_option_pack_bases WHERE instance_id = ?",
        )
        .bind(&id)
        .fetch_one(engine.pool())
        .await
        .unwrap();
        assert_eq!(base, b"fov:0.5\n");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_copied_server_list_adds_nothing_to_everyones() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let synced = engine.synced_options();
        let version = |id: &str, kind: &str, released: &str| {
            serde_json::json!({
                "id": id, "type": kind, "url": "http://127.0.0.1:1/",
                "time": released, "releaseTime": released,
                "sha1": "0".repeat(40), "complianceLevel": 1,
            })
        };
        let versions = serde_json::from_value(serde_json::json!({
            "latest": { "release": "1.21.1", "snapshot": "1.21.1" },
            "versions": [
                version("1.21.1", "release", "2024-08-08T00:00:00Z"),
                version("b1.8", "old_beta", "2011-09-14T00:00:00Z"),
            ],
        }))
        .unwrap();
        engine::install::stub::minecraft_versions(&engine, versions).await;
        sync::set_global_synced_option(
            synced,
            InstanceSyncedOption::MultiplayerServers,
            true,
            None,
        )
        .await
        .unwrap();
        let add = async || {
            let id = create(&engine).await.instance.id;
            crate::db::reconcile_instances(&engine).await.unwrap();
            id
        };
        let servers = async |id: &str| {
            let instance = sync::state::get_instance(synced, id).await;
            let instance = instance.unwrap().unwrap();
            sync::list_server_records(&instance, synced).await.unwrap()
        };
        let names = async |id: &str| -> Vec<String> {
            servers(id).await.iter().map(ServerRecord::name).collect()
        };

        let (source, other) = (add().await, add().await);
        let file = async |id: &str| {
            let folder = instance::get_full_path(&engine, id).await.unwrap();
            folder.join("servers.dat")
        };
        let mut files = Vec::new();
        for name in ["Own", "Everyones"] {
            let instance = sync::state::get_instance(synced, &source).await;
            let data = engine::server_list::server_data(
                name.into(),
                format!("{name}.example"),
                None,
            );
            sync::add_user_server(&instance.unwrap().unwrap(), data, synced)
                .await
                .unwrap();
            files.push(std::fs::read(file(&source).await).unwrap());
        }
        let own = servers(&source).await.swap_remove(0);
        sync::desync_server(
            synced,
            &source,
            &own.id,
            DesyncServerMode::RemoveFromOtherInstances,
        )
        .await
        .unwrap();
        assert_eq!(names(&other).await, ["Everyones"]);

        let copy = async |contents: Vec<u8>| {
            let copy = add().await;
            // A copy that failed runs the hook again.
            for _ in 0..2 {
                engine.hooks().copied(&source, &copy).await.unwrap();
            }
            std::fs::write(file(&copy).await, contents).unwrap();
            sync::reconcile_instance_synced_options(synced, &copy)
                .await
                .unwrap();
            assert_eq!(names(&copy).await, ["Own", "Everyones"]);
            assert_eq!(names(&source).await, ["Own", "Everyones"]);
            assert_eq!(names(&other).await, ["Everyones"]);
        };
        copy(std::fs::read(file(&source).await).unwrap()).await;

        // The source's file misses a server when the App ended before it wrote that one.
        sqlx::query("UPDATE instance_sync_checkpoints SET status = 'pending' WHERE instance_id = ?")
            .bind(&source)
            .execute(engine.db())
            .await
            .unwrap();
        copy(files.swap_remove(0)).await;
    }

    #[tokio::test]
    async fn the_removing_hook_waits_for_a_synced_options_pass_in_flight() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;

        let pass = engine.synced_options().lock().await;
        // What an instance's removal holds before it deletes the folder.
        let mut removing = std::pin::pin!(engine.hooks().removing());
        assert!(futures::poll!(removing.as_mut()).is_pending());
        drop(pass);
        removing.await;
    }
}
