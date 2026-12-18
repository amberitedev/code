//! The world and server list calls each fail with their own errors, and only a player's instance
//! answers them.

use std::path::Path;
use std::sync::Arc;

use contracts::Side;
use fs4::tokio::AsyncFileExt;
use futures::StreamExt;
use quartz_nbt::NbtCompound;
use quartz_nbt::io::{Flavor, write_nbt};
use rsfx::rpc::RpcClient;

use super::super::EngineRpcs;
use super::super::engine_rpcs::{
    AddInstanceServer, BackupWorld, DeleteWorld, DesyncInstanceServer,
    EditInstanceServer, EnsureManagedInstanceServer,
    GetInstanceProtocolVersion, GetServerStatus, GetSingleplayerWorld,
    RemoveInstanceServer, RenameWorld, ResetWorldIcon, SetWorldDisplayStatus,
    WatchInstanceWorlds,
};
use super::{
    Ended, Host, client, failed, failure, host, list_until, mine, serve,
};
use crate::Engine;
use crate::access::BoxFuture;
use crate::server_list::{DesyncServerMode as Mode, ServerListProblem};
use crate::state::tests::{add_instance, config};
use crate::state::{InstanceHooks, tests::engine};

rsfx::import!({
    DesyncServerMode, DisplayStatus, ServerPackStatus, WorldType
} from "@amberite/contracts/engine");

/// The world `W` in `mine`, as Minecraft leaves it.
fn make_world(dir: &Path) -> std::path::PathBuf {
    let world = mine(dir).join("saves").join("W");
    std::fs::create_dir_all(&world).unwrap();
    let mut data = NbtCompound::new();
    data.insert("LevelName", "W");
    let mut root = NbtCompound::new();
    root.insert("Data", data);
    let mut level = Vec::new();
    write_nbt(&mut level, None, &root, Flavor::GzCompressed).unwrap();
    std::fs::write(world.join("level.dat"), level).unwrap();
    world
}

/// Minecraft, running: it holds the world's lock until the returned file is dropped.
async fn open_in_minecraft(world: &Path) -> tokio::fs::File {
    let lock = tokio::fs::File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(world.join("session.lock"))
        .await
        .unwrap();
    lock.try_lock().unwrap();
    lock
}

fn get(world: &str) -> GetSingleplayerWorld {
    GetSingleplayerWorld {
        instance_id: "mine".into(),
        world: world.into(),
    }
}

fn delete(world: &str) -> DeleteWorld {
    DeleteWorld {
        instance_id: "mine".into(),
        world: world.into(),
    }
}

fn rename(world: &str) -> RenameWorld {
    RenameWorld {
        instance_id: "mine".into(),
        world: world.into(),
        name: "Renamed".into(),
    }
}

fn reset_icon(world: &str) -> ResetWorldIcon {
    ResetWorldIcon {
        instance_id: "mine".into(),
        world: world.into(),
    }
}

fn backup(world: &str) -> BackupWorld {
    BackupWorld {
        instance_id: "mine".into(),
        world: world.into(),
    }
}

fn add_server() -> AddInstanceServer {
    AddInstanceServer {
        instance_id: "mine".into(),
        name: "Home".into(),
        address: "play.example.com".into(),
        pack_status: ServerPackStatus::Prompt,
        project_id: None,
        content_kind: None,
    }
}

fn edit_server(index: u32) -> EditInstanceServer {
    EditInstanceServer {
        instance_id: "mine".into(),
        index,
        name: "Away".into(),
        address: "away.example.com".into(),
        pack_status: ServerPackStatus::Prompt,
    }
}

fn remove_server(index: u32) -> RemoveInstanceServer {
    RemoveInstanceServer {
        instance_id: "mine".into(),
        index,
    }
}

fn ping(address: &str) -> GetServerStatus {
    GetServerStatus {
        address: address.into(),
        protocol_version: None,
    }
}

