//! Servers: watching the list, creating and deleting them, power, a loader install, sharing and
//! the update channel.

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use engine::state::{InstanceLink, SharedInstanceRole};
use futures::{Stream, StreamExt, future};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use shared::ApiError;

use super::{
    Core, CoreState, api_error, busy, checked, die, died, fail, internal,
    not_found, not_started, streams, unary,
};
use crate::{
    CoreRpcs,
    access::{Caller, Peer, activity, local::Local},
    core_rpcs::{
        CreateServer, CreateServerError, CreateServerSuccess, DeleteServer,
        DeleteServerError, EditServer, EditServerError, InstallLoader,
        InstallLoaderError, SetPower, SetPowerError, ShareServer,
        ShareServerError, WatchServers, WatchServersError,
    },
    servers::{
        self, Phase, ServerError,
        platform::{self, Platform},
        restarts::run_started_at,
        server_rows,
    },
};

rsfx::import!({
    Action, InvalidName, JoinAddress, Net, NothingInstalled, PowerAction, Server, ServerIcon,
    ServerPower, SharedServer, UploadedModpack, Upstream
} from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    let builder = unary!(
        builder,
        core,
        [
            create_server,
            edit_server,
            delete_server,
            set_power,
            install_loader,
            share_server
        ]
    );
    streams!(builder, core, [watch_servers])
}

