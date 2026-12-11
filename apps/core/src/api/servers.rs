//! Servers: listing, creating and deleting them, power, a loader install, the update channel and
//! the setup a server runs with.

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use axum::{extract::State, http::StatusCode};
use contracts::{
    ApiError, Empty, ErrorCode, Json,
    core::{
        Action, ChangePower, ChangeServer, CreateServer, DeleteServer, Flows,
        GetServer, InstallLoader, InstallModpackFile, JoinAddress, ListServers,
        Net, PowerAction, Server, ServerIcon, ServerId, ServerPower,
        ShareServer, SharedServer, Status, UploadedModpack, Upstream,
        UpstreamKind,
    },
    server::Req,
};
use engine::state::{InstanceLink, SharedInstanceRole};
use futures::TryStreamExt;
use tokio::io::AsyncWriteExt;

use super::{CoreState, api_error, internal, ops};
use crate::{
    access::{Caller, CoreCaller, Dangerous, activity, require_owner},
    servers::{
        Phase, ServerError,
        platform::{self, Platform},
        server_rows,
    },
};

impl From<ServerError> for ApiError {
    fn from(error: ServerError) -> Self {
        let code = match &error {
            ServerError::NotFound(_) => ErrorCode::NotFound,
            ServerError::AlreadyRunning => ErrorCode::AlreadyRunning,
            ServerError::Installing => ErrorCode::Installing,
            ServerError::Unmanaged => ErrorCode::NotManaged,
            ServerError::NoPorts => ErrorCode::NoPorts,
            ServerError::Eula => ErrorCode::EulaNotAccepted,
            ServerError::NotRunning
            | ServerError::Starting
            | ServerError::BackingUp
            | ServerError::NotReady(_)
            | ServerError::Shim(_) => ErrorCode::Conflict,
            ServerError::StartFailed(_) | ServerError::Other(_) => {
                ErrorCode::InternalError
            }
        };
        Self::new(code, format!("{error:#}"))
    }
}

// Every route below checks that its caller owns the Core.

/// Where players join a server from the internet: the router's grant when it gave a different
/// outside port than the game port, otherwise the Core's join IP and the game port.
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

fn net(state: &CoreState, row: &server_rows::ServerRow) -> Net {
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
    }
}

/// Where `id` is in its run, from its `phase`, or how its last run ended when it has none.
pub(super) async fn power_state(
    state: &CoreState,
    id: &str,
    phase: Option<Phase>,
) -> sqlx::Result<ServerPower> {
    Ok(match phase {
        Some(Phase::Starting) => ServerPower::Starting,
        Some(Phase::Running | Phase::Unmanaged(_)) => ServerPower::Running,
        Some(Phase::Stopping) => ServerPower::Stopping,
        Some(Phase::Installing) => ServerPower::Stopped,
        None => match server_rows::last_outcome(&state.db, id).await? {
            Some(server_rows::Outcome::Crashed) => ServerPower::Crashed,
            Some(server_rows::Outcome::Killed) => ServerPower::Killed,
            Some(server_rows::Outcome::Stopped) | None => ServerPower::Stopped,
        },
    })
}

async fn server(
    state: &CoreState,
    row: server_rows::ServerRow,
) -> Result<Server, ApiError> {
    let phase = state.servers.phase(&row.id);
    let used = state.servers.server_use(&row.id);
    let power = power_state(state, &row.id, phase).await.map_err(internal)?;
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
        .ok_or_else(|| ServerError::NotFound(row.id.clone()))?;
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
            kind: UpstreamKind::Modpack,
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
        net: net(state, &row),
        status: if phase == Some(Phase::Installing) {
            Status::Installing
        } else {
            Status::Available
        },
        flows: Flows { intro: !installed },
        linked_instance,
        uploaded_modpack,
        shared_instance_id: instance.shared_instance.map(|share| share.id),
        reachability: state
            .network
            .report(&row.id)
            .map(contracts::core::ReachabilityReport::from),
        players: state
            .servers
            .insight(&row.id)
            .map(|insight| insight.players.into_iter().collect()),
        memory_mb: u32::try_from(row.memory_mb).unwrap_or_default(),
        memory_used_mb: used
            .map(|used| u32::try_from(used.memory_mb).unwrap_or(u32::MAX)),
        cpu_percent: used.and_then(|used| used.cpu_percent),
        update_channel: instance.instance.update_channel,
        server_id: row.id,
        name: row.name,
        owner_id,
        loader: installed.then(|| set.loader.into()),
        loader_version: set.loader_version.filter(|_| installed),
        mc_version: installed.then_some(set.game_version),
        upstream,
        icon,
        power_state: power,
        created_at: crate::access::at(row.created_at),
        eula_accepted,
    })
}

