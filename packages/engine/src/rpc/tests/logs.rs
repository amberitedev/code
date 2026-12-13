//! The log calls each fail with their own errors, for either kind.

use contracts::Side;
use futures::StreamExt;

use super::super::engine_rpcs::{
    ClearLiveLog, DeleteInstanceLog, GetInstanceLogOutput, ListInstanceLogs,
    WatchLiveLog,
};
use super::{Ended, client, failed, host, mine, serve};
use crate::state::tests::engine;

rsfx::import!({ LogType } from "@amberite/contracts/engine");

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
