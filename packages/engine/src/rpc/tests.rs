mod content;
mod files;
mod instances;
mod java_processes;
mod logs;
mod sharing;
mod workflows;
mod worlds;

use std::collections::HashMap;
use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use shared::Side;

use futures::StreamExt;
use rsfx::rpc::{
    RpcClient, RpcContext, RpcError, RpcSerialization, RpcServer, serve_socket,
};
use rsfx::schema::Uint8Array;
use rsfx::socket::Socket;

use super::engine_rpcs::{
    AddInstanceUploadChunk, FinalizeInstanceUpload, GetInstance,
    OpenInstanceUpload, ReadInstanceFile, WatchInstances, WriteInstanceFile,
};
use super::{EngineError, EngineRpcs};
use crate::Engine;
use crate::access::{Access, BoxFuture, Caller};
use crate::state::tests::{add_instance, add_server, config, engine};

rsfx::import!({
    Forbidden, SessionEnded, SharedInstanceUsers, UploadScope
} from "@amberite/contracts/engine");

/// Modrinth's API and CDN on a free local port. A path answers what [`answer`](Self::answer) last
/// set for it, a file it was not told about is on no version, and any other path an empty list.
#[derive(Clone, Default)]
pub(crate) struct FakeModrinth(
    Arc<std::sync::Mutex<HashMap<String, (u16, Vec<u8>)>>>,
    Arc<std::sync::Mutex<HashMap<String, Arc<tokio::sync::Semaphore>>>>,
);

impl FakeModrinth {
    pub(crate) fn answer(&self, path: &str, status: u16, body: impl ToString) {
        self.answer_bytes(path, status, body.to_string().into_bytes());
    }

    fn answer_bytes(&self, path: &str, status: u16, body: Vec<u8>) {
        self.0
            .lock()
            .unwrap()
            .insert(path.to_owned(), (status, body));
    }

    /// Keeps the answers of `path` back until the semaphore it returns is closed.
    fn hold(&self, path: &str) -> Arc<tokio::sync::Semaphore> {
        let held = Arc::new(tokio::sync::Semaphore::new(0));
        self.1
            .lock()
            .unwrap()
            .insert(path.to_owned(), Arc::clone(&held));
        held
    }

    /// Starts answering, and returns the API's URL for `EngineConfig::modrinth_api`.
    pub(crate) async fn serve(&self) -> String {
        use tokio::io::{
            AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader,
        };

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v2/", listener.local_addr().unwrap());
        let fake = self.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let fake = fake.clone();
                tokio::spawn(async move {
                    let mut stream = BufReader::new(stream);
                    let mut request = String::new();
                    stream.read_line(&mut request).await.unwrap();
                    let mut length = 0;
                    loop {
                        let mut header = String::new();
                        stream.read_line(&mut header).await.unwrap();
                        if header.trim().is_empty() {
                            break;
                        }
                        if let Some((name, value)) = header.split_once(':')
                            && name.eq_ignore_ascii_case("content-length")
                        {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    stream.read_exact(&mut vec![0; length]).await.unwrap();
                    let target = request.split(' ').nth(1).unwrap_or_default();
                    let path = target.split('?').next().unwrap_or_default();
                    let held = fake.1.lock().unwrap().get(path).cloned();
                    if let Some(held) = held {
                        let _ = held.acquire().await;
                    }
                    let (status, body) = fake
                        .0
                        .lock()
                        .unwrap()
                        .get(path)
                        .cloned()
                        .unwrap_or_else(|| {
                            let files = path.starts_with("/v2/version_files");
                            let nothing = if files { "{}" } else { "[]" };
                            (200, nothing.into())
                        });
                    let head = format!(
                        "HTTP/1.1 {status} X
content-type: application/json
content-length: {}
connection: close

",
                        body.len()
                    );
                    let stream = stream.get_mut();
                    stream.write_all(head.as_bytes()).await.unwrap();
                    stream.write_all(&body).await.unwrap();
                });
            }
        });
        url
    }
}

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
    let engine = engine_with_mine(config(dir.to_path_buf()).await, side).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    (engine, client)
}