impl Core {
    /// Every server now, then again whenever anything it shows changes: its phase, players and
    /// use, its install, reachability and the instance it follows, and its name.
    fn watch_servers(
        &self,
        _: WatchServers,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<Server>, Failure<WatchServersError>>>
    + Send
    + use<> {
        let core = self.clone();
        let local = call.client().get::<Local>().is_some();
        let peer = call.client().get::<Peer>().copied();
        let caller = {
            let core = self.clone();
            async move { core.owner(&call).await }
        };
        checked(
            async move {
                caller.await?;
                Ok(local || on_this_computer(peer).await)
            },
            move |here| {
                let sql = core.engine.pool().clone();
                sql.reactive(
                    [servers::LIST, engine::changes::keys::INSTANCES],
                    move || {
                        let core = core.clone();
                        async move { core.server_list(here).await }
                    },
                )
                .scan(None, |last: &mut Option<Vec<Server>>, read| {
                    let item = match read {
                        Ok(list) if last.as_ref() == Some(&list) => None,
                        Ok(list) => {
                            *last = Some(list.clone());
                            Some(Ok(list))
                        }
                        Err(error) => Some(Err(died(error))),
                    };
                    future::ready(Some(item))
                })
                .filter_map(future::ready)
            },
        )
    }

    /// `here`: whoever asks is on this computer.
    async fn server_list(&self, here: bool) -> Result<Vec<Server>, ApiError> {
        let mut servers = Vec::new();
        for row in server_rows::list(&self.db, &self.engine)
            .await
            .map_err(internal)?
        {
            // A server deleted while the list was read is left out.
            match server(self, row, here).await {
                Ok(server) => servers.push(server),
                Err(ServerRead::Gone) => {}
                Err(ServerRead::Failed(error)) => return Err(error),
            }
        }
        Ok(servers)
    }

    async fn create_server(
        &self,
        CreateServer { name }: CreateServer,
        call: RpcContext,
    ) -> Result<CreateServerSuccess, Failure<CreateServerError>> {
        let caller = self.owner(&call).await?;
        if super::eula::accepted_at(&self.db)
            .await
            .map_err(die)?
            .is_none()
        {
            return Err(fail(super::EulaNotAccepted {}));
        }
        let row = self
            .servers
            .create(server_name(&name)?)
            .await
            .map_err(die)?;
        activity::log(
            &self.db,
            &caller,
            Some(&row.id),
            Action::ServerCreated {},
        )
        .await;
        self.servers.list_changed();
        self.access.players.notify_one();
        Ok(CreateServerSuccess { server_id: row.id })
    }

    /// Renames the server or changes the channel its content updates from.
    async fn edit_server(
        &self,
        EditServer {
            server_id: id,
            name,
            update_channel,
        }: EditServer,
        call: RpcContext,
    ) -> Result<(), Failure<EditServerError>> {
        let caller = self.on_server(&call, &id).await?;
        let edit = engine::state::EditInstance {
            name: name
                .as_deref()
                .map(server_name)
                .transpose()?
                .map(str::to_owned),
            update_channel: update_channel
                .map(engine::rpc::to_engine_release_channel),
            ..Default::default()
        };
        self.engine.instances.edit(&id, edit).await.map_err(die)?;
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        Ok(())
    }

    async fn delete_server(
        &self,
        DeleteServer { server_id: id }: DeleteServer,
        call: RpcContext,
    ) -> Result<(), Failure<DeleteServerError>> {
        let caller = self.dangerous_on_server(&call, &id).await?;
        if self.servers.hold_for_deletion(&id).is_err() {
            return Err(busy(&id, ServerError::AlreadyRunning));
        }
        if let Err(error) = remove_server(self, &caller, &id).await {
            self.servers.release(&id);
            return Err(died(error));
        }
        self.access.owed.notify_one();
        self.servers.list_changed();
        if let Err(error) = self.servers.delete_folders(&id).await {
            tracing::warn!(server = %id, %error, "could not remove a deleted server's files");
            return Err(die(
                "The server was deleted, but some of its files could not be removed yet. Core removes them when it next starts.",
            ));
        }
        Ok(())
    }

    /// Answers once the server started, stopped or restarted. It goes on if the caller leaves.
    async fn set_power(
        &self,
        SetPower {
            server_id: id,
            action,
        }: SetPower,
        call: RpcContext,
    ) -> Result<(), Failure<SetPowerError>> {
        let caller = self.on_server(&call, &id).await?;
        match action {
            PowerAction::Start
                if super::eula::accepted_at(&self.db)
                    .await
                    .map_err(die)?
                    .is_none() =>
            {
                return Err(not_started(&id, ServerError::Eula));
            }
            PowerAction::Restart if self.servers.phase(&id).is_none() => {
                return Err(busy(&id, ServerError::NotRunning));
            }
            _ => {}
        }
        let logged = match action {
            PowerAction::Start => Action::ServerStarted {},
            PowerAction::Stop => Action::ServerStopped {},
            PowerAction::Kill => Action::ServerKilled {},
            PowerAction::Restart => Action::ServerRestarted {},
        };
        let (state, server) = (Arc::clone(&self.0), id.clone());
        tokio::spawn(async move {
            match action {
                PowerAction::Start => state.servers.start(&server).await,
                PowerAction::Stop => state.servers.stop(&server).await,
                PowerAction::Kill => state.servers.kill(&server).await,
                PowerAction::Restart => state.servers.restart(&server).await,
            }?;
            activity::log(&state.db, &caller, Some(&server), logged).await;
            Ok(())
        })
        .await
        .map_err(die)?
        .map_err(|error| not_started(&id, error))
    }

    /// Answers once the loader is installed. It goes on if the caller leaves; `WatchWorkflows`
    /// shows it.
    async fn install_loader(
        &self,
        InstallLoader {
            server_id: id,
            loader,
            loader_version,
            game_version,
        }: InstallLoader,
        call: RpcContext,
    ) -> Result<(), Failure<InstallLoaderError>> {
        let caller = self.on_server(&call, &id).await?;
        if self.servers.engine_installing(&id) {
            return Err(busy(&id, ServerError::Installing));
        }
        let hold = self.servers.hold(&id).map_err(|error| busy(&id, error))?;
        let platform = Platform {
            loader: engine::rpc::to_engine_loader(loader),
            game_version,
            loader_version,
        };
        let state = Arc::clone(&self.0);
        tokio::spawn(async move {
            if platform::platform(&state.engine, &id)
                .await
                .map_err(|error| fail(engine::rpc::failure(&error)))?
                .is_some()
            {
                state.backups.pre_update(&id).await.map_err(die)?;
            }
            let installed =
                platform::install(&state.servers, hold.id(), &platform).await;
            drop(hold);
            installed.map_err(|error| fail(engine::rpc::failure(&error)))?;
            activity::log(
                &state.db,
                &caller,
                Some(&id),
                Action::ContentChanged {},
            )
            .await;
            Ok(())
        })
        .await
        .map_err(die)?
    }

    async fn share_server(
        &self,
        ShareServer {
            server_id: id,
            file_paths,
            removed_paths,
            restart,
        }: ShareServer,
        call: RpcContext,
    ) -> Result<SharedServer, Failure<ShareServerError>> {
        let caller = self.on_server(&call, &id).await?;
        let failed = |error: engine::Error| fail(engine::rpc::failure(&error));
        let instance = engine::instance::get(&self.engine, &id)
            .await
            .map_err(failed)?
            .ok_or_else(|| not_found(&id))?;
        let shared = instance.shared_instance.is_some();
        if self.servers.phase(&id) == Some(Phase::Installing) {
            if shared {
                return Err(busy(&id, ServerError::Installing));
            }
            // The share is made now, so it can be passed on, and its first version once the
            // install let the server go, so it carries what was installed.
            let attachment =
                engine::instance::ensure_unpublished_shared_instance(
                    &self.engine,
                    &id,
                )
                .await
                .map_err(failed)?;
            activity::log(
                &self.db,
                &caller,
                Some(&id),
                Action::ContentChanged {},
            )
            .await;
            tokio::spawn(publish_after_install(Arc::clone(&self.0), id));
            return Ok(SharedServer {
                shared_instance_id: attachment.id,
                version: None,
                restarted: false,
            });
        }
        if instance.applied_content_set.game_version.is_empty() {
            return Err(fail(NothingInstalled { server_id: id }));
        }
        let mut attachment =
            engine::instance::ensure_shared_instance(&self.engine, &id)
                .await
                .map_err(failed)?;
        if shared || !file_paths.is_empty() || !removed_paths.is_empty() {
            let core_id = crate::db::core_id(&self.db).await.map_err(die)?;
            attachment = engine::instance::publish_shared_instance(
                &self.engine,
                &id,
                file_paths,
                removed_paths,
                Some(core_id),
                &|_, _| {},
            )
            .await
            .map_err(failed)?;
        }
        activity::log(&self.db, &caller, Some(&id), Action::ContentChanged {})
            .await;
        let restarted = restart && self.servers.phase(&id).is_some();
        if restarted {
            let (state, id) = (Arc::clone(&self.0), id.clone());
            tokio::spawn(async move {
                if let Err(error) = state.servers.restart(&id).await {
                    tracing::warn!(server = %id, %error, "restart after a push failed");
                }
            });
        }
        Ok(SharedServer {
            shared_instance_id: attachment.id,
            version: attachment.latest_version.map(i64::from),
            restarted,
        })
    }
}

fn server_name<E: From<InvalidName>>(name: &str) -> Result<&str, Failure<E>> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(fail(InvalidName {}));
    }
    Ok(name)
}

