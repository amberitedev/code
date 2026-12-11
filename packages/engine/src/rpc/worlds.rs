use std::path::{Component, Path};

use either::Either;
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    AddInstanceServer, AddInstanceServerSuccess, BackupWorld,
    BackupWorldSuccess, DeleteWorld, DesyncInstanceServer, EditInstanceServer,
    EnsureManagedInstanceServer, GetInstanceProtocolVersion,
    GetInstanceProtocolVersionSuccess, GetServerStatus, GetSingleplayerWorld,
    RemoveInstanceServer, RenameWorld, ResetWorldIcon, SetWorldDisplayStatus,
};
use super::shared::maybe_date_time;
use super::{
    EngineError, EngineRpcs, Handlers, failed, invalid, invalid_input, unary,
};
use crate::{instance::get_full_path, server_list, worlds};

import!({
    DesyncServerMode, DisplayStatus, GameMode, ProtocolVersion, ServerPackStatus, ServerPlayer,
    ServerPlayers, ServerStatus, ServerVersion,
    SingleplayerWorld, WorldType,
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            get_server_status,
            set_world_display_status,
            get_instance_protocol_version,
            get_singleplayer_world,
            delete_world,
            rename_world,
            reset_world_icon,
            backup_world,
            add_instance_server,
            ensure_managed_instance_server,
            desync_instance_server,
            edit_instance_server,
            remove_instance_server,
        ]
    )
}

impl Handlers {
    async fn get_server_status(
        &self,
        GetServerStatus {
            address,
            protocol_version,
        }: GetServerStatus,
        call: RpcContext,
    ) -> Result<ServerStatus, EngineError> {
        self.host(&call).await?;
        let protocol_version =
            protocol_version.map(|version| worlds::ProtocolVersion {
                version: version.version,
                legacy: version.legacy,
            });
        let status = worlds::get_server_status(&address, protocol_version)
            .await
            .map_err(invalid)?;
        Ok(server_status(status))
    }

    async fn set_world_display_status(
        &self,
        SetWorldDisplayStatus {
            instance_id,
            world_type,
            world_id,
            display_status,
        }: SetWorldDisplayStatus,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        let world_type = match world_type {
            WorldType::Singleplayer => worlds::WorldType::Singleplayer,
            WorldType::Server => worlds::WorldType::Server,
        };
        let display_status = match display_status {
            DisplayStatus::Normal => worlds::DisplayStatus::Normal,
            DisplayStatus::Hidden => worlds::DisplayStatus::Hidden,
            DisplayStatus::Favorite => worlds::DisplayStatus::Favorite,
        };
        worlds::set_world_display_status(
            &self.engine,
            &instance_id,
            world_type,
            &world_id,
            display_status,
        )
        .await
        .map_err(failed)
    }

    async fn get_instance_protocol_version(
        &self,
        GetInstanceProtocolVersion { instance_id }: GetInstanceProtocolVersion,
        call: RpcContext,
    ) -> Result<GetInstanceProtocolVersionSuccess, EngineError> {
        self.instance(&call, &instance_id).await?;
        let version =
            worlds::get_instance_protocol_version(&self.engine, &instance_id)
                .await
                .map_err(failed)?;
        Ok(match version {
            Some(version) => {
                GetInstanceProtocolVersionSuccess::ProtocolVersion(
                    ProtocolVersion {
                        version: version.version,
                        legacy: version.legacy,
                    },
                )
            }
            None => GetInstanceProtocolVersionSuccess::Null(rsfx::schema::Null),
        })
    }

    async fn get_singleplayer_world(
        &self,
        GetSingleplayerWorld { instance_id, world }: GetSingleplayerWorld,
        call: RpcContext,
    ) -> Result<SingleplayerWorld, EngineError> {
        self.instance(&call, &instance_id).await?;
        let world = worlds::get_singleplayer_world(
            &self.engine,
            &instance_id,
            world_folder(&world)?,
        )
        .await
        .map_err(failed)?;
        let worlds::WorldDetails::Singleplayer {
            path,
            game_mode,
            hardcore,
            locked,
        } = world.details
        else {
            return Err(failed(anyhow::anyhow!(
                "a singleplayer world read as a server"
            )));
        };
        Ok(SingleplayerWorld {
            name: world.name,
            path,
            last_played: maybe_date_time(world.last_played),
            icon: world.icon.map(|icon| match icon {
                Either::Left(path) => path.to_string_lossy().into_owned(),
                Either::Right(url) => url.to_string(),
            }),
            display_status: match world.display_status {
                worlds::DisplayStatus::Normal => DisplayStatus::Normal,
                worlds::DisplayStatus::Hidden => DisplayStatus::Hidden,
                worlds::DisplayStatus::Favorite => DisplayStatus::Favorite,
            },
            game_mode: match game_mode {
                worlds::SingleplayerGameMode::Survival => GameMode::Survival,
                worlds::SingleplayerGameMode::Creative => GameMode::Creative,
                worlds::SingleplayerGameMode::Adventure => GameMode::Adventure,
                worlds::SingleplayerGameMode::Spectator => GameMode::Spectator,
            },
            hardcore,
            locked,
        })
    }

