use std::path::{Component, Path};

use either::Either;
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    AddInstanceServer, AddInstanceServerError, AddInstanceServerSuccess,
    BackupWorld, BackupWorldError, BackupWorldSuccess, DeleteWorld,
    DeleteWorldError, DesyncInstanceServer, DesyncInstanceServerError,
    EditInstanceServer, EditInstanceServerError, EnsureManagedInstanceServer,
    EnsureManagedInstanceServerError, GetInstanceProtocolVersion,
    GetInstanceProtocolVersionError, GetServerStatus, GetServerStatusError,
    GetSingleplayerWorld, GetSingleplayerWorldError, RemoveInstanceServer,
    RemoveInstanceServerError, RenameWorld, RenameWorldError, ResetWorldIcon,
    ResetWorldIconError, SetWorldDisplayStatus, SetWorldDisplayStatusError,
};
use super::shared::{cause, die, fail, problem};
use super::{EngineRpcs, Handlers, unary};
use crate::server_address::parse_server_address;
use crate::server_list::ServerListProblem;
use crate::worlds::WorldProblem;
use crate::{instance::get_full_path, server_list, worlds};

import!({
    DesyncServerMode, DisplayStatus, GameMode, InstanceNotSyncing, InvalidServerAddress,
    InvalidServerList, InvalidWorld, InvalidWorldName, ProtocolVersion, ServerNotFound,
    ServerPackStatus, ServerPlayer, ServerPlayers, ServerStatus, ServerUnreachable, ServerVersion,
    SingleplayerWorld, SyncedServerNotFound, VersionDataUnavailable, WorldInUse, WorldNotFound,
    WorldType,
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
    ) -> Result<ServerStatus, Failure<GetServerStatusError>> {
        self.on_host(&call).await?;
        if parse_server_address(&address).is_err() {
            return Err(fail(InvalidServerAddress { address }));
        }
        let protocol_version =
            protocol_version.map(|version| worlds::ProtocolVersion {
                version: version.version,
                legacy: version.legacy,
            });
        let status = worlds::get_server_status(&address, protocol_version)
            .await
            .map_err(|error| {
                fail(ServerUnreachable {
                    cause: cause(&error),
                    address,
                })
            })?;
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
    ) -> Result<(), Failure<SetWorldDisplayStatusError>> {
        self.on_played_instance(&call, &instance_id, "SetWorldDisplayStatus")
            .await?;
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
        .map_err(|error| die(format!("{error:#}")))
    }

    async fn get_instance_protocol_version(
        &self,
        GetInstanceProtocolVersion { instance_id }: GetInstanceProtocolVersion,
        call: RpcContext,
    ) -> Result<Option<ProtocolVersion>, Failure<GetInstanceProtocolVersionError>>
    {
        self.on_played_instance(
            &call,
            &instance_id,
            "GetInstanceProtocolVersion",
        )
        .await?;
        let version =
            worlds::get_instance_protocol_version(&self.engine, &instance_id)
                .await
                .map_err(|error| match problem(&error) {
                    Some(WorldProblem::VersionData) => {
                        fail(VersionDataUnavailable {
                            cause: cause(&error),
                        })
                    }
                    _ => die(format!("{error:#}")),
                })?;
        Ok(version.map(|version| ProtocolVersion {
            version: version.version,
            legacy: version.legacy,
        }))
    }

    async fn get_singleplayer_world(
        &self,
        GetSingleplayerWorld { instance_id, world }: GetSingleplayerWorld,
        call: RpcContext,
    ) -> Result<SingleplayerWorld, Failure<GetSingleplayerWorldError>> {
        self.on_played_instance(&call, &instance_id, "GetSingleplayerWorld")
            .await?;
        let named = OfWorld(&world);
        let found = worlds::get_singleplayer_world(
            &self.engine,
            &instance_id,
            named.folder()?,
        )
        .await
        .map_err(|error| match problem(&error) {
            Some(WorldProblem::Missing) => named.missing(),
            Some(WorldProblem::Damaged) => named.damaged(&error),
            _ => die(format!("{error:#}")),
        })?;
        let worlds::WorldDetails::Singleplayer {
            path,
            game_mode,
            hardcore,
            locked,
        } = found.details
        else {
            return Err(die("a singleplayer world read as a server"));
        };
        Ok(SingleplayerWorld {
            name: found.name,
            path,
            last_played: found.last_played.map(Into::into),
            icon: found.icon.map(|icon| match icon {
                Either::Left(path) => path.to_string_lossy().into_owned(),
                Either::Right(url) => url.to_string(),
            }),
            display_status: match found.display_status {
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
    ) -> Result<(), Failure<DeleteWorldError>> {
        self.on_played_instance(&call, &instance_id, "DeleteWorld")
            .await?;
        let named = OfWorld(&world);
        let folder = named.folder()?;
        let path = self.instance_folder(&instance_id).await?;
        worlds::delete_world(&path, folder).await.map_err(
            |error| match problem(&error) {
                Some(WorldProblem::Missing) => named.missing(),
                Some(WorldProblem::InUse) => named.in_use(),
                _ => die(format!("{error:#}")),
            },
        )
    }

    async fn rename_world(
        &self,
        RenameWorld {
            instance_id,
            world,
            name,
        }: RenameWorld,
        call: RpcContext,
    ) -> Result<(), Failure<RenameWorldError>> {
        self.on_played_instance(&call, &instance_id, "RenameWorld")
            .await?;
        let named = OfWorld(&world);
        let folder = named.folder()?;
        let path = self.instance_folder(&instance_id).await?;
        worlds::rename_world(&path, folder, &name)
            .await
            .map_err(|error| match problem(&error) {
                Some(WorldProblem::Missing) => named.missing(),
                Some(WorldProblem::InUse) => named.in_use(),
                Some(WorldProblem::Damaged) => named.damaged(&error),
                _ => die(format!("{error:#}")),
            })
    }

    async fn reset_world_icon(
        &self,
        ResetWorldIcon { instance_id, world }: ResetWorldIcon,
        call: RpcContext,
    ) -> Result<(), Failure<ResetWorldIconError>> {
        self.on_played_instance(&call, &instance_id, "ResetWorldIcon")
            .await?;
        let named = OfWorld(&world);
        let folder = named.folder()?;
        let path = self.instance_folder(&instance_id).await?;
        worlds::reset_world_icon(&path, folder)
            .await
            .map_err(|error| match problem(&error) {
                Some(WorldProblem::Missing) => named.missing(),
                _ => die(format!("{error:#}")),
            })
    }

    async fn backup_world(
        &self,
        BackupWorld { instance_id, world }: BackupWorld,
        call: RpcContext,
    ) -> Result<BackupWorldSuccess, Failure<BackupWorldError>> {
        self.on_played_instance(&call, &instance_id, "BackupWorld")
            .await?;
        let named = OfWorld(&world);
        let folder = named.folder()?;
        let path = self.instance_folder(&instance_id).await?;
        worlds::backup_world(&path, folder)
            .await
            .map(BackupWorldSuccess)
            .map_err(|error| match problem(&error) {
                Some(WorldProblem::Missing) => named.missing(),
                Some(WorldProblem::InUse) => named.in_use(),
                _ => die(format!("{error:#}")),
            })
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
    ) -> Result<AddInstanceServerSuccess, Failure<AddInstanceServerError>> {
        self.on_played_instance(&call, &instance_id, "AddInstanceServer")
            .await?;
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
        .map_err(list_failure)?;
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
    ) -> Result<(), Failure<EnsureManagedInstanceServerError>> {
        self.on_played_instance(
            &call,
            &instance_id,
            "EnsureManagedInstanceServer",
        )
        .await?;
        worlds::ensure_managed_server_in_instance(
            &self.engine,
            &instance_id,
            name,
            address,
        )
        .await
        .map_err(list_failure)
    }

    async fn desync_instance_server(
        &self,
        DesyncInstanceServer {
            instance_id,
            server_id,
            mode,
        }: DesyncInstanceServer,
        call: RpcContext,
    ) -> Result<(), Failure<DesyncInstanceServerError>> {
        self.on_host(&call).await?;
        self.on_played_instance(&call, &instance_id, "DesyncInstanceServer")
            .await?;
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
            .map_err(|error| match problem(&error) {
                Some(ServerListProblem::NotSyncing) => {
                    fail(InstanceNotSyncing { instance_id })
                }
                Some(ServerListProblem::NoSyncedServer) => {
                    fail(SyncedServerNotFound { server_id })
                }
                _ => die(format!("{error:#}")),
            })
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
    ) -> Result<(), Failure<EditInstanceServerError>> {
        self.on_played_instance(&call, &instance_id, "EditInstanceServer")
            .await?;
        worlds::edit_server_in_instance(
            &self.engine,
            &instance_id,
            index as usize,
            name,
            address,
            to_engine_pack_status(pack_status),
        )
        .await
        .map_err(|error| match problem(&error) {
            Some(ServerListProblem::NoServerThere) => {
                fail(ServerNotFound { index })
            }
            _ => list_failure(error),
        })
    }

    async fn remove_instance_server(
        &self,
        RemoveInstanceServer { instance_id, index }: RemoveInstanceServer,
        call: RpcContext,
    ) -> Result<(), Failure<RemoveInstanceServerError>> {
        self.on_played_instance(&call, &instance_id, "RemoveInstanceServer")
            .await?;
        worlds::remove_server_from_instance(
            &self.engine,
            &instance_id,
            index as usize,
        )
        .await
        .map_err(|error| match problem(&error) {
            Some(ServerListProblem::NoServerThere) => {
                fail(ServerNotFound { index })
            }
            _ => list_failure(error),
        })
    }

    /// The instance's folder.
    async fn instance_folder<E>(
        &self,
        instance_id: &str,
    ) -> Result<std::path::PathBuf, Failure<E>> {
        get_full_path(&self.engine, instance_id)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }
}

/// A failure of a call on the instance's server list: its `servers.dat` is damaged, or the call
/// has no typed error for it.
fn list_failure<E: From<InvalidServerList>>(error: crate::Error) -> Failure<E> {
    match problem(&error) {
        Some(ServerListProblem::Damaged) => fail(InvalidServerList {
            cause: cause(&error),
        }),
        _ => die(format!("{error:#}")),
    }
}

/// A world the caller named, for the errors that are about it.
struct OfWorld<'a>(&'a str);

impl OfWorld<'_> {
    /// The world's folder in `saves`, refused when the name is any other path.
    fn folder<E: From<InvalidWorldName>>(&self) -> Result<&str, Failure<E>> {
        let mut components = Path::new(self.0).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(_)), None) => Ok(self.0),
            _ => Err(fail(InvalidWorldName {
                world: self.0.to_owned(),
            })),
        }
    }

    fn missing<E: From<WorldNotFound>>(&self) -> Failure<E> {
        fail(WorldNotFound {
            world: self.0.to_owned(),
        })
    }

    fn in_use<E: From<WorldInUse>>(&self) -> Failure<E> {
        fail(WorldInUse {
            world: self.0.to_owned(),
        })
    }

    fn damaged<E: From<InvalidWorld>>(
        &self,
        error: &crate::Error,
    ) -> Failure<E> {
        fail(InvalidWorld {
            world: self.0.to_owned(),
            cause: cause(error),
        })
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