fn join_address(
    join_ip: Option<IpAddr>,
    game_port: u16,
    outside: Option<SocketAddr>,
) -> (Option<IpAddr>, u16) {
    match outside {
        Some(outside) if outside.port() != game_port => {
            (Some(outside.ip()), outside.port())
        }
        _ => (join_ip, game_port),
    }
}

/// Whether the App at the other end of the connection runs on this computer.
async fn on_this_computer(peer: Option<Peer>) -> bool {
    let Some(Peer(ip)) = peer else {
        return false;
    };
    // Listing the networks may wait for a router.
    tokio::task::spawn_blocking(move || connect::is_own_address(ip))
        .await
        .unwrap_or(false)
}

fn net(state: &CoreState, row: &server_rows::ServerRow, here: bool) -> Net {
    let game_port = u16::try_from(row.port).unwrap_or_default();
    // Known while the server runs and its port is forwarded, or open on a public address.
    let outside = state
        .network
        .report(&row.id)
        .and_then(|report| report.outside);
    let (ip, port) = join_address(state.network.join_ip(), game_port, outside);
    Net {
        ip: ip.map(|ip| ip.to_string()),
        port,
        outside: outside.map(|address| JoinAddress {
            ip: address.ip().to_string(),
            port: address.port(),
        }),
        game_port,
        on_this_computer: here
            && servers::properties::listens_on_loopback(
                &state.servers.paths().server(&row.id),
            ),
    }
}

