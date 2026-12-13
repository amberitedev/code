mod content;
mod files;
mod instances;
mod java_processes;
mod logs;
mod sharing;
mod workflows;
mod worlds;

use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use contracts::Side;
use modrinth_sandbox::SandboxExitStatus;

use futures::StreamExt;
use rsfx::MapChange;
use rsfx::rpc::{
    RpcClient, RpcContext, RpcError, RpcSerialization, RpcServer, serve_socket,
};
use rsfx::schema::Uint8Array;
use rsfx::socket::Socket;

use super::engine_rpcs::{
    AddInstanceUploadChunk, FinalizeInstanceUpload, GetInstance, GetInstances,
    OpenInstanceUpload, ReadInstanceFile, WatchInstances, WatchLoadingBars,
    WatchWarnings,
};
use super::{EngineError, EngineRpcs};
use crate::Engine;
use crate::access::{Access, BoxFuture, Caller};
use crate::event::{Event, WarningPayload};
use crate::state::tests::{add_instance, config, engine};

rsfx::import!({
    Forbidden, SessionEnded, SharedInstanceUsers, UploadScope
} from "@amberite/contracts/engine");

/// Lets in its one user, on the instance `allowed` only.
struct OneInstance {
    allowed: &'static str,
}

impl Access for OneInstance {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async {
            Ok(Caller::Session {
                id: "session".into(),
                user_id: "user".into(),
                owner: false,
            })
        })
    }

    fn require<'a>(
        &'a self,
        _: &'a Caller,
        instance: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>> {
        Box::pin(async move {
            if instance == Some(self.allowed) {
                Ok(())
            } else {
                Err(Forbidden {
                    message: "not yours".into(),
                }
                .into())
            }
        })
    }
}

/// The host's own user, who gets everything.
struct Host;

impl Access for Host {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async { Ok(Caller::Local) })
    }

    fn require<'a>(
        &'a self,
        _: &'a Caller,
        _: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>> {
        Box::pin(async { Ok(()) })
    }
}

/// Lets nobody in: the caller's session is over.
struct Ended;

impl Access for Ended {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async {
            Err(SessionEnded {
                message: "signed out".into(),
            }
            .into())
        })
    }

    fn require<'a>(
        &'a self,
        _: &'a Caller,
        _: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>> {
        Box::pin(async { Ok(()) })
    }
}

/// The typed error a call failed with, as it crosses the wire.
fn failure<T: Debug, E: serde::Serialize + Debug>(
    result: Result<T, RpcError<E>>,
) -> serde_json::Value {
    match result {
        Err(RpcError::Failure(error)) => serde_json::to_value(&error).unwrap(),
        other => panic!("expected a typed error, got {other:?}"),
    }
}

/// The tag of the typed error a call failed with.
fn failed<T: Debug, E: serde::Serialize + Debug>(
    result: Result<T, RpcError<E>>,
) -> String {
    failure(result)["_tag"].as_str().unwrap().to_owned()
}

/// A client of an engine of `side` that lets its host in everywhere, with the instance `mine`.
async fn host(
    dir: &std::path::Path,
    side: Side,
) -> (Arc<Engine>, RpcClient<EngineRpcs>) {
    let mut config = config(dir.to_path_buf()).await;
    config.side = side;
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    (engine, client)
}

/// The folder of the instance `mine`, in the engine on `dir`.
fn mine(dir: &std::path::Path) -> std::path::PathBuf {
    dir.join(crate::INSTANCES_FOLDER_NAME).join("mine")
}

/// A client of the engine on `dir`, served over NDJSON as the hosts serve it.
async fn client(
    dir: &std::path::Path,
    instances: &[&str],
) -> RpcClient<EngineRpcs> {
    let engine = engine(dir.to_path_buf()).await;
    for id in instances {
        add_instance(&engine, id, id).await;
    }
    serve(engine, Arc::new(OneInstance { allowed: "mine" }))
}

fn serve(
    engine: Arc<Engine>,
    access: Arc<dyn Access>,
) -> RpcClient<EngineRpcs> {
    let server =
        super::handlers(RpcServer::builder::<EngineRpcs>(), engine, access)
            .build()
            .unwrap();
    let (ours, theirs) = tokio::io::duplex(1 << 20);
    tokio::spawn(serve_socket(
        server,
        Socket::from_stream(theirs),
        RpcSerialization::Ndjson,
    ));
    RpcClient::socket(Socket::from_stream(ours), RpcSerialization::Ndjson)
}

#[tokio::test]
async fn access_decides_what_a_caller_sees() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    for id in ["mine", "theirs"] {
        add_instance(&engine, id, id).await;
    }
    let client = serve(
        Arc::clone(&engine),
        Arc::new(OneInstance { allowed: "mine" }),
    );

    let mut instances = client.stream(WatchInstances);
    let Some(Ok(MapChange::Snapshot { rows })) = instances.next().await else {
        panic!("the list opens with every row");
    };
    let ids: Vec<_> = rows.iter().map(|instance| &instance.id).collect();
    assert_eq!(ids, ["mine"]);
    // Their instance leaving is not news to this caller; theirs only is.
    crate::api::instance::remove(&engine, "theirs")
        .await
        .unwrap();
    crate::api::instance::remove(&engine, "mine").await.unwrap();
    let removed = instances.next().await.unwrap().unwrap();
    assert_eq!(removed, MapChange::Remove { id: "mine".into() });

    let refused = client
        .call(GetInstance {
            id: "theirs".into(),
        })
        .await;
    assert_eq!(failed(refused), "Forbidden");
}

