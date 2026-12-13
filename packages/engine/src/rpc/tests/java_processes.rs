//! Java and the running games fail with their own errors.

use std::sync::Arc;

use contracts::Side;
use futures::StreamExt;
use rsfx::MapChange;

use super::super::engine_rpcs::{
    GetJavaVersions, GetSystemMemory, KillProcess, ListInstanceProcesses,
    SetJavaVersion, WatchProcesses,
};
use super::{Ended, client, failed, host, serve};
use crate::state::tests::engine;

rsfx::import!({ JavaVersion } from "@amberite/contracts/engine");

#[tokio::test]
async fn java_belongs_to_the_engines_owner() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine"]).await;
    assert_eq!(failed(client.call(GetJavaVersions).await), "Forbidden");
    assert_eq!(failed(client.call(GetSystemMemory).await), "Forbidden");
    let java = JavaVersion {
        parsed_version: 21,
        version: "21.0.1".into(),
        architecture: "x64".into(),
        path: "java".into(),
    };
    assert_eq!(
        failed(client.call(SetJavaVersion { java }).await),
        "Forbidden"
    );

    let ended = serve(engine(dir.path().join("ended")).await, Arc::new(Ended));
    assert_eq!(failed(ended.call(GetJavaVersions).await), "SessionEnded");

    let (_, owner) = host(&dir.path().join("host"), Side::Client).await;
    assert!(owner.call(GetSystemMemory).await.unwrap().0 > 0);
}

#[tokio::test]
async fn processes_fail_as_the_calls_declare() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let theirs = ListInstanceProcesses {
        instance_id: "theirs".into(),
    };
    assert_eq!(failed(client.call(theirs).await), "Forbidden");
    let running = client.stream(WatchProcesses).next().await.unwrap();
    assert_eq!(running.unwrap(), MapChange::Snapshot { rows: vec![] });

    let (_, owner) = host(&dir.path().join("host"), Side::Client).await;
    let ghost = ListInstanceProcesses {
        instance_id: "ghost".into(),
    };
    assert_eq!(failed(owner.call(ghost).await), "InstanceNotFound");

    let kill = |process_id: &str| KillProcess {
        process_id: process_id.into(),
    };
    assert_eq!(
        failed(owner.call(kill("not a uuid")).await),
        "InvalidProcessId"
    );
    // A game that already exited is not an error.
    owner
        .call(kill("2a0c5d3e-4e43-4a88-9a5a-0c3a6a3a1f10"))
        .await
        .unwrap();

    let ended = serve(engine(dir.path().join("ended")).await, Arc::new(Ended));
    let running = ended.stream(WatchProcesses).next().await.unwrap();
    assert_eq!(failed(running), "SessionEnded");
    assert_eq!(failed(ended.call(kill("x")).await), "SessionEnded");
}