async fn power_of(
    state: &CoreState,
    id: &str,
    phase: Option<Phase>,
) -> sqlx::Result<ServerPower> {
    Ok(match phase {
        Some(Phase::Starting) => ServerPower::Starting,
        Some(Phase::Running)
            if state
                .servers
                .insight(id)
                .is_some_and(|insight| insight.loading) =>
        {
            ServerPower::Starting
        }
        Some(Phase::Running) => ServerPower::Running,
        Some(Phase::Stopping) => ServerPower::Stopping,
        Some(Phase::Installing) => ServerPower::Stopped,
        None => match server_rows::last_outcome(&state.db, id).await? {
            Some(server_rows::Outcome::Crashed) => ServerPower::Crashed,
            Some(server_rows::Outcome::Killed) => ServerPower::Killed,
            Some(server_rows::Outcome::Stopped) | None => ServerPower::Stopped,
        },
    })
}

enum ServerRead {
    Gone,
    Failed(ApiError),
}

impl From<ApiError> for ServerRead {
    fn from(error: ApiError) -> Self {
        Self::Failed(error)
    }
}

async fn server(
    state: &CoreState,
    row: server_rows::ServerRow,
    here: bool,
) -> Result<Server, ServerRead> {
    let phase = state.servers.phase(&row.id);
    let used = state.servers.server_use(&row.id);
    let power = power_of(state, &row.id, phase).await.map_err(internal)?;
    let running_since = match power {
        ServerPower::Running => run_started_at(&state.db, &row.id)
            .await
            .map(|started| crate::access::at(started).into()),
        _ => None,
    };
    let owner_id: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM core WHERE id = 1")
            .fetch_optional(&state.db)
            .await
            .map_err(internal)?
            .flatten();
    let eula_accepted = super::eula::accepted_at(&state.db)
        .await
        .map_err(internal)?
        .is_some();
    let instance = engine::instance::get(&state.engine, &row.id)
        .await
        .map_err(api_error)?
        .ok_or(ServerRead::Gone)?;
    let linked_instance = super::follow::linked(
        state,
        &row.id,
        instance.shared_instance.as_ref(),
    )
    .await?;
    let set = instance.applied_content_set;
    let installed = !set.game_version.is_empty();
    let uploaded_modpack = match &instance.link {
        InstanceLink::ImportedModpack {
            name,
            version_number,
            ..
        } => Some(UploadedModpack {
            name: name.clone(),
            version_number: version_number.clone(),
        }),
        _ => None,
    };
    let upstream = match instance.link {
        InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        } => Some(Upstream {
            project_id,
            version_id,
        }),
        _ => None,
    };
    // The cached icon is named by its content's hash.
    let icon = instance.instance.icon_path.as_deref().and_then(|path| {
        let hash = std::path::Path::new(path).file_stem()?.to_str()?;
        Some(ServerIcon {
            hash: hash.to_owned(),
            config: instance.icon_config.clone(),
        })
    });
    Ok(Server {
        net: net(state, &row, here),
        installing: phase == Some(Phase::Installing)
            && state.servers.held_because(&row.id).is_none(),
        needs_setup: !installed,
        linked_instance,
        uploaded_modpack,
        shared_instance_id: instance.shared_instance.map(|share| share.id),
        reachability: state.network.report(&row.id).map(Into::into),
        players: state
            .servers
            .insight(&row.id)
            .map(|insight| insight.players.into_iter().collect()),
        memory_mb: u32::try_from(row.memory_mb).unwrap_or_default(),
        memory_used_mb: used
            .map(|used| u32::try_from(used.memory_mb).unwrap_or(u32::MAX)),
        cpu_percent: used.and_then(|used| used.cpu_percent).map(f64::from),
        update_channel: engine::rpc::release_channel(
            instance.instance.update_channel,
        ),
        server_id: row.id,
        name: row.name,
        owner_id,
        loader: installed.then(|| engine::rpc::loader(set.loader)),
        loader_version: set.loader_version.filter(|_| installed),
        game_version: installed.then_some(set.game_version),
        upstream,
        icon,
        power,
        running_since,
        created_at: crate::access::at(row.created_at).into(),
        eula_accepted,
    })
}