/// The engine of the program `side`'s instances are on, with the instance `mine` of that side.
async fn engine_with_mine(
    mut config: crate::EngineConfig,
    side: Side,
) -> Arc<Engine> {
    config.host = match side {
        Side::Client => crate::Host::App,
        Side::Server => crate::Host::Core,
    };
    let engine = Engine::new(config).await.unwrap();
    match side {
        Side::Client => add_instance(&engine, "mine", "mine").await,
        Side::Server => add_server(&engine, "mine", "mine", 25565).await,
    }
    engine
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

/// The first whole list `watch` sends that passes `done`.
async fn list_until<T>(
    watch: &mut (impl futures::Stream<Item = Result<Vec<T>, impl Debug>> + Unpin),
    done: impl Fn(&[T]) -> bool,
) -> Vec<T> {
    let wait = async {
        loop {
            let rows = watch.next().await.expect("the list ended").unwrap();
            if done(&rows) {
                return rows;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(30), wait)
        .await
        .expect("the list reached the state in time")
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
    let rows = instances.next().await.unwrap().unwrap();
    let ids: Vec<_> = rows.iter().map(|instance| &instance.id).collect();
    assert_eq!(ids, ["mine"]);
    crate::api::instance::remove(&engine, "theirs")
        .await
        .unwrap();
    crate::api::instance::remove(&engine, "mine").await.unwrap();
    list_until(&mut instances, |rows| {
        assert!(rows.iter().all(|instance| instance.id == "mine"));
        rows.is_empty()
    })
    .await;

    let refused = client
        .call(GetInstance {
            id: "theirs".into(),
        })
        .await;
    assert_eq!(failed(refused), "Forbidden");
}

#[tokio::test]
async fn an_instance_whose_files_stay_keeps_its_page_until_they_are_gone() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut instances = client.stream(WatchInstances);
    let rows = instances.next().await.unwrap().unwrap();
    // A file in the folder's place cannot be removed as one.
    let folder = engine.directories.instances_dir().join(&rows[0].path);
    std::fs::remove_dir_all(&folder).ok();
    std::fs::write(&folder, "").unwrap();

    crate::api::instance::remove(&engine, "mine")
        .await
        .unwrap_err();
    let rows = client.stream(WatchInstances).next().await.unwrap().unwrap();
    assert_eq!(rows[0].id, "mine");

    std::fs::remove_file(&folder).unwrap();
    crate::api::instance::remove(&engine, "mine").await.unwrap();
    list_until(&mut instances, |rows| rows.is_empty()).await;
}

#[tokio::test]
async fn the_instance_list_shows_a_game_s_play_time_once_it_exits() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut instances = client.stream(WatchInstances);
    let rows = instances.next().await.unwrap().unwrap();
    assert_eq!(rows[0].recent_time_played, 0);

    engine
        .process_manager
        .record_exit("mine", uuid::Uuid::new_v4(), 90)
        .await;
    list_until(&mut instances, |rows| rows[0].recent_time_played == 90).await;
}

#[tokio::test]
async fn play_time_saved_during_a_game_reaches_the_instance_list() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), Side::Client).await;
    let mut instances = client.stream(WatchInstances);
    instances.next().await.unwrap().unwrap();

    ::instances::commands::add_instance_recent_playtime(
        "mine",
        60,
        &engine.pool,
    )
    .await
    .unwrap();
    ::instances::changes::play(engine.pool());
    list_until(&mut instances, |rows| rows[0].recent_time_played == 60).await;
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

#[tokio::test]
async fn an_empty_file_reads_back_empty() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine"]).await;
    for path in ["servers.dat", "config/empty.txt"] {
        client
            .call(WriteInstanceFile {
                instance_id: "mine".into(),
                path: path.into(),
                create_only: true,
                bytes: Uint8Array(Vec::new()),
            })
            .await
            .unwrap();
        let read: Vec<_> = client
            .stream(ReadInstanceFile {
                instance_id: "mine".into(),
                path: path.into(),
            })
            .collect()
            .await;
        assert!(read.iter().all(Result::is_ok), "{path}: {read:?}");
    }
}

/// Link `link` to the file `target`, as an App links its synced game settings.
fn link_file(target: &std::path::Path, link: &std::path::Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(target, link).unwrap();
}

#[tokio::test]
async fn a_played_instance_reads_its_synced_settings_and_no_other_link() {
    let dir = tempfile::tempdir().unwrap();
    for side in [Side::Client, Side::Server] {
        let dir = dir.path().join(format!("{side:?}"));
        let (engine, client) = host(&dir, side).await;
        let synced = engine.directories.synced_options_dir();
        std::fs::create_dir_all(&synced).unwrap();
        std::fs::create_dir_all(mine(&dir)).unwrap();
        std::fs::write(synced.join("options.txt"), b"fov:1").unwrap();
        std::fs::write(synced.join("command_history.txt"), b"").unwrap();
        std::fs::write(dir.join("elsewhere.txt"), b"secret").unwrap();
        for name in ["options.txt", "command_history.txt"] {
            link_file(&synced.join(name), &mine(&dir).join(name));
        }
        link_file(
            &dir.join("elsewhere.txt"),
            &mine(&dir).join("elsewhere.txt"),
        );

        let read = async |path: &str| {
            let chunks: Vec<_> = client
                .stream(ReadInstanceFile {
                    instance_id: "mine".into(),
                    path: path.into(),
                })
                .collect()
                .await;
            chunks
                .into_iter()
                .map(|chunk| chunk.map(|bytes| bytes.0))
                .collect::<Result<Vec<_>, _>>()
                .map(|chunks| chunks.concat())
        };
        let refused = |result| failed::<Vec<u8>, _>(result) == "LinkRefused";
        if side == Side::Client {
            assert_eq!(read("options.txt").await.unwrap(), b"fov:1");
            assert_eq!(read("command_history.txt").await.unwrap(), b"");
        } else {
            assert!(refused(read("options.txt").await));
        }
        assert!(refused(read("elsewhere.txt").await), "{side:?}");
    }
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
            username: "bob".into(),
            display_name: Some("Bob".into()),
            avatar_url: None,
            joined_at: None,
            join_type: SharedInstanceJoinType::Invite,
            last_played: None,
        }],
        tokens: 0,
    };
    let wire: SharedInstanceUsers = super::shared::to_wire(&users).unwrap();
    assert_eq!(wire.users[0].joined_at, None);
    assert_eq!(wire.users[0].display_name.as_deref(), Some("Bob"));
}