pub async fn list(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    _: Req<ListServers>,
) -> Result<Json<Vec<Server>>, ApiError> {
    require_owner(&caller)?;
    let mut servers = Vec::new();
    for row in server_rows::list(&state.db, &state.engine)
        .await
        .map_err(internal)?
    {
        servers.push(server(&state, row).await?);
    }
    Ok(Json(servers))
}

pub async fn get(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, .. }: Req<GetServer>,
) -> Result<Json<Server>, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    let row = server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or(ServerError::NotFound(id))?;
    Ok(Json(server(&state, row).await?))
}

pub async fn create(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { body, .. }: Req<CreateServer>,
) -> Result<Json<ServerId>, ApiError> {
    require_owner(&caller)?;
    if super::eula::accepted_at(&state.db)
        .await
        .map_err(internal)?
        .is_none()
    {
        return Err(ServerError::Eula.into());
    }
    let row = state.servers.create(server_name(&body.name)?).await?;
    activity::log(&state.db, &caller, Some(&row.id), Action::ServerCreated)
        .await;
    Ok(Json(ServerId { id: row.id }))
}

fn server_name(name: &str) -> Result<&str, ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(ApiError::new(
            ErrorCode::InvalidInput,
            "A server name has 1 to 64 characters.",
        ));
    }
    Ok(name)
}

pub async fn change(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, body, .. }: Req<ChangeServer>,
) -> Result<Empty, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    if let Some(name) = &body.name {
        engine::instance::edit(
            &state.engine,
            &id,
            engine::state::EditInstance {
                name: Some(server_name(name)?.to_owned()),
                ..Default::default()
            },
        )
        .await
        .map_err(api_error)?;
        activity::log(&state.db, &caller, Some(&id), Action::SettingsChanged)
            .await;
    }
    if let Some(channel) = body.update_channel {
        engine::instance::edit(
            &state.engine,
            &id,
            engine::state::EditInstance {
                update_channel: Some(channel),
                ..Default::default()
            },
        )
        .await
        .map_err(api_error)?;
        activity::log(&state.db, &caller, Some(&id), Action::SettingsChanged)
            .await;
    }
    Ok(Empty)
}

/// A long op. What it cannot do at all, such as starting before the EULA is accepted or
/// restarting a stopped server, is refused before it starts.
pub async fn power(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, body, .. }: Req<ChangePower>,
) -> Result<StatusCode, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    let action = match body.action {
        PowerAction::Start => Action::ServerStarted,
        PowerAction::Stop => Action::ServerStopped,
        PowerAction::Kill => Action::ServerKilled,
        PowerAction::Restart => Action::ServerRestarted,
    };
    match body.action {
        PowerAction::Start
            if super::eula::accepted_at(&state.db)
                .await
                .map_err(internal)?
                .is_none() =>
        {
            return Err(ServerError::Eula.into());
        }
        PowerAction::Restart if state.servers.phase(&id).is_none() => {
            return Err(ServerError::NotRunning.into());
        }
        _ => {}
    }
    let work_state = Arc::clone(&state);
    ops::start(&state, body.op, async move {
        let state = work_state;
        match body.action {
            PowerAction::Start => state.servers.start(&id).await?,
            PowerAction::Stop => state.servers.stop(&id).await?,
            PowerAction::Kill => state.servers.kill(&id).await?,
            PowerAction::Restart => state.servers.restart(&id).await?,
        }
        activity::log(&state.db, &caller, Some(&id), action).await;
        Ok(())
    })
}