async fn publish_after_install(state: Arc<CoreState>, id: String) {
    state
        .servers
        .until(|servers| servers.phase(&id) != Some(Phase::Installing))
        .await;
    let published = async {
        let core_id = crate::db::core_id(&state.db).await.map_err(internal)?;
        engine::instance::publish_shared_instance(
            &state.engine,
            &id,
            Vec::new(),
            Vec::new(),
            Some(core_id),
            &|_, _| {},
        )
        .await
        .map_err(api_error)
    }
    .await;
    if let Err(error) = published {
        tracing::warn!(server = %id, error = %error.description, "could not publish the share's first version");
    }
}

async fn remove_server(
    state: &CoreState,
    caller: &Caller,
    id: &str,
) -> Result<(), ApiError> {
    let own_share = engine::instance::get(&state.engine, id)
        .await
        .map_err(api_error)?
        .and_then(|instance| instance.shared_instance)
        .filter(|share| share.role == SharedInstanceRole::Owner)
        .map(|share| share.id);
    let mut tx = crate::db::write(&state.db).await.map_err(internal)?;
    if let Some(share_id) = &own_share {
        crate::access::sync::owe(
            &mut tx,
            &crate::access::owed::OwedCall::DeleteShare {
                share_id: share_id.clone(),
            },
        )
        .await
        .map_err(internal)?;
    }
    server_rows::delete(&mut tx, id).await.map_err(internal)?;
    // Its players, if it had any, lose what it shared with them.
    crate::access::sync::owe(
        &mut tx,
        &crate::access::owed::OwedCall::ForgetPlayers {
            server_id: id.into(),
            share_id: None,
        },
    )
    .await
    .map_err(internal)?;
    activity::record(&mut tx, caller, Some(id), &Action::ServerDeleted {})
        .await
        .map_err(internal)?;
    tx.commit().await.map_err(internal)?;
    if let Some(share_id) = own_share
        && let Err(error) =
            engine::instance::forget_share_history(&share_id, &state.engine)
                .await
    {
        tracing::warn!(server = %id, %error, "could not forget the share's history");
    }
    Ok(())
}

pub(super) async fn forget_players(
    state: &CoreState,
    id: &str,
    share_id: String,
) -> Result<(), ApiError> {
    let mut conn = state.db.acquire().await.map_err(internal)?;
    crate::access::sync::owe(
        &mut conn,
        &crate::access::owed::OwedCall::ForgetPlayers {
            server_id: id.to_owned(),
            share_id: Some(share_id),
        },
    )
    .await
    .map_err(internal)?;
    state.access.owed.notify_one();
    Ok(())
}

/// Lets go of the server once the engine's install on it settled.
pub(super) async fn finish_job(
    state: Arc<CoreState>,
    hold: crate::servers::Hold,
) {
    let id = hold.id().to_owned();
    engine::install::idle(&state.engine, &id).await;
    drop(hold);
    engine::changes::instance(state.engine.pool(), &id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_address_uses_the_routers_port_only_when_it_differs() {
        let public: IpAddr = "203.0.113.5".parse().unwrap();
        let wan: IpAddr = "198.51.100.7".parse().unwrap();
        assert_eq!(
            join_address(Some(public), 25565, None),
            (Some(public), 25565)
        );
        assert_eq!(
            join_address(
                Some(public),
                25565,
                Some(SocketAddr::new(wan, 25565))
            ),
            (Some(public), 25565)
        );
        assert_eq!(
            join_address(
                Some(public),
                25565,
                Some(SocketAddr::new(wan, 41000))
            ),
            (Some(wan), 41000)
        );
    }
}