#[tokio::test]
async fn access_fails_as_each_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let theirs = DeleteWorld {
        instance_id: "theirs".into(),
        world: "W".into(),
    };
    assert_eq!(failed(client.call(theirs).await), "Forbidden");
    // Pinging an address needs the engine's owner, which this caller is not.
    assert_eq!(failed(client.call(ping("a.example")).await), "Forbidden");

    let (_, host) = host(&dir.path().join("host"), Side::Client).await;
    let ghost = DeleteWorld {
        instance_id: "ghost".into(),
        world: "W".into(),
    };
    assert_eq!(failed(host.call(ghost).await), "InstanceNotFound");

    let engine = engine(dir.path().join("ended")).await;
    let ended = serve(engine, Arc::new(Ended));
    assert_eq!(failed(ended.call(delete("W")).await), "SessionEnded");
    assert_eq!(failed(ended.call(ping("a.example")).await), "SessionEnded");
}

#[tokio::test]
async fn a_server_does_not_have_worlds_or_a_server_list() {
    let dir = tempfile::tempdir().unwrap();
    let (_, server) = host(dir.path(), Side::Server).await;

    let refused = |error: serde_json::Value, operation: &str| {
        assert_eq!(error["_tag"], "NotForThisKind");
        assert_eq!(error["operation"], operation);
        assert_eq!(error["kind"]["_tag"], "Server");
    };
    let mut worlds = server.stream(WatchInstanceWorlds {
        instance_id: "mine".into(),
    });
    refused(failure(worlds.next().await.unwrap()), "WatchInstanceWorlds");
    refused(failure(server.call(get("W")).await), "GetSingleplayerWorld");
    refused(failure(server.call(delete("W")).await), "DeleteWorld");
    refused(failure(server.call(rename("W")).await), "RenameWorld");
    refused(
        failure(server.call(reset_icon("W")).await),
        "ResetWorldIcon",
    );
    refused(failure(server.call(backup("W")).await), "BackupWorld");
    refused(
        failure(server.call(add_server()).await),
        "AddInstanceServer",
    );
    refused(
        failure(server.call(edit_server(0)).await),
        "EditInstanceServer",
    );
    refused(
        failure(server.call(remove_server(0)).await),
        "RemoveInstanceServer",
    );
    let status = SetWorldDisplayStatus {
        instance_id: "mine".into(),
        world_type: WorldType::Singleplayer,
        world_id: "W".into(),
        display_status: DisplayStatus::Hidden,
    };
    refused(failure(server.call(status).await), "SetWorldDisplayStatus");
    let version = GetInstanceProtocolVersion {
        instance_id: "mine".into(),
    };
    refused(
        failure(server.call(version).await),
        "GetInstanceProtocolVersion",
    );
    let ensure = EnsureManagedInstanceServer {
        instance_id: "mine".into(),
        name: "Home".into(),
        address: "play.example.com".into(),
    };
    refused(
        failure(server.call(ensure).await),
        "EnsureManagedInstanceServer",
    );
    let desync = DesyncInstanceServer {
        instance_id: "mine".into(),
        server_id: "s".into(),
        mode: DesyncServerMode::KeepInOtherInstances,
    };
    refused(failure(server.call(desync).await), "DesyncInstanceServer");
}

#[tokio::test]
async fn a_world_that_is_not_there_or_not_a_name_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    std::fs::create_dir_all(mine(dir.path())).unwrap();

    for world in ["../W", "a/b", ".."] {
        assert_eq!(failed(client.call(get(world)).await), "InvalidWorldName");
        assert_eq!(
            failed(client.call(delete(world)).await),
            "InvalidWorldName"
        );
        assert_eq!(
            failed(client.call(rename(world)).await),
            "InvalidWorldName"
        );
        assert_eq!(
            failed(client.call(reset_icon(world)).await),
            "InvalidWorldName"
        );
        assert_eq!(
            failed(client.call(backup(world)).await),
            "InvalidWorldName"
        );
    }

    assert_eq!(failed(client.call(get("W")).await), "WorldNotFound");
    assert_eq!(failed(client.call(delete("W")).await), "WorldNotFound");
    assert_eq!(failed(client.call(rename("W")).await), "WorldNotFound");
    assert_eq!(failed(client.call(reset_icon("W")).await), "WorldNotFound");
    assert_eq!(failed(client.call(backup("W")).await), "WorldNotFound");

    // A folder with no level.dat is no world either.
    std::fs::create_dir_all(mine(dir.path()).join("saves").join("empty"))
        .unwrap();
    assert_eq!(failed(client.call(get("empty")).await), "WorldNotFound");
    assert_eq!(failed(client.call(rename("empty")).await), "WorldNotFound");
}

