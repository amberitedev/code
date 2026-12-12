//! The Files tab's calls each fail with their own errors, whichever kind answers them.

use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use contracts::Side;
use futures::StreamExt;
use rsfx::rpc::{RpcClient, RpcContext, RpcError};
use rsfx::schema::Uint8Array;

use super::super::engine_rpcs::{
    CreateInstanceDirectory, DeleteInstanceFile, ExtractInstanceZip,
    ListInstanceFiles, ListInstances, StatInstanceFile, WatchWarnings,
    WriteInstanceFile, ZipInstanceFiles,
};
use super::super::{EngineError, EngineRpcs};
use super::{Host, client, serve};
use crate::Engine;
use crate::access::{Access, BoxFuture, Caller};
use crate::event::{Event, WarningPayload};
use crate::state::tests::{add_instance, config, link_dir};

rsfx::import!({ InstanceZipRequest, SessionEnded } from "@amberite/contracts/engine");

/// The tag of the typed error a call failed with.
fn failed<T: Debug, E: serde::Serialize + Debug>(
    result: Result<T, RpcError<E>>,
) -> String {
    match result {
        Err(RpcError::Failure(error)) => serde_json::to_value(&error).unwrap()
            ["_tag"]
            .as_str()
            .unwrap()
            .to_owned(),
        other => panic!("expected a typed error, got {other:?}"),
    }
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

fn write(path: &str, create_only: bool) -> WriteInstanceFile {
    WriteInstanceFile {
        instance_id: "mine".into(),
        path: path.into(),
        create_only,
        bytes: Uint8Array(b"hi".to_vec()),
    }
}

fn list(path: &str) -> ListInstanceFiles {
    ListInstanceFiles {
        instance_id: "mine".into(),
        path: path.into(),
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

#[tokio::test]
async fn access_fails_as_each_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let theirs = ListInstanceFiles {
        instance_id: "theirs".into(),
        path: "/".into(),
    };
    assert_eq!(failed(client.call(theirs).await), "Forbidden");

    let (_, host) = host(&dir.path().join("host"), Side::Client).await;
    let ghost = ListInstanceFiles {
        instance_id: "ghost".into(),
        path: "/".into(),
    };
    assert_eq!(failed(host.call(ghost).await), "InstanceNotFound");

    let engine = crate::state::tests::engine(dir.path().join("ended")).await;
    let ended = serve(engine, Arc::new(Ended));
    assert_eq!(failed(ended.call(list("/")).await), "SessionEnded");
}

#[tokio::test]
async fn a_path_fails_as_the_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    client.call(write("notes.txt", true)).await.unwrap();

    assert_eq!(failed(client.call(list("../up")).await), "InvalidPath");
    let missing = StatInstanceFile {
        instance_id: "mine".into(),
        path: "missing.txt".into(),
    };
    assert_eq!(failed(client.call(missing).await), "FileNotFound");

    assert_eq!(
        failed(client.call(write("notes.txt", true)).await),
        "FileExists"
    );

    client.call(write("config/a.txt", false)).await.unwrap();
    let delete = DeleteInstanceFile {
        instance_id: "mine".into(),
        path: "config".into(),
        recursive: false,
    };
    assert_eq!(failed(client.call(delete).await), "FolderNotEmpty");
}

#[tokio::test]
async fn a_player_instance_keeps_its_content_and_links() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let mods = CreateInstanceDirectory {
        instance_id: "mine".into(),
        path: "mods/extra".into(),
    };
    assert_eq!(failed(client.call(mods).await), "ManagedByContent");

    let outside = dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let folder = mine(dir.path());
    std::fs::create_dir_all(&folder).unwrap();
    link_dir(&outside, &folder.join("linked"));
    assert_eq!(
        failed(client.call(write("linked/a.txt", false)).await),
        "LinkRefused"
    );
}

#[tokio::test]
async fn each_kind_answers_for_its_own_instances() {
    let dir = tempfile::tempdir().unwrap();
    let (_, player) = host(&dir.path().join("app"), Side::Client).await;
    let (_, server) = host(&dir.path().join("core"), Side::Server).await;

    // A name Windows reserves is a file on a player's computer, never on a server.
    player.call(write("con.txt", false)).await.unwrap();
    assert_eq!(
        failed(server.call(write("con.txt", false)).await),
        "InvalidPath"
    );

    // A server keeps its own files from bulk changes.
    server
        .call(write("server.properties", false))
        .await
        .unwrap();
    server.call(write("notes.txt", false)).await.unwrap();
    let zip = |target: &str| ZipInstanceFiles {
        instance_id: "mine".into(),
        request: InstanceZipRequest::ManyPaths {
            parent: "/".into(),
            include: vec!["notes.txt".into()],
            target: target.into(),
        },
    };
    assert_eq!(
        failed(server.call(zip("server.properties")).await),
        "ServerOwnedFile"
    );
    player.call(write("notes.txt", false)).await.unwrap();
    player
        .call(write("server.properties", false))
        .await
        .unwrap();
    player.call(zip("server.properties")).await.unwrap();
}

#[tokio::test]
async fn a_zip_that_is_not_one_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    client.call(write("pack.zip", false)).await.unwrap();
    let extract = ExtractInstanceZip {
        instance_id: "mine".into(),
        path: "pack.zip".into(),
        target: None,
        override_conflicts: false,
        dry_run: false,
    };
    assert_eq!(failed(client.call(extract).await), "InvalidArchive");
}

#[tokio::test]
async fn a_defect_fails_only_its_own_call() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut warnings = client.stream(WatchWarnings);
    // The first poll sends the request; a call answered after it means the stream subscribed.
    assert!(futures::poll!(warnings.next()).is_pending());
    client.call(ListInstances).await.unwrap();

    // An instance folder that is a file is no state the engine expects.
    std::fs::create_dir_all(mine(dir.path()).parent().unwrap()).unwrap();
    std::fs::write(mine(dir.path()), b"").unwrap();
    let broken = client.call(list("/")).await;
    assert!(matches!(broken, Err(RpcError::Defect(_))), "{broken:?}");

    engine.events.send(Event::Warning(WarningPayload {
        message: "still here".into(),
    }));
    let next = tokio::time::timeout(Duration::from_secs(10), warnings.next())
        .await
        .expect("the stream outlives the defect");
    assert!(matches!(next, Some(Ok(_))), "{next:?}");
}
