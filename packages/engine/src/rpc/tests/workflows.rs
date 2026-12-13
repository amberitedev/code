use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt;
use rsfx::MapChange;
use rsfx::rpc::RpcClient;
use rsfx::workflow::WorkflowRun as LiveRun;

use super::super::engine_rpcs::{
    CancelWorkflow, CreateInstanceDiscard, CreateInstanceResume, WatchWorkflows,
};
use super::{Ended, Host, failed, serve};
use crate::Engine;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::tests::engine;
use crate::workflows::stub::{self, Install};

rsfx::import!({
    CreateInstance, EngineFailureKind, InstallFailed, InstallPhaseId, ModLoader,
    WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

fn create(instance_id: &str, icon_path: Option<&str>) -> CreateInstance {
    CreateInstance {
        instance_id: instance_id.into(),
        name: "Fresh".into(),
        game_version: "1.20.1".into(),
        loader: ModLoader::Vanilla,
        loader_version: None,
        icon_path: icon_path.map(Into::into),
        icon_config: None,
    }
}

/// Waits until rsfx's runs pass `done`.
async fn until(
    engine: &Engine,
    done: impl Fn(&BTreeMap<String, LiveRun>) -> bool,
) {
    let mut changes = engine.workflows.engine.runs().changes();
    let wait = async {
        while let Some(runs) = changes.next().await {
            if done(&runs) {
                return;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(30), wait)
        .await
        .expect("the runs reached the state in time");
}

/// Folds `WatchWorkflows` until its rows pass `done`.
async fn watch_until(
    client: &RpcClient<crate::EngineRpcs>,
    done: impl Fn(&BTreeMap<String, WorkflowRun>) -> bool,
) -> BTreeMap<String, WorkflowRun> {
    let mut changes = client.stream(WatchWorkflows {});
    let mut rows = BTreeMap::new();
    let wait = async {
        while let Some(change) = changes.next().await {
            match change.unwrap() {
                MapChange::Snapshot { rows: all } => {
                    rows = all
                        .into_iter()
                        .map(|row: WorkflowRun| (row.execution_id.clone(), row))
                        .collect();
                }
                MapChange::Upsert { row } => {
                    rows.insert(row.execution_id.clone(), row);
                }
                MapChange::Remove { id } => {
                    rows.remove(&id);
                }
            }
            if done(&rows) {
                return;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(30), wait)
        .await
        .expect("the runs reached the state in time");
    rows
}

fn gone(execution_id: &str) -> impl Fn(&BTreeMap<String, WorkflowRun>) -> bool {
    move |rows| !rows.contains_key(execution_id)
}

fn failed_with(
    rows: &BTreeMap<String, WorkflowRun>,
    execution_id: &str,
) -> Option<InstallFailed> {
    match &rows.get(execution_id)?.status {
        WorkflowStatus::Failed { error } => Some(error.clone()),
        WorkflowStatus::Running {} => None,
    }
}

async fn exists(engine: &Engine, id: &str) -> bool {
    instance_rows::get_instance_by_id(id, &engine.pool)
        .await
        .unwrap()
        .is_some()
}

/// The instance folders, by name.
fn folders(engine: &Engine) -> Vec<String> {
    let dir = engine.directories.instances_dir();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<_> = entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The App that `closing_the_app_mid_install_continues_it_on_restart` kills. Does nothing unless
/// that test starts it.
#[test]
fn killed_mid_install() {
    let Ok(dir) = std::env::var("AMBERITE_WORKFLOW_RESTART_DIR") else {
        return;
    };
    crate::install_crypto_provider();
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let engine = engine(dir.into()).await;
        let client = serve(Arc::clone(&engine), Arc::new(Host));
        stub::installs("local:restart", [Install::Hang]);
        client
            .call(CreateInstanceDiscard(create("local:restart", None)))
            .await
            .unwrap();
        until(&engine, |runs| {
            runs.values().any(|run| run.activities == ["install"])
        })
        .await;
        println!("INSTALLING");
        std::future::pending::<()>().await;
    });
}

#[tokio::test]
async fn closing_the_app_mid_install_continues_it_on_restart() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "rpc::tests::workflows::killed_mid_install",
            "--exact",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("AMBERITE_WORKFLOW_RESTART_DIR", dir.path())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = BufReader::new(child.stdout.take().unwrap());
    let installing = tokio::task::spawn_blocking(move || {
        stdout
            .lines()
            .any(|line| line.is_ok_and(|line| line.contains("INSTALLING")))
    });
    assert!(
        installing.await.unwrap(),
        "the child reached the install step"
    );
    // Killed, as a closed App is: nothing in it runs after this, its rollback included.
    child.kill().unwrap();
    child.wait().unwrap();

    stub::installs("local:restart", [Install::Hang]);
    let engine = engine(dir.path().to_path_buf()).await;
    // The run is back in its install step, and the instance was neither rolled back nor made again.
    until(&engine, |runs| {
        runs.values().any(|run| run.activities == ["install"])
    })
    .await;
    assert!(exists(&engine, "local:restart").await);
    assert_eq!(folders(&engine), ["Fresh"]);
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let rows = watch_until(&client, |rows| !rows.is_empty()).await;
    let run = rows.values().next().unwrap();
    assert_eq!(run.instance_id.as_deref(), Some("local:restart"));
    assert_eq!(run.title, "Fresh");

    let execution_id = run.execution_id.clone();
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:restart").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_failed_install_keeps_the_instance_and_resume_runs_only_the_install()
{
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:flaky", [Install::Fail, Install::Succeed]);
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:flaky", None)))
        .await
        .unwrap();

    let rows =
        watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
            .await;
    let error = failed_with(&rows, &execution_id).unwrap();
    assert_eq!(error.kind, EngineFailureKind::Launcher);
    assert_eq!(error.phase, InstallPhaseId::DownloadingMinecraft);
    assert!(
        exists(&engine, "local:flaky").await,
        "a failure undoes nothing"
    );

    client
        .call(CreateInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(stub::left("local:flaky"), 0);
    assert!(exists(&engine, "local:flaky").await);
    assert_eq!(folders(&engine), ["Fresh"]);
}

#[tokio::test]
async fn a_failed_create_waits_for_a_resume_or_a_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let payload = create("local:broken", Some("missing.png"));
    let execution_id =
        client.call(CreateInstanceDiscard(payload)).await.unwrap();

    // Decoded, the error's cause is the step's error text, not the stored JSON.
    let failed_run = |rows: &BTreeMap<String, WorkflowRun>| {
        failed_with(rows, &execution_id).is_some_and(|error| {
            error.phase == InstallPhaseId::PreparingInstance
                && error.cause.0.is_string()
        })
    };
    watch_until(&client, failed_run).await;
    client
        .call(CreateInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, failed_run).await;

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:broken").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_cancel_mid_create_leaves_no_folder() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    // An icon server that never answers holds `create` after it made the folder.
    let icons = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let icon = format!("http://{}/icon.png", icons.local_addr().unwrap());
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:midway", Some(&icon))))
        .await
        .unwrap();
    let (_held, _) =
        tokio::time::timeout(Duration::from_secs(30), icons.accept())
            .await
            .expect("create fetched the icon")
            .unwrap();
    assert_eq!(folders(&engine), ["Fresh"]);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:midway").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_cancel_at_start_and_again_leaves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:twice", [Install::Hang]);
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:twice", None)))
        .await
        .unwrap();
    let cancel = || CancelWorkflow {
        execution_id: execution_id.clone(),
    };
    client.call(cancel()).await.unwrap();
    // A second cancel finds the run compensating, or finished.
    if let Err(error) = client.call(cancel()).await {
        assert_eq!(failed::<(), _>(Err(error)), "WorkflowRunNotFound");
    }
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:twice").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_finished_run_leaves_the_list() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:done", [Install::Succeed]);
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:done", None)))
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(exists(&engine, "local:done").await);
}

#[tokio::test]
async fn deleting_the_instance_cancels_its_install() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:deleted", [Install::Hang]);
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:deleted", None)))
        .await
        .unwrap();
    until(&engine, |runs| {
        runs.values().any(|run| run.activities == ["install"])
    })
    .await;

    crate::api::instance::remove(&engine, "local:deleted")
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:deleted").await);
    assert!(folders(&engine).is_empty());
}

/// Starts a run of `instance_id` that hangs in its install step.
async fn hanging(
    engine: &Engine,
    client: &RpcClient<crate::EngineRpcs>,
    instance_id: &str,
) -> String {
    stub::installs(instance_id, [Install::Hang]);
    let execution_id = client
        .call(CreateInstanceDiscard(create(instance_id, None)))
        .await
        .unwrap();
    until(engine, |runs| {
        runs.get(&execution_id)
            .is_some_and(|run| run.activities == ["install"])
    })
    .await;
    execution_id
}

#[tokio::test]
async fn a_cleanup_that_fails_twice_tries_again_and_completes_the_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let execution_id = hanging(&engine, &client, "local:locked").await;
    stub::fail_removals("local:locked", 2);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(stub::failing_removals("local:locked"), 0);
    assert!(!exists(&engine, "local:locked").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_cleanup_that_keeps_failing_waits_for_another_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let execution_id = hanging(&engine, &client, "local:stuck").await;
    // One more failure than the cleanup tries.
    stub::fail_removals("local:stuck", 4);
    let cancel = || CancelWorkflow {
        execution_id: execution_id.clone(),
    };

    client.call(cancel()).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    assert_eq!(stub::failing_removals("local:stuck"), 0);
    assert!(exists(&engine, "local:stuck").await);

    client.call(cancel()).await.unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:stuck").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn the_workflow_calls_fail_with_their_own_errors() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let host = serve(Arc::clone(&engine), Arc::new(Host));
    let unknown = CancelWorkflow {
        execution_id: "nope".into(),
    };
    assert_eq!(failed(host.call(unknown).await), "WorkflowRunNotFound");

    let ended = serve(Arc::clone(&engine), Arc::new(Ended));
    let start = CreateInstanceDiscard(create("local:ended", None));
    assert_eq!(failed(ended.call(start).await), "SessionEnded");
    let resume = CreateInstanceResume {
        execution_id: "nope".into(),
    };
    assert_eq!(failed(ended.call(resume).await), "SessionEnded");
    let watched = ended.stream(WatchWorkflows {}).next().await.unwrap();
    assert_eq!(failed(watched), "SessionEnded");
    let cancel = CancelWorkflow {
        execution_id: "nope".into(),
    };
    assert_eq!(failed(ended.call(cancel).await), "SessionEnded");
}