#[tokio::test]
async fn a_world_with_a_damaged_level_is_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let world = make_world(dir.path());
    std::fs::write(world.join("level.dat"), b"not nbt").unwrap();

    assert_eq!(failed(client.call(get("W")).await), "InvalidWorld");
    assert_eq!(failed(client.call(rename("W")).await), "InvalidWorld");
}

#[tokio::test]
async fn a_world_open_in_minecraft_is_in_use() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let world = make_world(dir.path());
    let minecraft = open_in_minecraft(&world).await;

    assert_eq!(failed(client.call(delete("W")).await), "WorldInUse");
    assert_eq!(failed(client.call(rename("W")).await), "WorldInUse");
    assert_eq!(failed(client.call(backup("W")).await), "WorldInUse");

    // Reading it is fine while it is open, as the world list does.
    assert!(client.call(get("W")).await.unwrap().locked);

    drop(minecraft);
    client.call(rename("W")).await.unwrap();
    assert_eq!(client.call(get("W")).await.unwrap().name, "Renamed");
    assert!(client.call(backup("W")).await.unwrap().0 > 0);
    client.call(reset_icon("W")).await.unwrap();
    client.call(delete("W")).await.unwrap();
    assert!(!world.exists());
}

#[tokio::test]
async fn a_version_that_is_not_known_has_no_version_data() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    sqlx::query("UPDATE instance_content_sets SET game_version = ?")
        .bind("0.0-no-such-version")
        .execute(&engine.pool)
        .await
        .unwrap();
    let version = GetInstanceProtocolVersion {
        instance_id: "mine".into(),
    };
    assert_eq!(failed(client.call(version).await), "VersionDataUnavailable");
}

#[tokio::test]
async fn a_server_list_fails_as_the_calls_declare() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;

    assert_eq!(client.call(add_server()).await.unwrap().0, 0);
    client.call(edit_server(0)).await.unwrap();
    assert_eq!(failed(client.call(edit_server(1)).await), "ServerNotFound");
    assert_eq!(
        failed(client.call(remove_server(1)).await),
        "ServerNotFound"
    );
    client.call(remove_server(0)).await.unwrap();
    assert_eq!(
        failed(client.call(remove_server(0)).await),
        "ServerNotFound"
    );

    std::fs::write(mine(dir.path()).join("servers.dat"), b"not nbt").unwrap();
    let ensure = EnsureManagedInstanceServer {
        instance_id: "mine".into(),
        name: "Home".into(),
        address: "play.example.com".into(),
    };
    assert_eq!(failed(client.call(add_server()).await), "InvalidServerList");
    assert_eq!(failed(client.call(ensure).await), "InvalidServerList");
    assert_eq!(
        failed(client.call(edit_server(0)).await),
        "InvalidServerList"
    );
    assert_eq!(
        failed(client.call(remove_server(0)).await),
        "InvalidServerList"
    );
}

/// What the App's hooks answer when syncing refuses a desync.
struct Refusing;

impl InstanceHooks for Refusing {
    fn desync_server<'a>(
        &'a self,
        _: &'a Engine,
        _: &'a str,
        server_id: &'a str,
        _: Mode,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move {
            Err(match server_id {
                "unsynced" => ServerListProblem::NoSyncedServer,
                _ => ServerListProblem::NotSyncing,
            }
            .into())
        })
    }
}