/// A long op: install a loader on a stopped server through the engine's install job for it, held
/// until the job is done. Its progress reaches the event socket as the job's events.
pub async fn install(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, body, .. }: Req<InstallLoader>,
) -> Result<StatusCode, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    let loader = body.loader.into();
    if state.servers.engine_installing(&id).await? {
        return Err(ServerError::Installing.into());
    }
    let hold = state.servers.hold(&id)?;
    server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    let platform = Platform {
        loader,
        game_version: body.game_version,
        loader_version: body.loader_version,
    };
    let work_state = Arc::clone(&state);
    ops::start(&state, body.op, async move {
        let state = work_state;
        if platform::platform(&state.engine, &id)
            .await
            .map_err(api_error)?
            .is_some()
        {
            state.backups.pre_update(&id).await?;
        }
        let installed =
            platform::install(&state.engine, hold.id(), &platform).await;
        drop(hold);
        installed.map_err(api_error)?;
        activity::log(&state.db, &caller, Some(&id), Action::ContentChanged)
            .await;
        Ok(())
    })
}

/// Install the `.mrpack` in the body over the stopped server, in the background. It is staged in
/// the server's run folder, which the server cannot write, with the disk's free space as its cap.
pub async fn install_modpack_file(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, body, .. }: Req<InstallModpackFile>,
) -> Result<Empty, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    if state.servers.engine_installing(&id).await? {
        return Err(ServerError::Installing.into());
    }
    let hold = state.servers.hold(&id)?;
    let dir = state.servers.paths().run(&id);
    tokio::fs::create_dir_all(&dir).await.map_err(internal)?;
    let pack = dir.join("upload.mrpack");
    let mut room = engine::archive::room(&dir).map_err(internal)?;
    let mut file = tokio::fs::File::create(&pack).await.map_err(internal)?;
    let mut chunks = body.into_data_stream();
    while let Some(chunk) = chunks.try_next().await.map_err(|error| {
        ApiError::new(ErrorCode::InvalidInput, error.to_string())
    })? {
        room = room.checked_sub(chunk.len() as u64).ok_or_else(|| {
            ApiError::new(
                ErrorCode::InvalidInput,
                "The pack does not fit on the Core's disk.",
            )
        })?;
        file.write_all(&chunk).await.map_err(internal)?;
    }
    file.flush().await.map_err(internal)?;
    drop(file);
    if platform::platform(&state.engine, &id)
        .await
        .map_err(api_error)?
        .is_some()
    {
        state.backups.pre_update(&id).await?;
    }
    engine::install::install_pack_to_existing_instance(
        id.clone(),
        engine::pack::install_from::CreatePackLocation::FromFile { path: pack },
        None,
        &state.engine,
    )
    .await
    .map_err(api_error)?;
    activity::log(&state.db, &caller, Some(&id), Action::ContentChanged).await;
    tokio::spawn(finish_job(Arc::clone(&state), hold));
    Ok(Empty)
}

/// Push a version of the server's own share. The first push makes the share with a version of
/// its own; the files it picks go out in a second.
pub async fn share(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, body, .. }: Req<ShareServer>,
) -> Result<Json<SharedServer>, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    let instance = engine::instance::get(&state.engine, &id)
        .await
        .map_err(api_error)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    let shared = instance.shared_instance.is_some();
    if state.servers.phase(&id) == Some(Phase::Installing) {
        if shared {
            return Err(ServerError::Installing.into());
        }
        // The share is made now, so it can be passed on, and its first version once the install
        // let the server go, so it carries what was installed.
        let attachment = engine::instance::ensure_unpublished_shared_instance(
            &state.engine,
            &id,
        )
        .await
        .map_err(api_error)?;
        activity::log(&state.db, &caller, Some(&id), Action::ContentChanged)
            .await;
        tokio::spawn(publish_after_install(Arc::clone(&state), id));
        return Ok(Json(SharedServer {
            shared_instance_id: attachment.id,
            version: None,
            restarted: false,
        }));
    }
    if instance.applied_content_set.game_version.is_empty() {
        return Err(ApiError::new(
            ErrorCode::Conflict,
            "Install Minecraft on this server before sharing it.",
        ));
    }
    let mut attachment =
        engine::instance::ensure_shared_instance(&state.engine, &id)
            .await
            .map_err(api_error)?;
    if shared || !body.file_paths.is_empty() || !body.removed_paths.is_empty() {
        let core_id = crate::db::core_id(&state.db).await.map_err(internal)?;
        attachment = engine::instance::publish_shared_instance(
            &state.engine,
            &id,
            body.file_paths,
            body.removed_paths,
            Some(core_id),
            &|_, _| {},
        )
        .await
        .map_err(api_error)?;
    }
    activity::log(&state.db, &caller, Some(&id), Action::ContentChanged).await;
    let restarted = body.restart && state.servers.phase(&id).is_some();
    if restarted {
        let (state, id) = (Arc::clone(&state), id.clone());
        tokio::spawn(async move {
            if let Err(error) = state.servers.restart(&id).await {
                tracing::warn!(server = %id, %error, "restart after a push failed");
            }
        });
    }
    Ok(Json(SharedServer {
        shared_instance_id: attachment.id,
        version: attachment.latest_version,
        restarted,
    }))
}