    async fn delete_world(
        &self,
        DeleteWorld { instance_id, world }: DeleteWorld,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let path = self.instance_folder(&call, &instance_id).await?;
        worlds::delete_world(&path, world_folder(&world)?)
            .await
            .map_err(failed)
    }

    async fn rename_world(
        &self,
        RenameWorld {
            instance_id,
            world,
            name,
        }: RenameWorld,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let path = self.instance_folder(&call, &instance_id).await?;
        worlds::rename_world(&path, world_folder(&world)?, &name)
            .await
            .map_err(failed)
    }

    async fn reset_world_icon(
        &self,
        ResetWorldIcon { instance_id, world }: ResetWorldIcon,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let path = self.instance_folder(&call, &instance_id).await?;
        worlds::reset_world_icon(&path, world_folder(&world)?)
            .await
            .map_err(failed)
    }

    async fn backup_world(
        &self,
        BackupWorld { instance_id, world }: BackupWorld,
        call: RpcContext,
    ) -> Result<BackupWorldSuccess, EngineError> {
        let path = self.instance_folder(&call, &instance_id).await?;
        worlds::backup_world(&path, world_folder(&world)?)
            .await
            .map(BackupWorldSuccess)
            .map_err(failed)
    }

    async fn add_instance_server(
        &self,
        AddInstanceServer {
            instance_id,
            name,
            address,
            pack_status,
            project_id,
            content_kind,
        }: AddInstanceServer,
        call: RpcContext,
    ) -> Result<AddInstanceServerSuccess, EngineError> {
        self.instance(&call, &instance_id).await?;
        let index = worlds::add_server_to_instance(
            &self.engine,
            &instance_id,
            name,
            address,
            to_engine_pack_status(pack_status),
            project_id,
            content_kind,
        )
        .await
        .map_err(failed)?;
        Ok(AddInstanceServerSuccess(index as u32))
    }

    async fn ensure_managed_instance_server(
        &self,
        EnsureManagedInstanceServer {
            instance_id,
            name,
            address,
        }: EnsureManagedInstanceServer,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        worlds::ensure_managed_server_in_instance(
            &self.engine,
            &instance_id,
            name,
            address,
        )
        .await
        .map_err(failed)
    }

    async fn desync_instance_server(
        &self,
        DesyncInstanceServer {
            instance_id,
            server_id,
            mode,
        }: DesyncInstanceServer,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        self.instance(&call, &instance_id).await?;
        let mode = match mode {
            DesyncServerMode::KeepInOtherInstances => {
                server_list::DesyncServerMode::KeepInOtherInstances
            }
            DesyncServerMode::RemoveFromOtherInstances => {
                server_list::DesyncServerMode::RemoveFromOtherInstances
            }
        };
        self.engine
            .hooks()
            .desync_server(&self.engine, &instance_id, &server_id, mode)
            .await
            .map_err(failed)
    }

    async fn edit_instance_server(
        &self,
        EditInstanceServer {
            instance_id,
            index,
            name,
            address,
            pack_status,
        }: EditInstanceServer,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        worlds::edit_server_in_instance(
            &self.engine,
            &instance_id,
            index as usize,
            name,
            address,
            to_engine_pack_status(pack_status),
        )
        .await
        .map_err(failed)
    }

    async fn remove_instance_server(
        &self,
        RemoveInstanceServer { instance_id, index }: RemoveInstanceServer,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        worlds::remove_server_from_instance(
            &self.engine,
            &instance_id,
            index as usize,
        )
        .await
        .map_err(failed)
    }

    /// The instance's folder, once the caller may change the instance.
    async fn instance_folder(
        &self,
        call: &RpcContext,
        instance_id: &str,
    ) -> Result<std::path::PathBuf, EngineError> {
        self.instance(call, instance_id).await?;
        get_full_path(&self.engine, instance_id)
            .await
            .map_err(failed)
    }
}

fn to_engine_pack_status(status: ServerPackStatus) -> worlds::ServerPackStatus {
    match status {
        ServerPackStatus::Enabled => worlds::ServerPackStatus::Enabled,
        ServerPackStatus::Disabled => worlds::ServerPackStatus::Disabled,
        ServerPackStatus::Prompt => worlds::ServerPackStatus::Prompt,
    }
}

fn server_status(status: worlds::ServerStatus) -> ServerStatus {
    ServerStatus {
        description: status
            .description
            .and_then(|raw| serde_json::from_str(raw.get()).ok()),
        players: status.players.map(|players| ServerPlayers {
            max: players.max,
            online: players.online,
            sample: players
                .sample
                .into_iter()
                .map(|player| ServerPlayer {
                    id: player.id,
                    name: player.name,
                })
                .collect(),
        }),
        version: status.version.map(|version| ServerVersion {
            name: version.name,
            protocol: version.protocol,
            legacy: version.legacy,
        }),
        favicon: status.favicon.map(|url| url.to_string()),
        enforces_secure_chat: status.enforces_secure_chat,
        ping: status.ping,
    }
}

/// The world's folder in `saves`, refused when it names any other path.
fn world_folder(world: &str) -> Result<&str, EngineError> {
    let mut components = Path::new(world).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(world),
        _ => Err(invalid_input("A world is one folder in saves")),
    }
}
