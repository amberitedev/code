use crate::instances::Lookups;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{
    CreateInstance, Engine, InstanceInstallStage, InstanceKind, InstanceLink,
    InstanceMetadata, ModLoader,
};

use std::future::Future;

rsfx::import!({ IconConfig } from "@amberite/contracts/icons");

#[allow(clippy::too_many_arguments)]
pub fn create(
    state: &Engine,
    kind: InstanceKind,
    name: String,
    game_version: String,
    modloader: ModLoader,
    loader_version: Option<String>,
    icon_path: Option<String>,
    icon_config: Option<IconConfig>,
    link: InstanceLink,
    id: Option<String>,
    folder: Option<String>,
) -> impl Future<Output = crate::Result<InstanceMetadata>> + Send + '_ {
    Box::pin(create_in_stage(
        state,
        kind,
        name,
        game_version,
        modloader,
        loader_version,
        icon_path,
        icon_config,
        link,
        id,
        folder,
        InstanceInstallStage::NotInstalled,
    ))
}

#[tracing::instrument(skip(state))]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_in_stage(
    state: &Engine,
    kind: InstanceKind,
    name: String,
    game_version: String,
    modloader: ModLoader,
    loader_version: Option<String>,
    icon_path: Option<String>,
    icon_config: Option<IconConfig>,
    link: InstanceLink,
    id: Option<String>,
    folder: Option<String>,
    install_stage: InstanceInstallStage,
) -> crate::Result<InstanceMetadata> {
    let (side, version) = (kind.side(), game_version.clone());
    let lookups = async move {
        let loader_version = if modloader == ModLoader::Vanilla {
            None
        } else {
            state
                .games
                .loader(&version, modloader, loader_version.as_deref(), side)
                .await?
                .map(|version| version.id)
        };
        let icon_path =
            super::resolve_icon_path(icon_path.as_deref(), true, state).await?;
        Ok(Lookups {
            loader_version,
            icon_path,
        })
    };
    let input = CreateInstance {
        kind,
        id,
        name,
        path: folder,
        game_version,
        loader: modloader,
        icon_config,
        link,
        install_stage,
    };
    state.instances.create(input, lookups).await
}

