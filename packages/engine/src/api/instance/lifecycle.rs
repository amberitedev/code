use crate::ErrorKind;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{
    CreateInstance, EditInstance, Engine, InstanceKind, InstanceLink,
    InstanceMetadata, ModLoader, ServerLinkError,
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
    Box::pin(create_inner(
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
    ))
}

#[tracing::instrument(skip(state))]
#[allow(clippy::too_many_arguments)]
async fn create_inner(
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
) -> crate::Result<InstanceMetadata> {
    let instance = crate::state::create_instance(
        CreateInstance {
            kind,
            id,
            name,
            path: folder,
            game_version,
            loader: modloader,
            loader_version,
            icon_path,
            icon_config,
            link,
        },
        state,
    )
    .await?;

    let result = async {
        crate::changes::instance(state, &instance.id);

        crate::state::get_instance(&instance.id, &state.pool)
            .await?
            .ok_or(
                ErrorKind::InputError(
                    "created instance could not be loaded".to_string(),
                )
                .into(),
            )
    }
    .await;

    if result.is_err() {
        let _ = crate::state::remove_instance(&instance.id, state).await;
    }

    result
}

pub async fn edit(
    state: &Engine,
    instance_id: &str,
    patch: EditInstance,
) -> crate::Result<InstanceMetadata> {
    if patch.content_set_patch.is_some()
        || patch.link.is_some()
        || patch.update_channel.is_some()
        || patch.install_stage.is_some()
    {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &state.pool)
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        super::projects::ensure_installation_content_unlocked(
            instance.install_stage,
        )?;
    }
    crate::state::edit_instance(instance_id, patch, state).await?;

    let instance = crate::state::get_instance(instance_id, &state.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;

    crate::changes::instance(state, &instance.instance.id);

    Ok(instance)
}

/// Links the server to a player's instance, which cannot be deleted while it has servers. Fails
/// with [`ServerLinkError`] when either is not what the link takes.
pub async fn link_server(
    state: &Engine,
    server_id: &str,
    instance_id: &str,
) -> crate::Result<()> {
    set_server_parent(state, server_id, Some(instance_id)).await
}

/// Lets the server stand alone, with everything in it as it is.
pub async fn unlink_server(
    state: &Engine,
    server_id: &str,
) -> crate::Result<()> {
    set_server_parent(state, server_id, None).await
}

async fn set_server_parent(
    state: &Engine,
    server_id: &str,
    parent_id: Option<&str>,
) -> crate::Result<()> {
    let server = crate::state::get_instance(server_id, &state.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    if server.instance.kind.is_client() {
        return Err(ServerLinkError::NotAServer.into());
    }
    if let Some(id) = parent_id {
        let parent = instance_rows::get_instance_by_id(id, &state.pool)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        if parent.kind.is_server() {
            return Err(ServerLinkError::NotAClient.into());
        }
    }
    instance_rows::set_server_parent(server_id, parent_id, &state.pool).await?;
    for id in [Some(server_id), server.parent_id.as_deref(), parent_id]
        .into_iter()
        .flatten()
    {
        crate::changes::instance(state, id);
    }
    Ok(())
}

/// Fails with [`ServerLinkError::HasServers`] while servers are linked to the instance.
#[tracing::instrument(skip(state))]
pub async fn remove(state: &Engine, instance_id: &str) -> crate::Result<()> {
    let instance =
        instance_rows::get_instance_display_info(instance_id, &state.pool)
            .await?;
    if instance_rows::has_servers(instance_id, &state.pool).await? {
        return Err(ServerLinkError::HasServers.into());
    }
    state.workflows.cancel_for_instance(instance_id).await;
    if instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .is_some()
    {
        crate::state::remove_instance(instance_id, state).await?;
    }
    crate::api::pack::sandboxed_install::forget_server_pack(state, instance_id)
        .await?;

    if let Some(instance) = instance {
        crate::changes::instance(state, &instance.id);
        crate::changes::content_groups(state, &instance.id);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::instances::adapters::sqlite::content_rows;
    use crate::state::tests::{add_instance, add_server, engine, write};
    use crate::state::{
        AccessState, AppliedContentSetPatch, AutoStart, ClientConfig,
        ServerConfig,
    };

    fn refusal(result: crate::Result<()>) -> Option<ServerLinkError> {
        result.unwrap_err().downcast_ref().copied()
    }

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
        crate::state::sync_content_files("server", &engine)
            .await
            .unwrap();
        let addons = async || {
            content_rows::get_instance_files("server", &engine.pool)
                .await
                .unwrap()
                .len()
        };
        assert_eq!(addons().await, 1);

        link_server(&engine, "server", "player").await.unwrap();

        assert_eq!(
            refusal(link_server(&engine, "other", "server").await),
            Some(ServerLinkError::NotAClient)
        );
        assert_eq!(
            refusal(link_server(&engine, "player", "player").await),
            Some(ServerLinkError::NotAServer)
        );
        assert_eq!(
            refusal(remove(&engine, "player").await),
            Some(ServerLinkError::HasServers)
        );
        for (child, parent) in [("other", "server"), ("player", "player")] {
            let linked = instance_rows::set_server_parent(
                child,
                Some(parent),
                &engine.pool,
            )
            .await;
            assert!(linked.is_err(), "{child} was linked to {parent}");
        }
        // A removal that skips the check is stopped by the database, before any file goes.
        assert!(
            crate::state::remove_instance("player", &engine)
                .await
                .is_err()
        );
        assert!(world.exists());

        unlink_server(&engine, "server").await.unwrap();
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
        link_server(&engine, "server", "player").await.unwrap();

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
            let server = edit(&engine, "server", change).await.unwrap();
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

        // Two servers cannot listen on one port, and the one refused leaves nothing.
        let same_port = InstanceKind::Server(ServerConfig::new(25570));
        assert!(made(same_port, "second").await.is_err());
        assert!(!engine.directories.instances_dir().join("second").exists());

        let player = InstanceKind::Client(ClientConfig {});
        made(player, "player").await.unwrap();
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
