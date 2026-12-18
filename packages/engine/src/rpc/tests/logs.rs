//! The log calls each fail with their own errors, for either kind.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use contracts::Side;
use futures::StreamExt;
use rsfx::rpc::RpcContext;

use super::super::EngineError;
use super::super::engine_rpcs::{
    ClearLiveLog, DeleteInstanceLog, GetInstanceLogOutput, ListInstanceLogs,
    WatchLiveLog,
};
use super::{Ended, client, failed, host, mine, serve};
use crate::Engine;
use crate::access::{Access, BoxFuture, Caller};
use crate::state::tests::{add_instance, config, engine};

rsfx::import!({ LiveLog, LogType } from "@amberite/contracts/engine");

fn output(filename: &str) -> GetInstanceLogOutput {
    GetInstanceLogOutput {
        instance_id: "mine".into(),
        log_type: LogType::InfoLog,
        filename: filename.into(),
    }
}

fn delete(filename: &str) -> DeleteInstanceLog {
    DeleteInstanceLog {
        instance_id: "mine".into(),
        log_type: LogType::InfoLog,
        filename: filename.into(),
    }
}

fn list(instance_id: &str) -> ListInstanceLogs {
    ListInstanceLogs {
        instance_id: instance_id.into(),
        without_output: None,
    }
}

#[tokio::test]
async fn access_fails_as_each_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    assert_eq!(failed(client.call(list("theirs")).await), "Forbidden");
    let clear = ClearLiveLog {
        instance_id: "theirs".into(),
    };
    assert_eq!(failed(client.call(clear).await), "Forbidden");
    let mut watch = client.stream(WatchLiveLog {
        instance_id: "theirs".into(),
    });
    assert_eq!(failed(watch.next().await.unwrap()), "Forbidden");

    let (_, host) = host(&dir.path().join("host"), Side::Client).await;
    assert_eq!(failed(host.call(list("ghost")).await), "InstanceNotFound");
    let mut watch = host.stream(WatchLiveLog {
        instance_id: "ghost".into(),
    });
    assert_eq!(failed(watch.next().await.unwrap()), "InstanceNotFound");

    let ended = serve(
        engine(dir.path().join("ended")).await,
        std::sync::Arc::new(Ended),
    );
    assert_eq!(failed(ended.call(list("mine")).await), "SessionEnded");
}

/// A screen opened after the game started reads its recent lines first, then each new one.
#[tokio::test]
async fn a_late_reader_gets_the_recent_lines_then_the_new_ones() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, host) = host(dir.path(), Side::Client).await;
    engine
        .process_manager
        .print(
            &engine,
            "mine",
            b"one
two
",
        )
        .await;

    let mut watch = host.stream(WatchLiveLog {
        instance_id: "mine".into(),
    });
    let recent = watch.next().await.unwrap().unwrap();
    assert!(
        matches!(&recent, LiveLog::Buffered { output } if output == "one
two"),
        "{recent:?}"
    );
    engine
        .process_manager
        .print(
            &engine, "mine", b"three
",
        )
        .await;
    let new = watch.next().await.unwrap().unwrap();
    assert!(
        matches!(&new, LiveLog::Legacy { message } if message == "three"),
        "{new:?}"
    );
}

/// Lets the host in, and has the game print "between" while the first call is let in: after a
/// watch subscribed, before it read the buffer.
struct PrintsOnce {
    engine: Arc<Engine>,
    printed: AtomicBool,
}

impl Access for PrintsOnce {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async move {
            if !self.printed.swap(true, Ordering::SeqCst) {
                self.engine
                    .process_manager
                    .print(
                        &self.engine,
                        "mine",
                        b"between
",
                    )
                    .await;
            }
            Ok(Caller::Local)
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

/// A line printed while a reader opens is in the buffer it reads, and does not stream again.
#[tokio::test]
async fn a_line_printed_while_a_reader_opens_arrives_once() {
    let dir = tempfile::tempdir().unwrap();
    let engine = Engine::new(config(dir.path().to_path_buf()).await)
        .await
        .unwrap();
    add_instance(&engine, "mine", "mine").await;
    let host = serve(
        Arc::clone(&engine),
        Arc::new(PrintsOnce {
            engine: Arc::clone(&engine),
            printed: AtomicBool::new(false),
        }),
    );

    let mut watch = host.stream(WatchLiveLog {
        instance_id: "mine".into(),
    });
    let recent = watch.next().await.unwrap().unwrap();
    assert!(
        matches!(&recent, LiveLog::Buffered { output } if output == "between"),
        "{recent:?}"
    );
    engine
        .process_manager
        .print(
            &engine, "mine", b"after
",
        )
        .await;
    let new = watch.next().await.unwrap().unwrap();
    assert!(
        matches!(&new, LiveLog::Legacy { message } if message == "after"),
        "{new:?}"
    );
}

#[tokio::test]
async fn a_log_is_read_and_deleted_by_its_name() {
    for side in [Side::Client, Side::Server] {
        let dir = tempfile::tempdir().unwrap();
        let (_, client) = host(dir.path(), side).await;
        let logs = mine(dir.path()).join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("latest.log"), "hello\n").unwrap();

        assert_eq!(client.call(output("latest.log")).await.unwrap(), "hello\n");
        for name in ["../latest.log", "a/b.log", "..", "notes.exe"] {
            assert_eq!(
                failed(client.call(output(name)).await),
                "InvalidLogName"
            );
        }
        assert_eq!(
            failed(client.call(output("missing.log")).await),
            "LogNotFound"
        );

        assert_eq!(
            failed(client.call(delete("../latest.log")).await),
            "InvalidLogName"
        );
        assert_eq!(
            failed(client.call(delete("missing.log")).await),
            "LogNotFound"
        );
        client.call(delete("latest.log")).await.unwrap();
        assert_eq!(
            failed(client.call(delete("latest.log")).await),
            "LogNotFound"
        );
    }
}

/// Windows refuses to delete a file another program has open.
#[cfg(windows)]
#[tokio::test]
async fn a_log_the_game_holds_is_in_use() {
    use std::os::windows::fs::OpenOptionsExt;

    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let logs = mine(dir.path()).join("logs");
    std::fs::create_dir_all(&logs).unwrap();
    let game = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .share_mode(0)
        .open(logs.join("latest.log"))
        .unwrap();

    assert_eq!(failed(client.call(delete("latest.log")).await), "LogInUse");
    drop(game);
    client.call(delete("latest.log")).await.unwrap();
}