/// Fails with [`LinkError::HasServers`](crate::instances::links::LinkError) while servers are linked to the instance.
#[tracing::instrument(skip(state))]
pub async fn remove(state: &Engine, instance_id: &str) -> crate::Result<()> {
    let instance =
        instance_rows::get_instance_display_info(instance_id, &state.pool)
            .await?;
    state.links.ensure_no_servers(instance_id).await?;
    state.workflows.cancel_for_instance(instance_id).await;
    let removed = async {
        if instance_rows::get_instance_by_id(instance_id, &state.pool)
            .await?
            .is_some()
        {
            state.instances.remove(instance_id).await?;
        }
        crate::api::pack::sandboxed_install::forget_server_pack(
            state,
            instance_id,
        )
        .await
    }
    .await;

    // Also when a file could not be deleted: the instance can be gone from the list by then.
    if let Some(instance) = instance {
        crate::changes::instance(&state.pool, &instance.id);
        crate::changes::content_groups(&state.pool, &instance.id);
    }

    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instances::InstanceError;
    use crate::instances::links::{self, LinkError};
    use crate::state::instances::adapters::sqlite::content_rows;
    use crate::state::tests::{add_instance, add_server, engine, write};
    use crate::state::{
        AccessState, AppliedContentSetPatch, AutoStart, ClientConfig,
        EditInstance, ServerConfig, ServerConfigPatch,
    };

    #[tokio::test]
    async fn an_instance_stays_while_it_has_servers_and_unlinking_keeps_theirs()
    {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_instance(&engine, "player", "Player").await;
        add_server(&engine, "server", "Server", 25565).await;
        add_server(&engine, "other", "Other", 25566).await;
        let instances = engine.directories.instances_dir();
        let world = instances.join("Player/saves/World/level.dat");
        let addon = instances.join("Server/mods/a.jar");
        write(&world);
        write(&addon);
        engine
            .content_files
            .sync_content_files("server")
            .await
            .unwrap();
        let addons = async || {
            content_rows::get_instance_files("server", &engine.pool)
                .await
                .unwrap()
                .len()
        };
        assert_eq!(addons().await, 1);

        engine.links.link("server", "player").await.unwrap();

        assert!(matches!(
            engine.links.link("other", "server").await,
            Err(LinkError::NotAClient)
        ));
        assert!(matches!(
            engine.links.link("player", "player").await,
            Err(LinkError::NotAServer)
        ));
        let refused = remove(&engine, "player").await.unwrap_err();
        assert!(matches!(
            refused.downcast_ref(),
            Some(LinkError::HasServers)
        ));
        for (child, parent) in [("other", "server"), ("player", "player")] {
            let linked =
                links::rows::set_parent(child, Some(parent), &engine.pool)
                    .await;
            assert!(linked.is_err(), "{child} was linked to {parent}");
        }
        // A removal that skips the check is stopped by the database, before any file goes.
        assert!(engine.instances.remove("player").await.is_err());
        assert!(world.exists());

        engine.links.unlink("server").await.unwrap();
        assert_eq!(addons().await, 1);
        assert!(addon.exists());
        remove(&engine, "player").await.unwrap();
        assert!(!world.exists());
        assert!(addon.exists());
    }

    /// A version change and a pack install both replace the server's `link`.
    #[tokio::test]
    async fn changing_what_a_linked_server_runs_keeps_its_parent() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_instance(&engine, "player", "Player").await;
        add_server(&engine, "server", "Server", 25565).await;
        engine.links.link("server", "player").await.unwrap();

        let pack = InstanceLink::ModrinthModpack {
            project_id: "project".into(),
            version_id: "version".into(),
        };
        for (link, version) in
            [(pack, "1.21.4"), (InstanceLink::Unmanaged, "1.21.8")]
        {
            let change = EditInstance {
                link: Some(link),
                content_set_patch: Some(AppliedContentSetPatch {
                    game_version: Some(version.into()),
                    ..Default::default()
                }),
                ..Default::default()
            };
            let server = engine.instances.edit("server", change).await.unwrap();
            assert_eq!(server.applied_content_set.game_version, version);
            assert_eq!(server.parent_id.as_deref(), Some("player"));
        }
    }

    #[tokio::test]
    async fn a_servers_settings_are_read_back_and_its_kind_never_changes() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        let config = ServerConfig {
            memory_mb: 6144,
            java_args: Some(vec!["-Xlog:gc".into(), "-Dname=a \"b\"".into()]),
            java_path: Some("/opt/java/bin/java".into()),
            auto_start: AutoStart::OnBoot,
            access_state: AccessState::Open,
            priority_order: 3,
            eula_accepted_at: chrono::DateTime::from_timestamp(
                1_800_000_000,
                0,
            ),
            ..ServerConfig::new(25570)
        };
        let made = async |kind: InstanceKind, id: &str| {
            create(
                &engine,
                kind,
                id.to_owned(),
                "1.21.1".to_owned(),
                ModLoader::Vanilla,
                None,
                None,
                None,
                InstanceLink::Unmanaged,
                Some(id.to_owned()),
                None,
            )
            .await
        };
        let kind = InstanceKind::Server(config.clone());
        let server = made(kind.clone(), "server").await.unwrap();
        assert_eq!(server.instance.kind, kind);
        let row = instance_rows::get_instance_by_id("server", &engine.pool)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.kind, kind);

        let change = ServerConfigPatch {
            memory_mb: Some(3072),
            java_args: Some(None),
            java_path: None,
        };
        let changed = EditInstance {
            server: Some(change),
            ..Default::default()
        };
        let server = engine
            .instances
            .edit("server", changed.clone())
            .await
            .unwrap();
        let expected = InstanceKind::Server(ServerConfig {
            memory_mb: 3072,
            java_args: None,
            ..config
        });
        assert_eq!(server.instance.kind, expected);

        // Two servers cannot listen on one port, and the one refused leaves nothing.
        let same_port = InstanceKind::Server(ServerConfig::new(25570));
        assert!(made(same_port, "second").await.is_err());
        assert!(!engine.directories.instances_dir().join("second").exists());

        let player = InstanceKind::Client(ClientConfig {});
        made(player, "player").await.unwrap();
        let refused = engine.instances.edit("player", changed).await;
        assert!(matches!(refused, Err(InstanceError::NotAServer)));
        for (id, kind) in [("server", "client"), ("player", "server")] {
            let changed =
                sqlx::query("UPDATE instances SET kind = ? WHERE id = ?")
                    .bind(kind)
                    .bind(id)
                    .execute(&engine.pool)
                    .await;
            assert!(changed.is_err(), "{id} became a {kind}");
        }
    }
}