#[tokio::test]
async fn a_desync_the_hooks_refuse_names_why() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path().to_path_buf()).await;
    config.hooks = Some(Arc::new(Refusing));
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let client: RpcClient<EngineRpcs> = serve(engine, Arc::new(Host));

    let desync = |server_id: &str| DesyncInstanceServer {
        instance_id: "mine".into(),
        server_id: server_id.into(),
        mode: DesyncServerMode::KeepInOtherInstances,
    };
    assert_eq!(
        failed(client.call(desync("any")).await),
        "InstanceNotSyncing"
    );
    assert_eq!(
        failed(client.call(desync("unsynced")).await),
        "SyncedServerNotFound"
    );
}

#[tokio::test]
async fn an_address_is_parsed_and_pinged() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    assert_eq!(
        failed(client.call(ping("[::1")).await),
        "InvalidServerAddress"
    );

    // A port nothing listens on: bound, then let go.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    assert_eq!(
        failed(client.call(ping(&format!("127.0.0.1:{port}"))).await),
        "ServerUnreachable"
    );
}

/// Join times kept in memory, as the App keeps them in its own database.
#[derive(Default)]
struct Joins(std::sync::Mutex<crate::worlds::ServerJoins>);

impl InstanceHooks for Joins {
    fn server_joins<'a>(
        &'a self,
        _: &'a Engine,
        _: &'a str,
    ) -> BoxFuture<'a, crate::Result<crate::worlds::ServerJoins>> {
        Box::pin(async { Ok(self.0.lock().unwrap().clone()) })
    }

    fn record_join<'a>(
        &'a self,
        _: &'a Engine,
        _: &'a str,
        host: &'a str,
        port: u16,
        time: chrono::DateTime<chrono::Utc>,
    ) -> BoxFuture<'a, ()> {
        self.0.lock().unwrap().insert((host.to_owned(), port), time);
        Box::pin(async {})
    }
}

#[tokio::test]
async fn the_worlds_list_shows_a_join_and_ends_with_its_instance() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path().to_path_buf()).await;
    config.hooks = Some(Arc::new(Joins::default()));
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let client: RpcClient<EngineRpcs> =
        serve(Arc::clone(&engine), Arc::new(Host));
    client.call(add_server()).await.unwrap();

    let mut worlds = client.stream(WatchInstanceWorlds {
        instance_id: "mine".into(),
    });
    let rows = worlds.next().await.unwrap().unwrap();
    let keys: Vec<_> = rows.iter().map(|row| row.key.as_str()).collect();
    assert_eq!(keys, ["server:0"]);
    assert_eq!(rows[0].last_played, None);

    let time = chrono::DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
        .unwrap()
        .to_utc();
    let join = crate::state::ServerJoin {
        host: "play.example.com".into(),
        port: 25565,
        time,
    };
    crate::state::record_join(&engine, "mine", join).await;
    list_until(&mut worlds, |rows| rows[0].last_played == Some(time.into()))
        .await;

    crate::api::instance::remove(&engine, "mine").await.unwrap();
    let ended = worlds.next().await.unwrap();
    assert_eq!(failed(ended), "InstanceNotFound");
}

#[tokio::test]
async fn the_worlds_list_follows_the_calls_that_change_it() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    make_world(dir.path());
    let mut worlds = client.stream(WatchInstanceWorlds {
        instance_id: "mine".into(),
    });
    list_until(&mut worlds, |rows| {
        rows.len() == 1 && rows[0].key == "singleplayer:W"
    })
    .await;

    client.call(add_server()).await.unwrap();
    list_until(&mut worlds, |rows| rows.len() == 2).await;
    client.call(remove_server(0)).await.unwrap();
    list_until(&mut worlds, |rows| rows.len() == 1).await;
    client.call(delete("W")).await.unwrap();
    list_until(&mut worlds, <[_]>::is_empty).await;
}