/// Publish the first version of a share made while the server installed, once it is let go.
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

/// Its activity history stays.
pub async fn delete(
    Dangerous(caller): Dangerous,
    State(state): State<Arc<CoreState>>,
    Req { params, .. }: Req<DeleteServer>,
) -> Result<Empty, ApiError> {
    let id = params.id;
    server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    if state.servers.hold_for_deletion(&id).is_err() {
        return Err(ApiError::new(
            ErrorCode::Conflict,
            "Stop the server before deleting it.",
        ));
    }
    if let Err(error) = remove_server(&state, &caller, &id).await {
        state.servers.release(&id);
        return Err(error);
    }
    state.access.owed.notify_one();
    if let Err(error) = state.servers.delete_folders(&id).await {
        tracing::warn!(server = %id, %error, "could not remove a deleted server's files");
        return Err(ApiError::new(
            ErrorCode::InternalError,
            "The server was deleted, but some of its files could not be removed yet. Core removes them when it next starts.",
        ));
    }
    Ok(Empty)
}

/// Delete a held server's row and its own share's history, owing the backend the share's deletion
/// and dropping its players.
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
    let mut tx = state.db.begin().await.map_err(internal)?;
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
    sqlx::query("DELETE FROM servers WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(internal)?;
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
    activity::record(&mut tx, caller, Some(id), &Action::ServerDeleted)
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

/// Owes the backend word that the share's players lose this server.
pub(super) async fn forget_players(
    state: &CoreState,
    id: &str,
    share_id: String,
) -> Result<(), ApiError> {
    let mut conn = state.db.acquire().await.map_err(internal)?;
    crate::access::sync::owe(
        &mut conn,
        &crate::access::owed::OwedCall::ForgetPlayers(
            contracts::backend::cores::ForgottenServer {
                server_id: id.to_owned(),
                share_id: Some(share_id),
            },
        ),
    )
    .await
    .map_err(internal)?;
    state.access.owed.notify_one();
    Ok(())
}

/// Keeps `hold` until the server's install jobs end, then says the server changed.
pub(super) async fn finish_job(
    state: Arc<CoreState>,
    hold: crate::servers::Hold,
) {
    let id = hold.id().to_owned();
    wait_for_jobs(&state, &id).await;
    drop(hold);
    let _ = engine::emit_instance(
        &state.engine.events,
        &id,
        engine::InstancePayloadType::Edited,
    )
    .await;
}

async fn wait_for_jobs(state: &CoreState, id: &str) {
    loop {
        match engine::install::store::list_active_for_instance(
            id,
            state.engine.pool(),
        )
        .await
        {
            Ok(jobs) if jobs.is_empty() => break,
            Ok(jobs) => {
                for job in jobs {
                    // Returns once the job ended, however it ended.
                    let _ = engine::install::runner::wait_for_job(
                        job.id,
                        &state.engine,
                    )
                    .await;
                }
            }
            Err(error) => {
                tracing::warn!(server = %id, %error, "could not follow the install");
                return;
            }
        }
    }
}