#[tokio::test]
async fn the_instance_list_shows_a_game_s_play_time_once_it_exits() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut instances = client.stream(WatchInstances);
    let Some(Ok(MapChange::Snapshot { rows })) = instances.next().await else {
        panic!("the list opens with every row");
    };
    assert_eq!(rows[0].recent_time_played, 0);

    crate::state::record_exit(
        &engine,
        "mine",
        uuid::Uuid::new_v4(),
        SandboxExitStatus::default(),
        None,
        90,
    )
    .await
    .unwrap();
    let exited =
        tokio::time::timeout(Duration::from_secs(10), instances.next())
            .await
            .expect("the exit changes the row");
    let Some(Ok(MapChange::Upsert { row })) = exited else {
        panic!("expected the row again, got {exited:?}");
    };
    assert_eq!(row.recent_time_played, 90);
}

#[tokio::test]
async fn play_time_saved_during_a_game_reaches_the_instance_list() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut instances = client.stream(WatchInstances);
    let Some(Ok(MapChange::Snapshot { .. })) = instances.next().await else {
        panic!("the list opens with every row");
    };

    crate::state::instances::commands::add_instance_recent_playtime(
        "mine",
        60,
        &engine.pool,
    )
    .await
    .unwrap();
    engine.events.send(Event::PlayTimeChanged {
        instance_id: "mine".into(),
    });
    let Some(Ok(MapChange::Upsert { row })) = instances.next().await else {
        panic!("the saved play time changes the row");
    };
    assert_eq!(row.recent_time_played, 60);
}

#[tokio::test]
async fn an_upload_arrives_in_chunks_and_reads_back() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine"]).await;
    let upload = client
        .call(OpenInstanceUpload {
            instance_id: "mine".into(),
            scope: UploadScope::Files,
        })
        .await
        .unwrap();
    let chunk = |offset: u64, bytes: &[u8]| AddInstanceUploadChunk {
        instance_id: "mine".into(),
        upload_id: upload.upload_id.clone(),
        path: "config/notes.txt".into(),
        offset,
        bytes: Uint8Array(bytes.to_vec()),
    };

    client.call(chunk(0, b"stale")).await.unwrap();
    // Offset 0 starts the file over, as a retried upload does.
    client.call(chunk(0, b"hello ")).await.unwrap();
    let skipped = client.call(chunk(100, b"!")).await;
    assert_eq!(failed(skipped), "WrongOffset");
    client.call(chunk(6, b"world")).await.unwrap();
    client
        .call(FinalizeInstanceUpload {
            instance_id: "mine".into(),
            upload_id: upload.upload_id.clone(),
        })
        .await
        .unwrap();

    let read: Vec<u8> = client
        .stream(ReadInstanceFile {
            instance_id: "mine".into(),
            path: "config/notes.txt".into(),
        })
        .flat_map(|chunk| futures::stream::iter(chunk.unwrap().0))
        .collect()
        .await;
    assert_eq!(read, b"hello world");
}

/// More events than a subscriber holds, sent without yielding, so one that waits falls behind.
fn flood(engine: &Engine) {
    for n in 0..5000 {
        engine.events.send(Event::Warning(WarningPayload {
            message: n.to_string(),
        }));
    }
}

#[tokio::test]
async fn a_lagging_snapshot_stream_sends_its_list_again() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let mut bars = client.stream(WatchLoadingBars);
    assert!(bars.next().await.unwrap().unwrap().is_empty());

    flood(&engine);
    // A warning changes no loading bar, so only having missed some sends the list again.
    let again = tokio::time::timeout(Duration::from_secs(10), bars.next())
        .await
        .expect("a fresh list after falling behind");
    assert!(again.unwrap().unwrap().is_empty());
}

#[tokio::test]
async fn a_lagging_change_stream_ends_with_lagged() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let mut warnings = client.stream(WatchWarnings);
    // The first poll sends the request; a call answered after it means the stream subscribed.
    assert!(futures::poll!(warnings.next()).is_pending());
    client.call(GetInstances { ids: vec![] }).await.unwrap();

    flood(&engine);
    let ended = tokio::time::timeout(Duration::from_secs(10), warnings.next())
        .await
        .expect("an answer after falling behind");
    assert!(
        matches!(ended, Some(Err(RpcError::Failure(EngineError::Lagged(_))))),
        "{ended:?}"
    );
    assert!(warnings.next().await.is_none());
}

#[test]
fn a_pending_member_crosses_as_the_contract_names_it() {
    use crate::instance::{
        SharedInstanceJoinType, SharedInstanceUser,
        SharedInstanceUsers as Users,
    };

    let users = Users {
        user_ids: vec!["bob".into()],
        users: vec![SharedInstanceUser {
            id: "bob".into(),
            joined_at: None,
            join_type: SharedInstanceJoinType::Invite,
            last_played: None,
        }],
        tokens: 0,
    };
    let wire: SharedInstanceUsers = super::shared::to_wire(&users).unwrap();
    assert_eq!(wire.users[0].joined_at, None);
}
