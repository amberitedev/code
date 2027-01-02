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
        overrides: PackOverrides<'a>,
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
                PackServers::Pack(path) => {
                    sync::capture_modpack_server_override(
                        &synced,
                        instance_id,
                        path,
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
    use engine::instance;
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
        create_as(engine, InstanceKind::Client(ClientConfig {}), "1.21.1").await
    }

    async fn create_as(
        engine: &Desktop,
        kind: InstanceKind,
        game_version: &str,
    ) -> InstanceMetadata {
        instance::create(
            engine,
            kind,
            "Followed".to_string(),
            game_version.to_string(),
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

    /// The Minecraft versions `engine` knows, each as its ID, kind and release day.
    async fn known_versions(engine: &Desktop, versions: &[[&str; 3]]) {
        let versions: Vec<_> = versions
            .iter()
            .map(|[id, kind, released]| {
                let released = format!("{released}T00:00:00Z");
                serde_json::json!({
                    "id": id, "type": kind, "url": "http://127.0.0.1:1/",
                    "time": released, "releaseTime": released,
                    "sha1": "0".repeat(40), "complianceLevel": 1,
                })
            })
            .collect();
        let latest = &versions[0]["id"];
        let versions = serde_json::from_value(serde_json::json!({
            "latest": { "release": latest, "snapshot": latest },
            "versions": versions,
        }))
        .unwrap();
        engine::install::stub::minecraft_versions(engine, versions).await;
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
        let server = create_as(
            &engine,
            InstanceKind::Server(ServerConfig::new(25565)),
            "1.21.1",
        )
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

    /// What a launch makes of `file`, the `options.txt` of a `game_version` instance, when everyone's
    /// settings came from `shared`.
    async fn options_after_launch(
        shared: &str,
        game_version: &str,
        file: &str,
    ) -> String {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let synced = engine.synced_options();
        known_versions(
            &engine,
            &[
                ["26.5", "release", "2027-03-01"],
                ["26.4.1", "release", "2026-12-15"],
                ["1.21.11", "release", "2025-12-09"],
                ["1.20.1", "release", "2023-06-12"],
                ["1.13.2", "release", "2018-10-22"],
            ],
        )
        .await;
        for (version, data) in [("1.21.11", 4671), ("26.4.1", 5141)] {
            let folder = engine.directories.version_dir(version);
            std::fs::create_dir_all(&folder).unwrap();
            let jar = folder.join(format!("{version}.jar"));
            let mut jar =
                zip::ZipWriter::new(std::fs::File::create(jar).unwrap());
            jar.start_file(
                "version.json",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            let json = format!(r#"{{"world_version":{data}}}"#);
            std::io::Write::write_all(&mut jar, json.as_bytes()).unwrap();
            jar.finish().unwrap();
        }
        let add = async |game_version: &str, file: &str| {
            let kind = InstanceKind::Client(ClientConfig {});
            let id = create_as(&engine, kind, game_version).await.instance.id;
            crate::db::reconcile_instances(&engine).await.unwrap();
            let folder = instance::get_full_path(&engine, &id).await.unwrap();
            let path = folder.join("options.txt");
            std::fs::write(&path, file).unwrap();
            (id, path)
        };
        let (source, _) = add("1.13.2", shared).await;
        sync::set_global_synced_option(
            synced,
            InstanceSyncedOption::GameOptions,
            true,
            Some(&source),
        )
        .await
        .unwrap();

        let (id, path) = add(game_version, file).await;
        sync::sync_game_options_before_launch(synced, &id)
            .await
            .unwrap();
        let launched = std::fs::read_to_string(&path).unwrap();
        sync::sync_game_options_before_launch(synced, &id)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), launched);
        launched
    }

    const SHARED: &str = "version:1631\nkey_key.forward:key.keyboard.up\n";

    // 1.13.2 writes version 1631 and 1.12.2 writes 1343. Minecraft's own conversion of key numbers
    // fails on the names, and the player then starts with default settings.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_older_options_file_gets_shared_settings_with_its_new_version() {
        let file = "version:1343\nkey_key.forward:17\nkey_key.left:30\n\
            key_key.some_mod:33\n";
        assert_eq!(
            options_after_launch(SHARED, "1.13.2", file).await,
            "version:1631\nkey_key.forward:key.keyboard.up\n\
            key_key.left:key.keyboard.a\nkey_key.some_mod:key.keyboard.f\n"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_older_options_file_that_sync_leaves_alone_stays_for_minecraft()
    {
        let file = "version:1343\nkey_key.left:30\ninvertYMouse:true\n";
        let shared = "version:1631\ninvertYMouse:true\n";
        assert_eq!(options_after_launch(shared, "1.13.2", file).await, file);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_newer_options_file_keeps_its_version() {
        assert_eq!(
            options_after_launch(
                SHARED,
                "1.13.2",
                "version:3465\nkey_key.forward:key.keyboard.w\n"
            )
            .await,
            "version:3465\nkey_key.forward:key.keyboard.up\n"
        );
    }

    // Minecraft applies a preset at every start, over the player's own render distance.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_shared_graphics_mode_never_becomes_a_preset_in_an_options_file()
    {
        let shared = "version:1631\nfancyGraphics:true\n";
        for file in [
            "version:3465\ngraphicsMode:0\nrenderDistance:9\n",
            "version:4671\nrenderDistance:9\n",
        ] {
            let launched = options_after_launch(shared, "1.21.11", file).await;
            for line in [
                "version:4671",
                "renderDistance:9",
                "graphicsPreset:\"custom\"",
                "cutoutLeaves:true",
                "improvedTransparency:false",
            ] {
                assert!(launched.lines().any(|l| l == line), "{launched}");
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_options_file_of_a_hotfix_gets_what_its_release_does() {
        let file = "version:5023\nkey_key.forward:key.keyboard.w\n\
            key_key.socialInteractions:key.keyboard.o\n";
        let launched = options_after_launch(SHARED, "26.4.1", file).await;
        for line in [
            "version:5141",
            "key_key.forward:key.keyboard.up",
            "key_key.otherPlayers:key.keyboard.o",
        ] {
            assert!(launched.lines().any(|l| l == line), "{launched}");
        }
    }

    // We do not know 26.5's settings, and Minecraft converts a file that has key names already.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_options_file_of_an_unknown_minecraft_still_gets_the_keys_of_mods()
     {
        let shared = "version:1631\nkey_key.some_mod:key.keyboard.z\n";
        let file = "version:3465\n";
        assert_eq!(
            options_after_launch(shared, "26.5", file).await,
            "version:3465\nkey_key.some_mod:key.keyboard.z\n"
        );
        let old = "version:1343\nkey_key.forward:17\n";
        assert_eq!(options_after_launch(shared, "26.5", old).await, old);
    }

    // Nothing says which version 1.20.1 writes until Minecraft is downloaded.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_options_file_waits_while_its_new_version_is_unknown() {
        let file = "version:1343\nkey_key.forward:17\n";
        assert_eq!(options_after_launch(SHARED, "1.20.1", file).await, file);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_copied_server_list_adds_nothing_to_everyones() {
        let dir = tempfile::tempdir().unwrap();
        let engine = offline_engine(dir.path()).await;
        let synced = engine.synced_options();
        known_versions(
            &engine,
            &[
                ["1.21.1", "release", "2024-08-08"],
                ["b1.8", "old_beta", "2011-09-14"],
            ],
        )
        .await;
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
