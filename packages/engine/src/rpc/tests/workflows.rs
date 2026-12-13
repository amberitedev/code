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

rsfx::import!({
    CreateInstance, InstallPhaseId, ModLoader, WorkflowRun, WorkflowStatus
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

async fn exists(engine: &Engine, id: &str) -> bool {
    instance_rows::get_instance_by_id(id, &engine.pool)
        .await
        .unwrap()
        .is_some()
}

/// The App that `closing_the_app_mid_install_continues_it_on_restart` kills. Does nothing unless
/// that test starts it.
#[test]
fn killed_mid_install() {
    let Ok(dir) = std::env::var("AMBERITE_WORKFLOW_RESTART_DIR") else {
        return;
    };
    // As the hosts do, so the install's downloads can run.
    crate::install_crypto_provider();
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let engine = engine(dir.into()).await;
        let client = serve(Arc::clone(&engine), Arc::new(Host));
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

    let engine = engine(dir.path().to_path_buf()).await;
    assert!(
        exists(&engine, "local:restart").await,
        "nothing was rolled back"
    );
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    // The run is back, past the step that made the instance.
    let rows = watch_until(&client, |rows| !rows.is_empty()).await;
    let run = rows.values().next().unwrap();
    assert_eq!(run.instance_id.as_deref(), Some("local:restart"));
    assert_eq!(run.title, "Fresh");

    // Cancelling it now undoes it, mid-download or not.
    let execution_id = run.execution_id.clone();
    client.call(CancelWorkflow { execution_id }).await.unwrap();
    watch_until(&client, BTreeMap::is_empty).await;
    assert!(
        !exists(&engine, "local:restart").await,
        "the instance was deleted"
    );
}

#[tokio::test]
async fn a_failed_step_waits_for_a_resume_or_a_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let payload = create("local:broken", Some("missing.png"));
    let execution_id =
        client.call(CreateInstanceDiscard(payload)).await.unwrap();

    let failed_run = |rows: &BTreeMap<String, WorkflowRun>| {
        rows.get(&execution_id).is_some_and(|row| {
            matches!(&row.status, WorkflowStatus::Failed { error }
                if error.phase == InstallPhaseId::PreparingInstance)
        })
    };
    watch_until(&client, failed_run).await;
    // Resuming runs the failed step again, which fails the same way.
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
    watch_until(&client, |rows| !rows.contains_key(&execution_id)).await;
    assert!(!exists(&engine, "local:broken").await);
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
