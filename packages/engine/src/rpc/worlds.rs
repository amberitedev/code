use copal_run::ping::{Ping, Status};
use futures::{Stream, StreamExt, TryStreamExt, stream};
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
    WatchInstanceWorlds, WatchInstanceWorldsError,
};
use super::shared::{cause, die, fail, problem};
use super::{EngineRpcs, Handlers, defect, streams, unary};
use crate::launcher::{
    get_loader_version_from_profile, read_protocol_version_from_jar,
    resolve_minecraft_manifest,
};
use crate::server_address::{parse_server_address, resolve_server_address};
use crate::server_list::{self, ServerListProblem};
use crate::state::{InstanceMetadata, ModLoader};

import!({
    DesyncServerMode, InstanceNotFound, InstanceNotSyncing, InstanceWorld, InvalidServerAddress,
    InvalidServerList, ProtocolVersion, ServerNotFound, ServerPlayer, ServerPlayers, ServerStatus,
    ServerUnreachable, ServerVersion, SingleplayerWorld, SyncedServerNotFound,
    VersionDataUnavailable,
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(builder, rpc, [watch_instance_worlds]);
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
    fn watch_instance_worlds(
        &self,
        WatchInstanceWorlds { instance_id }: WatchInstanceWorlds,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<Vec<InstanceWorld>, Failure<WatchInstanceWorldsError>>,
    > + Send
    + use<> {
        let rpc = self.clone();
        stream::once(async move {
            rpc.on_played_instance(&call, &instance_id, "WatchInstanceWorlds")
                .await?;
            let worlds = rpc.engine.worlds.watch(&instance_id);
            Ok::<_, Failure<WatchInstanceWorldsError>>(worlds.map(
                move |worlds| match worlds {
                    Ok(Some(worlds)) => Ok(worlds),
                    Ok(None) => Err(fail(InstanceNotFound {
                        instance_id: instance_id.clone(),
                    })),
                    Err(error) => Err(die(format!("{error:#}"))),
                },
            ))
        })
        .try_flatten()
    }

    async fn get_server_status(
        &self,
        GetServerStatus {
            address,
            protocol_version,
        }: GetServerStatus,
        call: RpcContext,
    ) -> Result<ServerStatus, Failure<GetServerStatusError>> {
        self.on_host(&call).await?;
        let Ok((host, port)) = parse_server_address(&address) else {
            return Err(fail(InvalidServerAddress { address }));
        };
        tracing::debug!(
            "Pinging {address} with protocol version {protocol_version:?}"
        );
        let status = async {
            let (resolved, resolved_port) =
                resolve_server_address(host, port).await?;
            let ping = Ping::new(resolved, resolved_port).called(host, port);
            let ping = match &protocol_version {
                Some(asks) if asks.legacy => {
                    ping.protocol_before_1_7(asks.version as u8)
                }
                Some(asks) => ping.protocol(asks.version),
                None => ping,
            };
            Ok(ping.send().await?)
        }
        .await;
        let status = status.map_err(|error: crate::Error| {
            fail(ServerUnreachable {
                cause: cause(&error),
                address: address.clone(),
            })
        })?;
        let legacy = protocol_version.is_some_and(|asks| asks.legacy);
        Ok(server_status(status, legacy))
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
        self.engine
            .worlds
            .set_display_status(
                &instance_id,
                &world_type,
                &world_id,
                &display_status,
            )
            .await
            .map_err(defect)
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
        let version = self
            .engine
            .worlds
            .protocol_version(&instance_id, |instance| {
                self.installed_protocol_version(instance)
            })
            .await?;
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
        self.engine.worlds.singleplayer(&instance_id, &world).await
    }

    async fn delete_world(
        &self,
        DeleteWorld { instance_id, world }: DeleteWorld,
        call: RpcContext,
    ) -> Result<(), Failure<DeleteWorldError>> {
        self.on_played_instance(&call, &instance_id, "DeleteWorld")
            .await?;
        self.engine.worlds.delete(&instance_id, &world).await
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
        self.engine.worlds.rename(&instance_id, &world, &name).await
    }

    async fn reset_world_icon(
        &self,
        ResetWorldIcon { instance_id, world }: ResetWorldIcon,
        call: RpcContext,
    ) -> Result<(), Failure<ResetWorldIconError>> {
        self.on_played_instance(&call, &instance_id, "ResetWorldIcon")
            .await?;
        self.engine.worlds.reset_icon(&instance_id, &world).await
    }

    async fn backup_world(
        &self,
        BackupWorld { instance_id, world }: BackupWorld,
        call: RpcContext,
    ) -> Result<BackupWorldSuccess, Failure<BackupWorldError>> {
        self.on_played_instance(&call, &instance_id, "BackupWorld")
            .await?;
        self.engine
            .worlds
            .backup(&instance_id, &world)
            .await
            .map(BackupWorldSuccess)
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
        let index = self
            .engine
            .worlds
            .add_server(
                &instance_id,
                name,
                address,
                pack_status,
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
        self.engine
            .worlds
            .ensure_managed_server(&instance_id, name, address)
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
            .worlds
            .lists()
            .desync_server(&instance_id, &server_id, mode)
            .await
            .map_err(|error| match problem(&error) {
                Some(ServerListProblem::NotSyncing) => {
                    fail(InstanceNotSyncing { instance_id })
                }
                Some(ServerListProblem::NoSyncedServer) => {
                    fail(SyncedServerNotFound { server_id })
                }
                _ => defect(error),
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
        self.engine
            .worlds
            .edit_server(
                &instance_id,
                index as usize,
                name,
                address,
                pack_status,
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
        self.engine
            .worlds
            .remove_server(&instance_id, index as usize)
            .await
            .map_err(|error| match problem(&error) {
                Some(ServerListProblem::NoServerThere) => {
                    fail(ServerNotFound { index })
                }
                _ => list_failure(error),
            })
    }

    /// Reads the version from the game in Minecraft's files, as the instance runs it.
    async fn installed_protocol_version(
        &self,
        instance: InstanceMetadata,
    ) -> Result<Option<u32>, Failure<GetInstanceProtocolVersionError>> {
        let content = instance.applied_content_set;
        let (minecraft, index) =
            resolve_minecraft_manifest(&content.game_version, &self.engine)
                .await
                .map_err(|error| {
                    fail(VersionDataUnavailable {
                        cause: cause(&error),
                    })
                })?;
        let loader = get_loader_version_from_profile(
            &self.engine,
            &content.game_version,
            content.loader,
            content.loader_version.as_deref(),
            instance.instance.kind.side(),
        )
        .await
        .map_err(|error| {
            fail(VersionDataUnavailable {
                cause: cause(&error),
            })
        })?;
        if content.loader != ModLoader::Vanilla && loader.is_none() {
            return Ok(None);
        }

        let mut version = minecraft.versions[index].id.to_string();
        if let Some(loader) = loader {
            version = format!("{version}-{}", loader.id);
        }
        let jar = self
            .engine
            .directories
            .version_dir(&version)
            .join(format!("{version}.jar"));
        if !jar.exists() {
            return Ok(None);
        }
        read_protocol_version_from_jar(jar).await.map_err(defect)
    }
}

/// A failure of a call on the instance's server list: its `servers.dat` is damaged, or the call
/// has no typed error for it.
fn list_failure<E: From<InvalidServerList>>(error: crate::Error) -> Failure<E> {
    match problem(&error) {
        Some(ServerListProblem::Damaged) => fail(InvalidServerList {
            cause: cause(&error),
        }),
        _ => defect(error),
    }
}

fn server_status(status: Status, legacy: bool) -> ServerStatus {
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
            legacy,
        }),
        favicon: status.favicon,
        enforces_secure_chat: status.enforces_secure_chat,
        ping: status
            .ping
            .and_then(|ping| i64::try_from(ping.as_millis()).ok()),
    }
}
