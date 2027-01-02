mod stopped;

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt;
use rsfx::rpc::RpcClient;
use rsfx::workflow::WorkflowRun as LiveRun;

use super::super::engine_rpcs::{
    ApplyShareDiscard, ApplyShareResume, BulkUpdateContentDiscard,
    BulkUpdateContentResume, CancelWorkflow, CopyInstanceDiscard,
    CreateInstanceDiscard, CreateInstanceResume, CreateModpackInstanceDiscard,
    CreateSharedInstanceDiscard, ImportInstanceDiscard,
    InstallExistingInstanceDiscard, InstallExistingInstanceResume,
    InstallPackToExistingInstanceDiscard, InstallPackToExistingInstanceResume,
    MoveInstanceFile, SyncContentFiles, WatchWarnings, WatchWorkflows,
    WriteInstanceFile,
};
use super::{Ended, FakeModrinth, Host, config, failed, serve};
use crate::Engine;
use crate::api::metadata::GameVersions;
use crate::api::pack::sandboxed_install::repair_server_pack;
use crate::saved::Freshness;
use crate::self_hosted::accounts::AccountEndpoints;
use crate::state::tests::{add_instance, add_server, engine};
use crate::state::{BackendSession, BackendSessionKind, EngineConfig};
use crate::workflows::stub::{self, Install};
use ::instances::{
    ContentSourceKind,
    adapters::sqlite::{content_rows, instance_rows},
};
use sharing::backend::fake::FakeBackend;

rsfx::import!({
    ApplyShare, BulkUpdateContent, ContentUpdate, CopyInstance, CreateInstance, CreateModpackInstance, CreateSharedInstance,
    EngineFailureKind, ImportInstance, ImportLauncherType,
    InstallExistingInstance, InstallFailed, InstallPackToExistingInstance,
    InstallPhaseId, ModLoader, PackLocation, ServerProjectLink, ShareVersion,
    WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");
rsfx::import!({
    BackendError, BackendRpcs, Forbidden as BackendForbidden, ForbiddenReason, NotFound as BackendNotFound, NotFoundResource
} from "@amberite/contracts/backend");
use backend_rpcs::{CreateVersion, GetShare};
rsfx::rpc::rpc_group!(struct Join { GetShare });
rsfx::rpc::rpc_group!(struct Owned { GetShare, CreateVersion });

fn create(instance_id: &str, icon_path: Option<&str>) -> CreateInstance {
    CreateInstance {
        instance_id: instance_id.into(),
        name: "Fresh".into(),
        game_version: "1.20.1".into(),
        loader: ModLoader::Vanilla,
        loader_version: None,
        icon_path: icon_path.map(Into::into),
        icon_config: None,
        link: None,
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

/// Watches `WatchWorkflows` until its rows pass `done`.
async fn watch_until(
    client: &RpcClient<crate::EngineRpcs>,
    done: impl Fn(&BTreeMap<String, WorkflowRun>) -> bool,
) -> BTreeMap<String, WorkflowRun> {
    watch_within(Duration::from_secs(30), client, done).await
}

/// [`watch_until`], which fails after `limit`.
async fn watch_within(
    limit: Duration,
    client: &RpcClient<crate::EngineRpcs>,
    done: impl Fn(&BTreeMap<String, WorkflowRun>) -> bool,
) -> BTreeMap<String, WorkflowRun> {
    let mut changes = client.stream(WatchWorkflows {});
    let mut rows = BTreeMap::new();
    let wait = async {
        while let Some(list) = changes.next().await {
            rows = list
                .unwrap()
                .into_iter()
                .map(|row: WorkflowRun| (row.execution_id.clone(), row))
                .collect();
            if done(&rows) {
                return;
            }
        }
    };
    let in_time = tokio::time::timeout(limit, wait).await;
    assert!(in_time.is_ok(), "the runs still wait: {rows:#?}");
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

/// Runs `test` as an App keeping everything in `dir`, and kills it once it prints `INSTALLING`.
async fn kill_mid_install(test: &str, dir: &std::path::Path) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            &format!("rpc::tests::workflows::{test}"),
            "--exact",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("AMBERITE_WORKFLOW_RESTART_DIR", dir)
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
}

#[tokio::test]
async fn closing_the_app_mid_install_continues_it_on_restart() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    kill_mid_install("killed_mid_install", dir.path()).await;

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

fn reinstall(run_id: &str, instance_id: &str) -> InstallExistingInstance {
    InstallExistingInstance {
        run_id: run_id.into(),
        instance_id: instance_id.into(),
        force: true,
    }
}

fn bulk_update(instance_id: &str) -> BulkUpdateContent {
    BulkUpdateContent {
        run_id: "bulk".into(),
        instance_id: instance_id.into(),
        updates: vec![ContentUpdate {
            project_path: "mods/old.jar".into(),
            version_id: "new".into(),
        }],
    }
}

/// The App that `a_queued_install_still_waits_after_a_restart` kills.
#[test]
fn killed_mid_update_with_one_queued() {
    let Ok(dir) = std::env::var("AMBERITE_WORKFLOW_RESTART_DIR") else {
        return;
    };
    crate::install_crypto_provider();
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let engine = engine(dir.into()).await;
        let client = serve(Arc::clone(&engine), Arc::new(Host));
        let id = "local:queued";
        add_instance(&engine, id, "queued").await;
        let mods = engine.directories.instances_dir().join("queued/mods");
        std::fs::create_dir_all(&mods).unwrap();
        std::fs::write(mods.join("old.jar"), "old").unwrap();
        // The plan, then the update.
        stub::installs(id, [Install::Succeed, Install::Hang]);
        client
            .call(BulkUpdateContentDiscard(bulk_update(id)))
            .await
            .unwrap();
        until(&engine, |runs| {
            runs.values().any(|run| run.activities == ["update"])
        })
        .await;
        client
            .call(InstallExistingInstanceDiscard(reinstall("second", id)))
            .await
            .unwrap();
        until(&engine, |runs| runs.len() == 2).await;
        println!("INSTALLING");
        std::future::pending::<()>().await;
    });
}

/// Gone first, it would be undone once the update before it fails and puts its backup back.
#[tokio::test]
async fn a_queued_install_still_waits_after_a_restart() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    kill_mid_install("killed_mid_update_with_one_queued", dir.path()).await;

    let id = "local:queued";
    stub::installs(id, [Install::Fail, Install::Succeed]);
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let rows = watch_until(&client, |rows| {
        rows.len() == 2 && rows.keys().all(|id| failed_with(rows, id).is_some())
    })
    .await;
    assert_eq!(stub::left(id), 1, "the queued install did not start");
    let run = |workflow| {
        let row = rows.values().find(|row| row.workflow == workflow);
        row.unwrap().execution_id.clone()
    };
    let (first, second) = (
        run(WorkflowName::BulkUpdateContent),
        run(WorkflowName::InstallExistingInstance),
    );

    client
        .call(CancelWorkflow {
            execution_id: first.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&first)).await;
    client
        .call(InstallExistingInstanceResume {
            execution_id: second.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&second)).await;
    assert_eq!(stub::left(id), 0);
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
async fn a_retry_and_a_cancel_of_a_create_leave_a_folder_someone_made() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let payload = create("local:theirs", Some("missing.png"));
    let execution_id =
        client.call(CreateInstanceDiscard(payload)).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    // While it waits, under the name it picked.
    let theirs = engine.directories.instances_dir().join("Fresh/mods/a.jar");
    std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
    std::fs::write(&theirs, "mine").unwrap();

    client
        .call(CreateInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, |rows| {
        failed_with(rows, &execution_id).is_some_and(|error| {
            error.cause.0.to_string().contains("already in use")
        })
    })
    .await;
    assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "mine");

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:theirs").await);
    assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "mine");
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
async fn a_finished_run_leaves_the_list_and_the_instance_installed() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:done", [Install::Succeed]);
    let execution_id = client
        .call(CreateInstanceDiscard(create("local:done", None)))
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    let done = ::instances::get_instance("local:done", &engine.pool)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        done.instance.install_stage,
        ::instances::InstanceInstallStage::Installed
    );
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

/// One that did not wait would find the instance, which the cancel deletes.
#[tokio::test]
async fn a_repair_waits_for_a_running_install() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let execution_id = hanging(&engine, &client, "local:repaired").await;

    let (repair, cancel) = tokio::join!(
        repair_server_pack(&engine, "local:repaired"),
        client.call(CancelWorkflow { execution_id }),
    );
    cancel.unwrap();
    let error = repair.unwrap_err().to_string();
    assert!(error.contains("unknown instance"), "{error}");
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

fn pack(instance_id: &str, path: &std::path::Path) -> CreateModpackInstance {
    CreateModpackInstance {
        instance_id: instance_id.into(),
        location: PackLocation::FromFile {
            path: path.to_string_lossy().into_owned(),
        },
        link: None,
    }
}

#[tokio::test]
async fn a_modpack_from_a_file_is_named_after_it_and_a_cancel_deletes_it() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:pack", [Install::Fail]);
    let file = dir.path().join("Cool Pack.mrpack");
    let execution_id = client
        .call(CreateModpackInstanceDiscard(pack("local:pack", &file)))
        .await
        .unwrap();

    let rows =
        watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
            .await;
    let error = failed_with(&rows, &execution_id).unwrap();
    assert_eq!(error.phase, InstallPhaseId::ResolvingPack);
    assert_eq!(rows[&execution_id].title, "Cool Pack");
    assert_eq!(folders(&engine), ["Cool Pack"]);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:pack").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_cancel_keeps_a_new_instance_that_someone_put_a_world_in() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let mut warnings = client.stream(WatchWarnings);
    // The first poll sends the request; a call answered after it means the stream subscribed.
    assert!(futures::poll!(warnings.next()).is_pending());
    let id = "local:mine";
    stub::installs(id, [Install::Fail]);
    let execution_id = client
        .call(CreateInstanceDiscard(create(id, None)))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let saves = engine.directories.instances_dir().join("Fresh/saves");
    for world in ["Mine", ".amberite-installing/New"] {
        std::fs::create_dir_all(saves.join(world)).unwrap();
        std::fs::write(saves.join(world).join("level.dat"), "x").unwrap();
    }

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(saves.join("Mine/level.dat").exists());
    assert_eq!(std::fs::read_dir(&saves).unwrap().count(), 1);
    assert_eq!(
        stage(&engine, id).await,
        ::instances::InstanceInstallStage::NotInstalled
    );
    let warning =
        tokio::time::timeout(Duration::from_secs(10), warnings.next())
            .await
            .expect("the user is told");
    assert!(warning.unwrap().unwrap().message.contains("Fresh"));
}

#[tokio::test]
async fn a_server_projects_instance_is_linked_as_it_is_made() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:vanilla", [Install::Succeed]);
    stub::installs("local:modded", [Install::Fail]);
    let vanilla = client
        .call(CreateInstanceDiscard(CreateInstance {
            link: Some(ServerProjectLink::ServerProject {
                project_id: "server".into(),
            }),
            ..create("local:vanilla", None)
        }))
        .await
        .unwrap();
    let modded = client
        .call(CreateModpackInstanceDiscard(CreateModpackInstance {
            link: Some(ServerProjectLink::ServerProjectModpack {
                server_project_id: "server".into(),
                content_project_id: "pack".into(),
                content_version_id: "v1".into(),
            }),
            ..pack("local:modded", &dir.path().join("Server.mrpack"))
        }))
        .await
        .unwrap();
    watch_until(&client, |rows| {
        !rows.contains_key(&vanilla) && failed_with(rows, &modded).is_some()
    })
    .await;

    let link = async |id| {
        ::instances::get_instance(id, &engine.pool)
            .await
            .unwrap()
            .unwrap()
            .link
    };
    assert!(matches!(
        link("local:vanilla").await,
        ::instances::InstanceLink::ServerProject { project_id } if project_id == "server"
    ));
    assert!(matches!(
        link("local:modded").await,
        ::instances::InstanceLink::ServerProjectModpack { content_version_id, .. }
            if content_version_id == "v1"
    ));
}

/// A backend with the share `share`, whose latest version is vanilla 1.20.1 with no content.
/// It answers enough to join the share and then update to it; an unused answer is harmless.
async fn share_backend() -> String {
    let fake = FakeBackend::default();
    for _ in 0..4 {
        fake.share::<GetShare>(3, "1.20.1", "vanilla");
    }
    let server = fake
        .server::<Join>()
        .handle(fake.handler::<GetShare>())
        .build()
        .unwrap();
    fake.serve(server).await
}

/// An App engine signed in to the backend at `url`, as someone the share is not from.
async fn signed_in(dir: &std::path::Path, url: &str) -> Arc<Engine> {
    let mut config = config(dir.to_path_buf()).await;
    config.accounts = Some(AccountEndpoints::new(url).unwrap());
    let engine = Engine::new(config).await.unwrap();
    engine.sessions.set_backend_session(Some(BackendSession {
        base_url: url.parse().unwrap(),
        bearer: "token".into(),
        kind: BackendSessionKind::User {
            user_id: "friend".into(),
        },
    }));
    engine
}

fn join(instance_id: &str) -> CreateSharedInstance {
    CreateSharedInstance {
        instance_id: instance_id.into(),
        shared_instance_id: "share".into(),
        version: None,
        name: "Friends".into(),
        manager_id: None,
        server_manager_name: None,
        server_manager_icon_url: None,
        instance_icon_url: None,
        instance_icon_config: None,
    }
}

#[tokio::test]
async fn a_shared_instance_is_attached_to_its_share_and_a_cancel_deletes_it() {
    let dir = tempfile::tempdir().unwrap();
    let engine = signed_in(dir.path(), &share_backend().await).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:joined", [Install::Fail]);
    let execution_id = client
        .call(CreateSharedInstanceDiscard(join("local:joined")))
        .await
        .unwrap();

    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let metadata = ::instances::get_instance("local:joined", &engine.pool)
        .await
        .unwrap()
        .expect("a failed install keeps the instance");
    assert_eq!(metadata.shared_instance.unwrap().id, "share");
    assert_eq!(folders(&engine), ["Friends"]);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:joined").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_share_that_is_gone_or_not_as_it_was_shown_makes_nothing() {
    let fake = FakeBackend::default();
    fake.fail::<GetShare>(BackendError::NotFound(BackendNotFound {
        resource: NotFoundResource::Share,
        message: "gone".into(),
    }));
    let server = fake
        .server::<Join>()
        .handle(fake.handler::<GetShare>())
        .build()
        .unwrap();
    let gone = fake.serve(server).await;
    let shown = CreateSharedInstance {
        version: Some(2),
        ..join("local:unknown")
    };
    for (backend, payload) in [
        (gone, join("local:unknown")),
        (share_backend().await, shown),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let engine = signed_in(dir.path(), &backend).await;
        let client = serve(Arc::clone(&engine), Arc::new(Host));
        let execution_id = client
            .call(CreateSharedInstanceDiscard(payload))
            .await
            .unwrap();

        let rows = watch_until(&client, |rows| {
            failed_with(rows, &execution_id).is_some()
        })
        .await;
        let error = failed_with(&rows, &execution_id).unwrap();
        assert_eq!(error.phase, InstallPhaseId::PreparingInstance);
        assert!(!exists(&engine, "local:unknown").await);
        assert!(folders(&engine).is_empty());
    }
}

#[tokio::test]
async fn an_import_is_named_after_its_folder_and_a_cancel_deletes_it() {
    use ::instances::InstanceInstallStage::PackInstalling;
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    stub::installs("local:imported", [Install::Fail]);
    let import = ImportInstance {
        instance_id: "local:imported".into(),
        launcher_type: ImportLauncherType::PrismLauncher,
        base_path: dir.path().join("prism").to_string_lossy().into_owned(),
        instance_folder: "Survival".into(),
    };
    let execution_id =
        client.call(ImportInstanceDiscard(import)).await.unwrap();

    let rows =
        watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
            .await;
    let error = failed_with(&rows, &execution_id).unwrap();
    assert_eq!(error.phase, InstallPhaseId::PreparingInstance);
    assert_eq!(rows[&execution_id].title, "Survival");
    assert_eq!(folders(&engine), ["Survival"]);
    // Synced options link their files into an instance in any other stage.
    assert_eq!(stage(&engine, "local:imported").await, PackInstalling);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:imported").await);
    assert!(folders(&engine).is_empty());
}

#[tokio::test]
async fn a_copy_takes_its_own_folder_and_a_cancel_leaves_the_source() {
    use ::instances::InstanceInstallStage::PackInstalling;
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    add_instance(&engine, "local:source", "source").await;
    stub::installs("local:copy", [Install::Fail]);
    let copy = CopyInstance {
        instance_id: "local:copy".into(),
        source_instance_id: "local:source".into(),
        name: "Survival".into(),
    };
    let execution_id = client.call(CopyInstanceDiscard(copy)).await.unwrap();

    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    assert!(exists(&engine, "local:copy").await);
    assert_eq!(folders(&engine), ["Survival"]);
    assert_eq!(stage(&engine, "local:copy").await, PackInstalling);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:copy").await);
    assert!(exists(&engine, "local:source").await);
}

/// The vanilla instance `local:played`, and its world's folder.
async fn played_instance(engine: &Engine) -> std::path::PathBuf {
    add_instance(engine, "local:played", "played").await;
    let vanilla = ::instances::EditInstance {
        content_set_patch: Some(::instances::AppliedContentSetPatch {
            loader: Some(::instances::ModLoader::Vanilla),
            ..Default::default()
        }),
        ..Default::default()
    };
    let edit = engine.instances.apply_edit("local:played", vanilla);
    edit.await.unwrap();
    let world = engine.directories.instances_dir().join("played/saves/Mine");
    std::fs::create_dir_all(&world).unwrap();
    std::fs::write(world.join("level.dat"), "played").unwrap();
    world
}

/// Or a cancel would take them for worlds someone else put there, and keep the copy.
#[tokio::test]
async fn a_copy_that_did_not_finish_has_no_worlds_yet() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path().to_path_buf()).await;
    let api = FakeModrinth::default().serve().await;
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let world = played_instance(&engine).await;

    let copy = CopyInstance {
        instance_id: "local:unfinished".into(),
        source_instance_id: "local:played".into(),
        name: "Unfinished".into(),
    };
    let execution_id = client.call(CopyInstanceDiscard(copy)).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let saves = engine.directories.instances_dir().join("Unfinished/saves");
    assert!(saves.join(".amberite-installing/Mine/level.dat").exists());
    assert!(!saves.join("Mine").exists());
    std::fs::write(saves.join(".DS_Store"), "macOS").unwrap();

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!exists(&engine, "local:unfinished").await);
    assert!(world.join("level.dat").exists());
}

/// A script plays the Java that Minecraft's installer checks.
#[cfg(unix)]
#[tokio::test]
async fn a_finished_copy_has_its_worlds() {
    use sha1::Digest;

    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path().to_path_buf()).await;
    let files = FakeModrinth::default();
    let api = files.serve().await;
    minecraft_at(&config, format!("{api}version")).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    played_instance(&engine).await;

    // Another process writes it: a test that starts a program meanwhile would hold it open.
    let java = dir.path().join("java");
    let script = r#"#!/bin/sh
printf '%s\n' 'java.specification.version = 1.8' 'java.version = 1.8.0' 'os.arch = amd64' >&2
"#;
    let written = Command::new("sh")
        .args(["-c", r#"printf %s "$1" > "$0" && chmod +x "$0""#])
        .args([java.as_os_str(), script.as_ref()])
        .status();
    assert!(written.unwrap().success());
    let java = crate::state::JavaVersion {
        parsed_version: 8,
        version: "1.8.0".into(),
        architecture: "amd64".into(),
        path: java.to_string_lossy().into_owned(),
    };
    java.upsert(&engine.pool).await.unwrap();

    let file = |name: &str, bytes: Vec<u8>| {
        let file = serde_json::json!({
            "id": "1", "sha1": hex::encode(sha1::Sha1::digest(&bytes)),
            "size": bytes.len(), "totalSize": 0, "url": format!("{api}{name}"),
        });
        files.answer_bytes(&format!("/v2/{name}"), 200, bytes);
        file
    };
    let jar = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let version = serde_json::json!({
        "assetIndex": file("index", br#"{"objects":{}}"#.to_vec()),
        "assets": "1",
        "downloads": {
            "client": file("client", jar.finish().unwrap().into_inner()),
        },
        "id": "1.21.1", "libraries": [], "mainClass": "Main",
        "minimumLauncherVersion": 1, "type": "release",
        "time": "2026-01-01T00:00:00Z", "releaseTime": "2026-01-01T00:00:00Z",
    });
    files.answer("/v2/version", 200, version);

    let copy = CopyInstance {
        instance_id: "local:copied".into(),
        source_instance_id: "local:played".into(),
        name: "Copied".into(),
    };
    let execution_id = client.call(CopyInstanceDiscard(copy)).await.unwrap();
    let ended = |rows: &BTreeMap<String, WorkflowRun>| {
        gone(&execution_id)(rows) || failed_with(rows, &execution_id).is_some()
    };
    let rows = watch_until(&client, ended).await;
    assert_eq!(failed_with(&rows, &execution_id), None);
    let saves = engine.directories.instances_dir().join("Copied/saves");
    let level = std::fs::read_to_string(saves.join("Mine/level.dat"));
    assert_eq!(level.unwrap(), "played");
    assert!(!saves.join(".amberite-installing").exists());
}

async fn stage(engine: &Engine, id: &str) -> ::instances::InstanceInstallStage {
    ::instances::get_instance(id, &engine.pool)
        .await
        .unwrap()
        .unwrap()
        .instance
        .install_stage
}

#[tokio::test]
async fn each_install_of_an_instance_runs_and_a_cancel_puts_its_stage_back() {
    use ::instances::InstanceInstallStage::{Installed, MinecraftInstalling};
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    add_instance(&engine, "local:repair", "repair").await;
    stub::installs("local:repair", [Install::Succeed, Install::Fail]);
    let install = |run_id: &str| reinstall(run_id, "local:repair");

    let first = client
        .call(InstallExistingInstanceDiscard(install("first")))
        .await
        .unwrap();
    watch_until(&client, gone(&first)).await;
    let second = client
        .call(InstallExistingInstanceDiscard(install("second")))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &second).is_some()).await;
    assert_eq!(stub::left("local:repair"), 0);
    assert_eq!(stage(&engine, "local:repair").await, MinecraftInstalling);

    client
        .call(CancelWorkflow {
            execution_id: second.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&second)).await;
    assert_eq!(stage(&engine, "local:repair").await, Installed);
    assert!(exists(&engine, "local:repair").await);
}

#[tokio::test]
async fn a_reinstall_that_failed_leaves_the_loader_version() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path().to_path_buf()).await;
    let api = FakeModrinth::default().serve().await;
    minecraft_never_downloads(&config, &api).await;
    let fabric = serde_json::json!({ "gameVersions": [{
        "id": "1.21.1", "stable": true,
        "loaders": [{
            "id": "0.16.0", "url": format!("{api}none"), "stable": true,
        }],
    }] });
    let fabric = serde_json::from_value(fabric).unwrap();
    GameVersions::save_loader_in(&config.db, "fabric", fabric).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:loader";
    add_instance(&engine, id, "loader").await;
    // One that does not exist, so the install takes the stable one.
    let edit = ::instances::EditInstance {
        content_set_patch: Some(::instances::AppliedContentSetPatch {
            game_version: Some("1.21.1".into()),
            loader: Some(::instances::ModLoader::Fabric),
            loader_version: Some(Some("0.0.1".into())),
            ..Default::default()
        }),
        ..Default::default()
    };
    engine.instances.edit(id, edit).await.unwrap();

    let run = client
        .call(InstallExistingInstanceDiscard(reinstall("loader", id)))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &run).is_some()).await;
    client
        .call(CancelWorkflow {
            execution_id: run.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&run)).await;

    let metadata = ::instances::get_instance(id, &engine.pool).await.unwrap();
    let loader = metadata.unwrap().applied_content_set.loader_version;
    assert_eq!(loader.as_deref(), Some("0.0.1"));
}

#[tokio::test]
async fn a_host_learns_how_its_install_ended() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    add_instance(&engine, "local:hosted", "hosted").await;
    stub::installs("local:hosted", [Install::Succeed, Install::Fail]);

    let first = crate::install::install_existing_instance(
        &engine,
        "local:hosted",
        true,
    )
    .await
    .unwrap();
    assert_eq!(crate::install::settled(&engine, &first).await, Ok(()));
    let second = crate::install::install_existing_instance(
        &engine,
        "local:hosted",
        true,
    )
    .await
    .unwrap();
    assert!(crate::install::settled(&engine, &second).await.is_err());
    assert!(crate::install::installing(&engine, "local:hosted"));
}

#[tokio::test]
async fn opening_the_engine_resets_only_the_install_stages_no_run_will_finish()
{
    use ::instances::InstanceInstallStage::{
        MinecraftInstalling, NotInstalled,
    };
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    add_instance(&engine, "local:left", "left").await;
    add_instance(&engine, "local:paused", "paused").await;
    ::instances::commands::set_instance_install_stage(
        "local:left",
        MinecraftInstalling,
        &engine.pool,
    )
    .await
    .unwrap();
    stub::installs("local:paused", [Install::Fail]);
    let paused = crate::install::install_existing_instance(
        &engine,
        "local:paused",
        true,
    )
    .await
    .unwrap();
    assert!(crate::install::settled(&engine, &paused).await.is_err());

    crate::install::recovery::reset_orphaned_install_stages(&engine)
        .await
        .unwrap();
    assert_eq!(stage(&engine, "local:left").await, NotInstalled);
    assert_eq!(stage(&engine, "local:paused").await, MinecraftInstalling);
}

#[tokio::test]
async fn an_install_of_an_instance_whose_game_is_open_is_refused_before_it_starts()
 {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    add_instance(&engine, "local:open", "open").await;
    engine.process_manager.pretend_running("local:open");

    let refused = client
        .call(InstallExistingInstanceDiscard(InstallExistingInstance {
            run_id: "open".into(),
            instance_id: "local:open".into(),
            force: false,
        }))
        .await;
    assert_eq!(failed(refused), "InstanceRunning");
    assert!(engine.workflows.engine.runs().get().is_empty());
}

/// An instance with a mod, a config the new pack overrides and a world, and a pack file whose
/// install the stub decides.
struct PackOver {
    id: &'static str,
    instance: std::path::PathBuf,
    install: InstallPackToExistingInstance,
}

impl PackOver {
    /// `id` is the test's own: the stub's steps are kept by instance.
    async fn new(
        engine: &Engine,
        dir: &std::path::Path,
        id: &'static str,
    ) -> Self {
        use std::io::Write;
        add_instance(engine, id, "over").await;
        let instance = engine.directories.instances_dir().join("over");
        for (path, text) in [
            ("mods/old.jar", "old"),
            ("config/pack.txt", "mine"),
            ("saves/world/level.dat", "world"),
        ] {
            let path = instance.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let mut pack = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        pack.start_file("modrinth.index.json", options).unwrap();
        pack.write_all(br#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"New","dependencies":{"minecraft":"1.20.1"},"files":[]}"#).unwrap();
        pack.start_file("overrides/config/pack.txt", options)
            .unwrap();
        pack.write_all(b"pack").unwrap();
        let file = dir.join("New.mrpack");
        std::fs::write(&file, pack.finish().unwrap().into_inner()).unwrap();
        let install = InstallPackToExistingInstance {
            run_id: "over".into(),
            instance_id: id.into(),
            location: PackLocation::FromFile {
                path: file.to_string_lossy().into_owned(),
            },
        };
        Self {
            id,
            instance,
            install,
        }
    }

    /// Changes the instance as an install stopped mid-way would.
    fn half_install(&self) {
        std::fs::write(self.instance.join("mods/old.jar"), "changed").unwrap();
        std::fs::write(self.instance.join("mods/new.jar"), "new").unwrap();
        std::fs::write(self.instance.join("config/pack.txt"), "pack").unwrap();
    }

    fn read(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(self.instance.join(path)).ok()
    }

    fn as_it_was(&self) {
        assert_eq!(self.read("mods/old.jar").as_deref(), Some("old"));
        assert_eq!(self.read("mods/new.jar"), None);
        assert_eq!(self.read("config/pack.txt").as_deref(), Some("mine"));
        assert_eq!(
            self.read("saves/world/level.dat").as_deref(),
            Some("world")
        );
    }
}

/// The files under `dir`, by name.
fn file_names(dir: &std::path::Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flat_map(|entry| {
            let path = entry.unwrap().path();
            if path.is_dir() {
                file_names(&path)
            } else {
                vec![path.file_name().unwrap().to_string_lossy().into_owned()]
            }
        })
        .collect()
}

#[tokio::test]
async fn a_paused_pack_install_blocks_launching_and_a_cancel_restores_its_backup()
 {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-cancel").await;
    stub::installs(over.id, [Install::Fail]);
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(over.install.clone()))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;

    let backup = engine.directories.install_backups_dir().join(&execution_id);
    let backed_up = file_names(&backup);
    assert!(backed_up.contains(&"old.jar".to_owned()));
    assert!(backed_up.contains(&"pack.txt".to_owned()));
    assert!(!backed_up.contains(&"level.dat".to_owned()));
    let launch = crate::launcher::server::server_command(&engine, over.id)
        .await
        .unwrap_err();
    assert!(matches!(
        launch.downcast_ref::<crate::ErrorKind>(),
        Some(crate::ErrorKind::InstallPaused)
    ));
    let repair = repair_server_pack(&engine, over.id).await.unwrap_err();
    assert!(matches!(
        repair.downcast_ref::<crate::ErrorKind>(),
        Some(crate::ErrorKind::InstallPaused)
    ));

    over.half_install();
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    over.as_it_was();
    assert!(!backup.exists());
    assert!(!engine.workflows.runs.paused(over.id));
    assert_eq!(
        stage(&engine, over.id).await,
        ::instances::InstanceInstallStage::Installed
    );
}

/// A modpack whose only files are `overrides`, for a Minecraft version that never downloads.
fn pack_with(overrides: &[(&str, &str)]) -> Vec<u8> {
    let overrides = overrides
        .iter()
        .map(|(path, text)| (format!("overrides/{path}"), *text));
    pack_of(serde_json::json!([]), overrides)
}

/// As [`pack_with`], with the `files` its index lists and the `entries` of its archive.
fn pack_of<'a>(
    files: serde_json::Value,
    entries: impl IntoIterator<Item = (String, &'a str)>,
) -> Vec<u8> {
    use std::io::Write;

    let mut pack = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let index = serde_json::json!({
        "formatVersion": 1, "game": "minecraft", "versionId": "1",
        "name": "Pack", "dependencies": { "minecraft": "1.21.1" },
        "files": files,
    });
    pack.start_file("modrinth.index.json", options).unwrap();
    pack.write_all(index.to_string().as_bytes()).unwrap();
    for (path, text) in entries {
        pack.start_file(path, options).unwrap();
        pack.write_all(text.as_bytes()).unwrap();
    }
    pack.finish().unwrap().into_inner()
}

/// Installs of Minecraft 1.21.1 fail: `api` has no file for it.
async fn minecraft_never_downloads(config: &EngineConfig, api: &str) {
    minecraft_at(config, format!("{api}none")).await;
}

/// The only Minecraft is 1.21.1, whose version info is at `url`.
async fn minecraft_at(config: &EngineConfig, url: String) {
    let catalog = serde_json::from_value(serde_json::json!({
        "latest": { "release": "1.21.1", "snapshot": "1.21.1" },
        "versions": [{
            "id": "1.21.1", "type": "release", "url": url,
            "time": "2026-01-01T00:00:00Z", "releaseTime": "2026-01-01T00:00:00Z",
            "sha1": "0".repeat(40), "complianceLevel": 1,
        }],
    }))
    .unwrap();
    GameVersions::save_minecraft_in(&config.db, catalog).await;
}

/// Modrinth at `api` has these packs, by version id.
fn has_packs<'a>(
    modrinth: &FakeModrinth,
    api: &str,
    packs: impl IntoIterator<Item = (&'a str, Vec<u8>)>,
) {
    use sha1::Digest;

    let versions = packs.into_iter().map(|(id, bytes)| {
        let mut version = modrinth_version(api, id, "", "2026-01-01T00:00:00Z");
        version["files"][0]["size"] = bytes.len().into();
        version["files"][0]["hashes"] = serde_json::json!({
            "sha1": hex::encode(sha1::Sha1::digest(&bytes)),
            "sha512": hex::encode(sha2::Sha512::digest(&bytes)),
        });
        modrinth.answer_bytes(&format!("/v2/files/{id}.jar"), 200, bytes);
        version
    });
    let versions = serde_json::Value::Array(versions.collect());
    modrinth.answer("/v2/versions", 200, versions);
}

/// The update stops at Minecraft, after it placed the pack's files.
#[tokio::test]
async fn a_shares_new_pack_leaves_the_configs_the_share_has_its_own_of() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(api.clone());
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let pack =
        pack_with(&[("config/own.txt", "pack"), ("config/pack.txt", "pack")]);
    has_packs(&modrinth, &api, [("v2", pack)]);
    let data = serde_json::from_value(serde_json::json!({
        "shared_instance_id": "share", "manager_id": null,
        "name": "Friends", "version": 2, "modrinth_ids": [],
        // The update writes none of them, so this one did not change in the share.
        "external_files": [],
        "applied_files": [{
            "fileName": "config/own.txt", "fileType": "config", "fileSize": 1,
            "sha1": "0".repeat(40), "sha256": "0".repeat(64),
            "object": "0".repeat(64), "objectSize": 1,
        }],
        "modpack": {
            "project_id": "p", "version_id": "v2", "title": "Pack",
            "icon_url": null,
        },
        "game_version": "1.21.1", "loader": "vanilla", "loader_version": null,
    }))
    .unwrap();

    let ids = ["local:own-player", "own-server"];
    add_instance(&engine, ids[0], "player").await;
    add_server(&engine, ids[1], "server", 25565).await;
    for (id, folder) in ids.into_iter().zip(["player", "server"]) {
        let config = engine.directories.instances_dir().join(folder);
        let config = config.join("config");
        std::fs::create_dir_all(&config).unwrap();
        for file in ["own.txt", "pack.txt"] {
            std::fs::write(config.join(file), "mine").unwrap();
        }
        let progress = engine.workflows.runs.progress(id);
        let update =
            crate::install::shared_instance::apply_shared_instance_update(
                &progress, &engine, id, &data,
            );
        update.await.unwrap_err();
        let read = |file| std::fs::read_to_string(config.join(file)).unwrap();
        assert_eq!(read("pack.txt"), "pack", "{folder}");
        assert_eq!(read("own.txt"), "mine", "{folder}");
    }
}

/// The update stops at Minecraft, after it removed the old pack and placed the new one's files.
#[tokio::test]
async fn a_pack_update_its_retry_and_its_cancel_leave_played_worlds_alone() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(api.clone());
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));

    let packs = [
        (
            "v1",
            pack_with(&[
                ("config/a.txt", "one"),
                ("saves/Lobby/level.dat", "made"),
                ("saves/Dropped/level.dat", "made"),
            ]),
        ),
        (
            "v2",
            pack_with(&[
                ("config/a.txt", "two"),
                ("saves/Lobby/level.dat", "remade"),
                ("saves/Lobby/region/b.mca", "remade"),
                ("saves/New/level.dat", "made"),
            ]),
        ),
    ];
    has_packs(&modrinth, &api, packs);

    let id = "local:played";
    add_instance(&engine, id, "played").await;
    let link = ::instances::EditInstance {
        link: Some(::instances::InstanceLink::ModrinthModpack {
            project_id: "p".into(),
            version_id: "v1".into(),
        }),
        ..Default::default()
    };
    engine.instances.apply_edit(id, link).await.unwrap();
    let instance = engine.directories.instances_dir().join("played");
    let write = |path: &str, text: &str| {
        let path = instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();
    let played = [
        "saves/Lobby/level.dat",
        "saves/Lobby/playerdata/me.dat",
        "saves/Dropped/level.dat",
        "saves/Mine/level.dat",
    ];
    write("config/a.txt", "one");
    for path in played {
        write(path, "played");
    }
    let worlds_are_as_played = || {
        for path in played {
            assert_eq!(read(path).as_deref(), Some("played"), "{path}");
        }
        assert_eq!(read("saves/Lobby/region/b.mca"), None);
        assert_eq!(read("saves/New/level.dat"), None, "it is not whole yet");
    };
    let gathered = || read("saves/.amberite-installing/New/level.dat");

    let update = InstallPackToExistingInstance {
        run_id: "played".into(),
        instance_id: id.into(),
        location: PackLocation::FromVersionId {
            project_id: "p".into(),
            version_id: "v2".into(),
            title: "Pack".into(),
            icon_url: None,
        },
    };
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(update))
        .await
        .unwrap();
    let failed = |rows: &BTreeMap<String, WorkflowRun>| {
        failed_with(rows, &execution_id).is_some()
    };
    watch_until(&client, failed).await;
    assert_eq!(read("config/a.txt").as_deref(), Some("two"));
    assert_eq!(gathered().as_deref(), Some("made"));
    worlds_are_as_played();

    write("config/a.txt", "before the retry");
    client
        .call(InstallPackToExistingInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    let failed_again = |rows: &BTreeMap<String, WorkflowRun>| {
        failed(rows) && read("config/a.txt").as_deref() == Some("two")
    };
    watch_until(&client, failed_again).await;
    worlds_are_as_played();

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(read("config/a.txt").as_deref(), Some("one"));
    worlds_are_as_played();
    let saves = std::fs::read_dir(instance.join("saves")).unwrap();
    assert_eq!(saves.count(), 3, "nothing is left beside the worlds");
}

/// Moves `folder` of the instance out of it, and leaves a link to it there.
fn link_away(instance: &std::path::Path, folder: &str, to: &std::path::Path) {
    std::fs::create_dir_all(instance.join(folder)).unwrap();
    std::fs::rename(instance.join(folder), to).unwrap();
    crate::state::tests::link_dir(to, &instance.join(folder));
}

/// Puts a folder with only `file` where a link was.
fn unlink(folder: &std::path::Path, file: &str, text: &str) {
    #[cfg(windows)]
    std::fs::remove_dir(folder).unwrap();
    #[cfg(not(windows))]
    std::fs::remove_file(folder).unwrap();
    std::fs::create_dir(folder).unwrap();
    std::fs::write(folder.join(file), text).unwrap();
}

fn is_link(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path).unwrap().is_symlink()
}

#[tokio::test]
async fn an_update_changes_nothing_behind_a_link() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path().to_path_buf()).await;
    let api = FakeModrinth::default().serve().await;
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:linked").await;
    let pack = pack_with(&[("config/pack.txt", "pack"), ("new.txt", "pack")]);
    std::fs::write(dir.path().join("New.mrpack"), pack).unwrap();
    let packs = dir.path().join("my-packs");
    link_away(&over.instance, "resourcepacks", &packs);
    std::fs::write(packs.join("mine.zip"), "mine").unwrap();
    let configs = dir.path().join("my-configs");
    link_away(&over.instance, "config", &configs);
    let read = |path: &std::path::Path| std::fs::read_to_string(path).unwrap();
    let untouched = || {
        over.as_it_was();
        assert_eq!(over.read("new.txt"), None);
        assert_eq!(read(&configs.join("pack.txt")), "mine");
        assert_eq!(file_names(&packs), ["mine.zip"]);
        assert!(is_link(&over.instance.join("resourcepacks")));
    };

    let started =
        client.call(InstallPackToExistingInstanceDiscard(over.install.clone()));
    let execution_id = started.await.unwrap();
    let failed_at = |rows: &BTreeMap<String, WorkflowRun>, text: &str| {
        failed_with(rows, &execution_id)
            .is_some_and(|error| error.cause.0.to_string().contains(text))
    };
    let refused = "“config” is a link";
    watch_until(&client, |rows| failed_at(rows, refused)).await;
    assert!(is_link(&over.instance.join("config")));
    untouched();

    // Nothing in the pack is a resource pack, so only that link does not stop it.
    unlink(&over.instance.join("config"), "pack.txt", "mine");
    client
        .call(InstallPackToExistingInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, |rows| {
        failed_with(rows, &execution_id).is_some() && !failed_at(rows, refused)
    })
    .await;
    assert_eq!(over.read("config/pack.txt").as_deref(), Some("pack"));
    assert_eq!(over.read("new.txt").as_deref(), Some("pack"));

    let since = dir.path().join("since");
    link_away(&over.instance, "config", &since);
    std::fs::write(since.join("pack.txt"), "theirs").unwrap();
    let cancel = || CancelWorkflow {
        execution_id: execution_id.clone(),
    };
    client.call(cancel()).await.unwrap();
    watch_until(&client, |rows| failed_at(rows, refused)).await;
    assert_eq!(read(&since.join("pack.txt")), "theirs");
    assert_eq!(over.read("new.txt").as_deref(), Some("pack"), "it began");

    unlink(&over.instance.join("config"), "own.txt", "since");
    client.call(cancel()).await.unwrap();
    watch_until(&client, gone(&execution_id)).await;
    untouched();
    assert_eq!(read(&since.join("pack.txt")), "theirs");
}

/// Keeps a version of `share` in its owner's history for each of these packs, from version 1 on.
async fn has_pushed(
    engine: &Engine,
    packs: impl IntoIterator<Item = &'static str>,
) {
    for (version, pack) in (1..).zip(packs) {
        let mut content = modrinth_content(&[]);
        content["modpackId"] = pack.into();
        let entry = serde_json::json!({
            "version": version, "created": 0, "content": content,
            "files": [], "diffs": [],
        });
        sqlx::query(
            "INSERT INTO share_history (share_id, version, entry)
             VALUES ('share', ?, ?)",
        )
        .bind(version)
        .bind(entry.to_string())
        .execute(&engine.pool)
        .await
        .unwrap();
    }
}

/// An owner's instance with a mod of their own and a pack file they edited, and the start of its
/// update to a version of the share with the same pack and Minecraft. Installs of Minecraft fail.
async fn same_pack_update(
    dir: &std::path::Path,
    id: &str,
) -> (Arc<Engine>, std::path::PathBuf, ApplyShare) {
    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut config = config(dir.to_path_buf()).await;
    config.modrinth_api = Some(api.clone());
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let pack = pack_with(&[
        ("mods/helper.jar", "helper"),
        ("kubejs/own.js", "pack"),
        ("options.txt", "pack"),
    ]);
    has_packs(&modrinth, &api, [("pack", pack)]);

    add_instance(&engine, id, "same").await;
    let link = ::instances::InstanceLink::SharedInstance {
        modpack_project_id: Some("p".into()),
        modpack_version_id: Some("pack".into()),
    };
    own(&engine, id, &link, 2).await;
    place(&engine, id, "q", "own", ContentSourceKind::Local).await;
    let instance = engine.directories.instances_dir().join("same");
    for path in ["kubejs/own.js", "options.txt", "saves/Mine/level.dat"] {
        let path = instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "mine").unwrap();
    }
    has_pushed(&engine, ["pack", "pack"]).await;
    let update = ApplyShare {
        run_id: "same".into(),
        instance_id: id.into(),
        share: ShareVersion::Kept { version: 1 },
    };
    (engine, instance, update)
}

/// The update installs the whole pack again, as its mod is not there, and stops at Minecraft.
#[tokio::test]
async fn a_small_share_update_that_became_a_reinstall_is_undone_whole() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, instance, update) =
        same_pack_update(dir.path(), "local:same-missing").await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();

    let execution_id = client.call(ApplyShareDiscard(update)).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    assert_eq!(read("kubejs/own.js").as_deref(), Some("pack"));
    assert_eq!(read("options.txt").as_deref(), Some("mine"));

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    let undone = ["kubejs/own.js", "options.txt", "saves/Mine/level.dat"]
        .map(|path| (path, read(path)));
    for (path, text) in &undone {
        assert_eq!(text.as_deref(), Some("mine"), "{path}: {undone:?}");
    }
    assert_eq!(file_names(&instance.join("mods")), ["a-own.jar"]);
}

/// The update writes none of the pack's files, so a link in front of one does not stop it.
#[tokio::test]
async fn a_small_share_update_leaves_a_linked_folder_of_the_pack_alone() {
    let dir = tempfile::tempdir().unwrap();
    let id = "local:same-linked";
    let (engine, instance, update) = same_pack_update(dir.path(), id).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    engine
        .content_files
        .add_project_bytes(
            id,
            "helper.jar",
            "helper".into(),
            None,
            Some(::instances::ProjectType::Mod),
            ContentSourceKind::ModrinthModpack,
            None,
            None,
        )
        .await
        .unwrap();
    let scripts = dir.path().join("my-scripts");
    link_away(&instance, "kubejs", &scripts);

    let execution_id = client.call(ApplyShareDiscard(update)).await.unwrap();
    let rows = watch_until(&client, |rows| {
        !rows.contains_key(&execution_id)
            || failed_with(rows, &execution_id).is_some()
    })
    .await;
    let failed = failed_with(&rows, &execution_id);
    assert!(failed.is_none(), "{failed:?}");
    assert!(is_link(&instance.join("kubejs")));
    let script = std::fs::read_to_string(scripts.join("own.js")).unwrap();
    assert_eq!(script, "mine");
}

/// Refused before its backup, which a retry does not make again: the folder could be a real one by
/// then, with files the backup does not have.
#[tokio::test]
async fn a_small_share_update_that_becomes_a_reinstall_is_refused_over_a_link()
{
    let dir = tempfile::tempdir().unwrap();
    let (engine, instance, update) =
        same_pack_update(dir.path(), "local:same-refused").await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();
    let scripts = dir.path().join("my-scripts");
    link_away(&instance, "kubejs", &scripts);

    let execution_id = client.call(ApplyShareDiscard(update)).await.unwrap();
    let refused = |rows: &BTreeMap<String, WorkflowRun>| {
        failed_with(rows, &execution_id).map(|error| {
            error.cause.0.to_string().contains("“kubejs” is a link")
        })
    };
    let rows = watch_until(&client, |rows| refused(rows).is_some()).await;
    let failed = failed_with(&rows, &execution_id);
    assert_eq!(refused(&rows), Some(true), "{failed:?}");
    assert_eq!(read("options.txt").as_deref(), Some("mine"));

    unlink(&instance.join("kubejs"), "own.js", "since");
    client
        .call(ApplyShareResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, |rows| refused(rows) == Some(false)).await;
    assert_eq!(read("kubejs/own.js").as_deref(), Some("pack"));
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(read("kubejs/own.js").as_deref(), Some("since"));
    assert_eq!(read("options.txt").as_deref(), Some("mine"));
    let script = std::fs::read_to_string(scripts.join("own.js")).unwrap();
    assert_eq!(script, "mine");
}

/// A server with version `one` of a share that is built on a modpack, and a mod the share adds.
/// Installs of Minecraft fail, so an update that installs the pack stops right after it placed it.
struct PackFollower {
    dir: tempfile::TempDir,
    engine: Arc<Engine>,
    instance: std::path::PathBuf,
    id: &'static str,
}

impl PackFollower {
    /// The server was played on, and its owner edited two configs.
    async fn new(id: &'static str) -> Self {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let modrinth = FakeModrinth::default();
        let api = modrinth.serve().await;
        let mut config = config(dir.path().join("core")).await;
        config.modrinth_api = Some(api.clone());
        minecraft_never_downloads(&config, &api).await;
        let engine = Engine::new(config).await.unwrap();
        let pack = |files: &[(&str, &'static str)]| {
            let players_only = serde_json::json!([{
                "path": "mods/players.jar", "fileSize": 1,
                "hashes": { "sha1": "0".repeat(40), "sha512": "0".repeat(128) },
                "env": { "client": "required", "server": "unsupported" },
                "downloads": ["https://cdn.modrinth.com/players.jar"],
            }]);
            let both = [
                ("overrides/mods/helper.jar", "helper"),
                ("server-overrides/mods/helper.jar", "server helper"),
                ("client-overrides/mods/looks.jar", "looks"),
                ("overrides/datapacks/tweaks.zip", "tweaks"),
            ];
            let entries = both.iter().chain(files);
            pack_of(
                players_only,
                entries.map(|(path, text)| ((*path).to_owned(), *text)),
            )
        };
        let one = pack(&[
            ("overrides/config/both.txt", "one"),
            ("overrides/config/edited.txt", "one"),
            ("overrides/config/left.txt", "one"),
            ("overrides/kubejs/old.js", "one"),
        ]);
        let two = pack(&[
            ("overrides/config/both.txt", "two"),
            ("overrides/kubejs/new.js", "two"),
            ("overrides/server.properties", "motd=two\npvp=false\n"),
        ]);
        has_packs(&modrinth, &api, [("one", one), ("two", two)]);
        add_server(&engine, id, "follower", 25565).await;
        let instance = engine.directories.instances_dir().join("follower");
        let server = Self {
            dir,
            engine,
            instance,
            id,
        };
        server.write("world/level.dat", "played");
        server.take(Some("one")).await.unwrap_err();
        assert_eq!(server.read("config/both.txt").as_deref(), Some("one"));
        server.write("config/both.txt", "mine");
        server.write("config/edited.txt", "mine");
        server
    }

    /// Takes a version of the share that is built on `pack`. One without a pack still shares
    /// `config/left.txt`, as the pack had it.
    async fn take(&self, pack: Option<&str>) -> crate::Result<()> {
        use sha1::Digest;

        let added = self.dir.path().join("added.jar");
        std::fs::write(&added, "added").unwrap();
        let still_shared = pack.is_none().then(|| {
            serde_json::json!({
                "fileName": "config/left.txt", "fileType": "config", "fileSize": 3,
                "sha1": "0".repeat(40), "sha256": "0".repeat(64),
                "object": "0".repeat(64), "objectSize": 1,
            })
        });
        let data = serde_json::from_value(serde_json::json!({
            "shared_instance_id": "share", "manager_id": null,
            "name": "Friends", "version": 2, "modrinth_ids": [],
            "applied_files": Vec::from_iter(still_shared),
            "external_files": [{
                "file_name": "added.jar", "file_type": "mod", "url": "",
                "file_size": 5, "local": added,
                "sha1": hex::encode(sha1::Sha1::digest("added")),
            }],
            "modpack": pack.map(|version| serde_json::json!({
                "project_id": "p", "version_id": version, "title": "Pack",
                "icon_url": null,
            })),
            "game_version": "1.21.1", "loader": "vanilla",
            "loader_version": null,
        }))
        .unwrap();
        let (engine, id) = (&self.engine, self.id);
        let progress = engine.workflows.runs.progress(id);
        let taken = engine
            .installs
            .run(
                crate::install::shared_instance::apply_shared_instance_update(
                    &progress, engine, id, &data,
                ),
            )
            .await;
        ::instances::commands::set_instance_install_stage(
            id,
            ::instances::InstanceInstallStage::Installed,
            &engine.pool,
        )
        .await
        .unwrap();
        taken
    }

    fn read(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(self.instance.join(path)).ok()
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// The server has these files with these texts, and no others. The folder each update puts the
    /// replaced files in is left out of their names.
    fn has(&self, files: &[(&str, &str)]) {
        let mut found = BTreeMap::new();
        let mut folders = vec![self.instance.clone()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                let name = path.strip_prefix(&self.instance).unwrap();
                let mut name = name.to_string_lossy().replace('\\', "/");
                if let Some(kept) = name.strip_prefix("replaced-files/") {
                    let (_update, kept) = kept.split_once('/').unwrap();
                    name = format!("replaced-files/{kept}");
                }
                found.insert(name, std::fs::read_to_string(&path).unwrap());
            }
        }
        let files = files
            .iter()
            .map(|(path, text)| ((*path).to_owned(), (*text).to_owned()));
        assert_eq!(found, files.collect());
    }

    /// The client-only files of the pack, which the server shows as not installed.
    async fn left_out(&self) -> Vec<String> {
        content_rows::skipped_files(&self.engine.pool, self.id)
            .await
            .unwrap()
            .into_iter()
            .map(|file| file.relative_path)
            .collect()
    }
}

/// It took every file of the pack for missing, and installed the whole pack again each time.
#[tokio::test]
async fn a_server_on_a_pack_share_takes_an_update_without_the_pack_again() {
    let server = PackFollower::new("pack-share-small").await;
    for _ in 0..2 {
        server.take(Some("one")).await.unwrap();
        server.has(&[
            ("config/both.txt", "mine"),
            ("config/edited.txt", "mine"),
            ("config/left.txt", "one"),
            ("datapacks/tweaks.zip", "tweaks"),
            ("kubejs/old.js", "one"),
            ("mods/added.jar", "added"),
            ("mods/helper.jar", "server helper"),
            ("world/level.dat", "played"),
        ]);
        assert_eq!(server.left_out().await, ["mods/players.jar"]);
    }
}

#[tokio::test]
async fn a_server_on_a_pack_share_that_drops_its_pack_keeps_what_was_edited() {
    let server = PackFollower::new("pack-share-dropped").await;
    server.take(Some("one")).await.unwrap();
    let error = server.take(None).await.unwrap_err();
    // The mod the share adds comes after Minecraft.
    server.has(&[
        ("config/both.txt", "mine"),
        ("config/edited.txt", "mine"),
        ("config/left.txt", "one"),
        ("world/level.dat", "played"),
    ]);
    assert!(server.left_out().await.is_empty(), "{error:#}");
}

#[tokio::test]
async fn a_server_on_a_pack_share_is_whole_after_a_failed_update_and_its_cancel()
 {
    let server = PackFollower::new("pack-share-cancel").await;
    server.take(Some("one")).await.unwrap();
    server.write("server.properties", "motd=mine\n");
    let (engine, id) = (&server.engine, server.id);
    let link = ::instances::InstanceLink::SharedInstance {
        modpack_project_id: Some("p".into()),
        modpack_version_id: Some("one".into()),
    };
    own(engine, id, &link, 2).await;
    has_pushed(engine, ["two", "one"]).await;
    let rows = async || content_rows::tracked_files(&engine.pool, id).await;
    let before = rows().await.unwrap();
    let client = serve(Arc::clone(engine), Arc::new(Host));
    let update = ApplyShare {
        run_id: id.into(),
        instance_id: id.into(),
        share: ShareVersion::Kept { version: 1 },
    };
    let execution_id = client.call(ApplyShareDiscard(update)).await.unwrap();
    let failed = |rows: &BTreeMap<String, WorkflowRun>| {
        failed_with(rows, &execution_id).is_some()
            && server.read("config/both.txt").as_deref() == Some("two")
    };
    let updated = [
        ("config/both.txt", "two"),
        ("config/edited.txt", "mine"),
        ("datapacks/tweaks.zip", "tweaks"),
        ("kubejs/new.js", "two"),
        ("mods/helper.jar", "server helper"),
        ("replaced-files/config/both.txt", "mine"),
        ("server.properties", "motd=mine\npvp=false\n"),
        ("world/level.dat", "played"),
    ];
    watch_until(&client, failed).await;
    server.has(&updated);

    server.write("config/both.txt", "before the retry");
    client
        .call(ApplyShareResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, failed).await;
    server.has(&updated);

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    server.has(&[
        ("config/both.txt", "mine"),
        ("config/edited.txt", "mine"),
        ("config/left.txt", "one"),
        ("datapacks/tweaks.zip", "tweaks"),
        ("kubejs/old.js", "one"),
        ("mods/added.jar", "added"),
        ("mods/helper.jar", "server helper"),
        ("replaced-files/config/both.txt", "mine"),
        ("server.properties", "motd=mine\n"),
        ("world/level.dat", "played"),
    ]);
    assert_eq!(rows().await.unwrap(), before);
    assert_eq!(server.left_out().await, ["mods/players.jar"]);
}

/// The pack has a folder where the player has a file.
#[tokio::test]
async fn an_update_a_file_is_in_the_way_of_is_cancelled() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path().to_path_buf()).await;
    let api = FakeModrinth::default().serve().await;
    minecraft_never_downloads(&config, &api).await;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:in-the-way").await;
    let pack = pack_with(&[("notes/pack.txt", "pack")]);
    std::fs::write(dir.path().join("New.mrpack"), pack).unwrap();
    std::fs::write(over.instance.join("notes"), "mine").unwrap();

    let started =
        client.call(InstallPackToExistingInstanceDiscard(over.install.clone()));
    let execution_id = started.await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let cancel = CancelWorkflow {
        execution_id: execution_id.clone(),
    };
    client.call(cancel).await.unwrap();
    watch_until(&client, gone(&execution_id)).await;
    over.as_it_was();
    assert_eq!(over.read("notes").as_deref(), Some("mine"));
}

/// The upload is the user's, not the install's to undo.
#[tokio::test]
async fn files_uploaded_while_a_failed_install_waits_survive_its_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-upload").await;
    std::fs::remove_file(over.instance.join("config/pack.txt")).unwrap();
    let shaders = over.instance.join("shaderpacks");
    std::fs::create_dir_all(&shaders).unwrap();
    std::fs::write(shaders.join("mine.txt"), "mine").unwrap();
    stub::installs(over.id, [Install::Fail, Install::Fail]);
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(over.install.clone()))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    over.half_install();

    let upload = |path: &str| WriteInstanceFile {
        instance_id: over.id.into(),
        path: path.into(),
        create_only: false,
        bytes: rsfx::schema::Uint8Array(b"uploaded".to_vec()),
    };
    client.call(upload("config/pack.txt")).await.unwrap();
    client.call(upload("notes.txt")).await.unwrap();
    let rename = |source: &str, destination: &str| MoveInstanceFile {
        instance_id: over.id.into(),
        source: source.into(),
        destination: destination.into(),
    };
    client
        .call(rename("notes.txt", "shaderpacks/notes.txt"))
        .await
        .unwrap();
    client
        .call(rename("shaderpacks/mine.txt", "shaderpacks/renamed.txt"))
        .await
        .unwrap();
    client.call(upload("shaderpacks/mine.txt")).await.unwrap();
    // A retry undoes the first try too, before it changes anything.
    client
        .call(InstallPackToExistingInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, |rows| {
        stub::left(over.id) == 0 && failed_with(rows, &execution_id).is_some()
    })
    .await;
    over.half_install();
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    for path in [
        "config/pack.txt",
        "shaderpacks/notes.txt",
        "shaderpacks/mine.txt",
    ] {
        assert_eq!(over.read(path).as_deref(), Some("uploaded"), "{path}");
    }
    let renamed = over.read("shaderpacks/renamed.txt");
    assert_eq!(renamed.as_deref(), Some("mine"));
    assert_eq!(over.read("mods/new.jar"), None);
}

/// The backup has the only copy, and nothing restored the path the file was moved to.
#[tokio::test]
async fn a_file_the_install_changed_comes_back_where_it_was_moved_to() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-moved").await;
    stub::installs(over.id, [Install::Fail]);
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(over.install.clone()))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    over.half_install();

    client
        .call(MoveInstanceFile {
            instance_id: over.id.into(),
            source: "config/pack.txt".into(),
            destination: "notes.txt".into(),
        })
        .await
        .unwrap();
    client
        .call(WriteInstanceFile {
            instance_id: over.id.into(),
            path: "config/pack.txt".into(),
            create_only: false,
            bytes: rsfx::schema::Uint8Array(b"uploaded".to_vec()),
        })
        .await
        .unwrap();
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(over.read("notes.txt").as_deref(), Some("mine"));
    assert_eq!(over.read("config/pack.txt").as_deref(), Some("uploaded"));
}

/// Another install would start over an instance that is half put back.
#[tokio::test]
async fn a_cancel_that_could_not_restore_keeps_the_instance_for_another_cancel()
{
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-stuck").await;
    stub::installs(over.id, [Install::Fail]);
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(over.install.clone()))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    over.half_install();
    let backups = engine.directories.install_backups_dir();
    let mark = backups.join(format!("{execution_id}.begun"));
    let files = backups.join(&execution_id).join("instance");
    let away = dir.path().join("away");
    std::fs::rename(&files, &away).unwrap();
    let cancel = || CancelWorkflow {
        execution_id: execution_id.clone(),
    };

    client.call(cancel()).await.unwrap();
    watch_until(&client, |rows| {
        failed_with(rows, &execution_id).is_some_and(|error| {
            error.cause.0.to_string().contains("from its backup")
        })
    })
    .await;
    assert!(mark.exists());

    std::fs::rename(&away, &files).unwrap();
    client.call(cancel()).await.unwrap();
    watch_until(&client, gone(&execution_id)).await;
    over.as_it_was();
    assert!(!mark.exists());
}

/// Cancelling or retrying the failed run puts its backup back, over whatever another run did.
#[tokio::test]
async fn no_install_starts_over_one_that_failed_and_waits() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-failed").await;
    let install = |run_id: &str| {
        InstallPackToExistingInstanceDiscard(InstallPackToExistingInstance {
            run_id: run_id.into(),
            ..over.install.clone()
        })
    };
    stub::installs(over.id, [Install::Fail, Install::Succeed]);
    let first = client.call(install("first")).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &first).is_some()).await;

    let refused = client.call(install("second")).await;
    assert_eq!(failed(refused), "EarlierInstallFailed");
    let hosted =
        crate::install::install_existing_instance(&engine, over.id, true).await;
    assert!(hosted.is_err());
    assert_eq!(stub::left(over.id), 1);

    // The failed run itself is not refused.
    assert_eq!(client.call(install("first")).await.unwrap(), first);
    client
        .call(InstallPackToExistingInstanceResume {
            execution_id: first.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&first)).await;
    assert_eq!(stub::left(over.id), 0);
}

/// Both start while neither has failed, so only the one that waits can tell.
#[tokio::test]
async fn an_install_that_waited_for_one_that_failed_changes_nothing() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-queued").await;
    stub::installs(over.id, [Install::Fail, Install::Succeed]);
    let mut runs = Vec::new();
    engine
        .instance_locks
        .install(over.id, async {
            for run_id in ["one", "two"] {
                let install = InstallPackToExistingInstance {
                    run_id: run_id.into(),
                    ..over.install.clone()
                };
                let started = client
                    .call(InstallPackToExistingInstanceDiscard(install))
                    .await;
                runs.push(started.unwrap());
            }
        })
        .await;
    watch_until(&client, |rows| {
        runs.iter().all(|run| failed_with(rows, run).is_some())
    })
    .await;
    assert_eq!(stub::left(over.id), 1);
}

/// The one that failed keeps no backup, and undoing it puts the install stage back.
#[tokio::test]
async fn a_reinstall_that_waited_for_one_that_failed_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:reinstall-queued";
    add_instance(&engine, id, "queued").await;
    stub::installs(id, [Install::Fail, Install::Succeed]);
    let mut runs = Vec::new();
    engine
        .instance_locks
        .install(id, async {
            for run_id in ["one", "two"] {
                let install =
                    InstallExistingInstanceDiscard(reinstall(run_id, id));
                runs.push(client.call(install).await.unwrap());
            }
        })
        .await;
    watch_until(&client, |rows| {
        runs.iter().all(|run| failed_with(rows, run).is_some())
    })
    .await;
    assert_eq!(stub::left(id), 1);

    for execution_id in runs {
        client
            .call(CancelWorkflow {
                execution_id: execution_id.clone(),
            })
            .await
            .unwrap();
        watch_until(&client, gone(&execution_id)).await;
    }
    assert_eq!(
        stage(&engine, id).await,
        ::instances::InstanceInstallStage::Installed
    );
}

#[tokio::test]
async fn a_resumed_pack_install_restores_its_backup_before_trying_again() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let over = PackOver::new(&engine, dir.path(), "local:over-resume").await;
    stub::installs(over.id, [Install::Fail, Install::Succeed]);
    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(over.install.clone()))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;

    over.half_install();
    client
        .call(InstallPackToExistingInstanceResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    over.as_it_was();
    let backup = engine.directories.install_backups_dir().join(&execution_id);
    assert!(!backup.exists());
    assert_eq!(
        stage(&engine, over.id).await,
        ::instances::InstanceInstallStage::Installed
    );
}

#[tokio::test]
async fn a_cancelled_share_update_restores_its_backup() {
    let dir = tempfile::tempdir().unwrap();
    let engine = signed_in(dir.path(), &share_backend().await).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:apply";
    stub::installs(id, [Install::Succeed, Install::Fail]);
    let joined = client.call(CreateSharedInstanceDiscard(join(id))).await;
    watch_until(&client, gone(&joined.unwrap())).await;
    let instance = engine.directories.instances_dir().join("Friends");
    let write = |path: &str, text: &str| {
        let path = instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("mods/old.jar", "old");
    write("config/a.txt", "mine");
    write("saves/world/level.dat", "world");

    let apply = ApplyShare {
        run_id: "apply".into(),
        instance_id: id.into(),
        share: ShareVersion::Latest {},
    };
    let execution_id = client.call(ApplyShareDiscard(apply)).await.unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let backup = engine.directories.install_backups_dir().join(&execution_id);
    let backed_up = file_names(&backup);
    assert!(backed_up.contains(&"old.jar".to_owned()));
    assert!(backed_up.contains(&"a.txt".to_owned()));
    assert!(!backed_up.contains(&"level.dat".to_owned()));
    assert!(engine.workflows.runs.paused(id));

    write("mods/old.jar", "changed");
    write("mods/new.jar", "new");
    write("config/a.txt", "theirs");
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();
    assert_eq!(read("mods/old.jar").as_deref(), Some("old"));
    assert_eq!(read("mods/new.jar"), None);
    assert_eq!(read("config/a.txt").as_deref(), Some("mine"));
    assert_eq!(read("saves/world/level.dat").as_deref(), Some("world"));
    assert!(!backup.exists());
}

/// A server that never started has none of the folders its backup holds.
#[tokio::test]
async fn a_failed_update_of_an_empty_instance_is_retried_and_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let engine = signed_in(dir.path(), &share_backend().await).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:bare";
    stub::installs(id, [Install::Succeed, Install::Fail, Install::Fail]);
    let joined = client.call(CreateSharedInstanceDiscard(join(id))).await;
    watch_until(&client, gone(&joined.unwrap())).await;
    let instance = engine.directories.instances_dir().join("Friends");
    assert!(file_names(&instance).is_empty());

    let apply = ApplyShare {
        run_id: "bare".into(),
        instance_id: id.into(),
        share: ShareVersion::Latest {},
    };
    let execution_id = client.call(ApplyShareDiscard(apply)).await.unwrap();
    let failed = |rows: &BTreeMap<String, WorkflowRun>| {
        failed_with(rows, &execution_id).is_some()
    };
    watch_until(&client, failed).await;

    client
        .call(ApplyShareResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, |rows| stub::left(id) == 0 && failed(rows)).await;

    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert!(!engine.workflows.runs.paused(id));
}

#[tokio::test]
async fn a_cancelled_bulk_update_restores_only_the_content_folders() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:bulk";
    add_instance(&engine, id, "bulk").await;
    let instance = engine.directories.instances_dir().join("bulk");
    let write = |path: &str, text: &str| {
        let path = instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("mods/old.jar", "old");
    write("config/a.txt", "mine");
    // The plan, then the update.
    stub::installs(id, [Install::Succeed, Install::Fail]);
    let execution_id = client
        .call(BulkUpdateContentDiscard(bulk_update(id)))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;
    let backup = engine.directories.install_backups_dir().join(&execution_id);
    let backed_up = file_names(&backup);
    assert!(backed_up.contains(&"old.jar".to_owned()));
    assert!(!backed_up.contains(&"a.txt".to_owned()));

    write("mods/old.jar", "changed");
    write("mods/new.jar", "new");
    write("config/a.txt", "theirs");
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();
    assert_eq!(read("mods/old.jar").as_deref(), Some("old"));
    assert_eq!(read("mods/new.jar"), None);
    assert_eq!(read("config/a.txt").as_deref(), Some("theirs"));
    assert!(!backup.exists());
}

#[tokio::test]
async fn a_cancelled_update_of_a_server_restores_its_plugins_and_not_its_world()
{
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path().to_path_buf()).await;
    config.host = crate::Host::Core;
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:plugins";
    add_server(&engine, id, "plugins", 25565).await;
    let instance = engine.directories.instances_dir().join("plugins");
    let write = |path: &str, text: &str| {
        let path = instance.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    let addons = ["plugins/old.jar", "world/datapacks/old.zip"];
    let data = ["plugins/Old/data.yml", "world/level.dat"];
    for path in addons.iter().chain(&data) {
        write(path, "before");
    }
    // The plan, then the update.
    stub::installs(id, [Install::Succeed, Install::Fail]);
    let execution_id = client
        .call(BulkUpdateContentDiscard(bulk_update(id)))
        .await
        .unwrap();
    watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
        .await;

    for path in addons.iter().chain(&data) {
        write(path, "after");
    }
    write("plugins/new.jar", "after");
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    let read = |path: &str| std::fs::read_to_string(instance.join(path)).ok();
    for path in addons {
        assert_eq!(read(path).as_deref(), Some("before"), "{path}");
    }
    assert_eq!(read("plugins/new.jar"), None);
    for path in data {
        assert_eq!(read(path).as_deref(), Some("after"), "{path}");
    }
}

/// Version `id` of project `p`, whose file holds `body`, as Modrinth's API answers it.
fn modrinth_version(
    api: &str,
    id: &str,
    body: &str,
    published: &str,
) -> serde_json::Value {
    use sha1::Digest;

    serde_json::json!({
        "id": id, "project_id": "p", "author_id": "a", "name": id,
        "version_number": id, "version_type": "release", "status": "listed",
        "featured": false, "date_published": published, "downloads": 0,
        "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [],
        "files": [{
            "url": format!("{api}files/{id}.jar"), "filename": format!("a-{id}.jar"),
            "primary": true, "size": body.len(),
            "hashes": {
                "sha1": hex::encode(sha1::Sha1::digest(body)),
                "sha512": hex::encode(sha2::Sha512::digest(body)),
            },
        }],
    })
}

/// A server would open its world with the version it never got.
#[tokio::test]
async fn a_pack_that_never_downloaded_leaves_the_game_version_alone() {
    crate::install_crypto_provider();
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(api.clone());
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:undownloaded";
    add_instance(&engine, id, "undownloaded").await;
    std::fs::create_dir_all(
        engine.directories.instances_dir().join("undownloaded"),
    )
    .unwrap();
    let mut version =
        modrinth_version(&api, "v2", "pack", "2026-02-01T00:00:00Z");
    version["game_versions"] = serde_json::json!(["1.21.4"]);
    modrinth.answer("/v2/versions", 200, serde_json::json!([version]));
    modrinth.answer("/v2/files/v2.jar", 500, "down");
    let game_version = async || {
        let metadata =
            ::instances::commands::get_instance_metadata(id, &engine.pool)
                .await
                .unwrap()
                .unwrap();
        metadata.applied_content_set.game_version
    };
    assert_eq!(game_version().await, "1.21.1");

    let execution_id = client
        .call(InstallPackToExistingInstanceDiscard(
            InstallPackToExistingInstance {
                run_id: "undownloaded".into(),
                instance_id: id.into(),
                location: PackLocation::FromVersionId {
                    project_id: "p".into(),
                    version_id: "v2".into(),
                    title: "Pack".into(),
                    icon_url: None,
                },
            },
        ))
        .await
        .unwrap();
    let rows =
        watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
            .await;
    let error = failed_with(&rows, &execution_id).unwrap();
    assert!(error.cause.0.to_string().contains("500"), "{error:?}");
    client
        .call(CancelWorkflow {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(game_version().await, "1.21.1");
}

#[tokio::test]
async fn an_update_whose_download_failed_installs_on_retry() {
    use sha1::Digest;

    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(api.clone());
    let engine = Engine::new(config).await.unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:retry";
    add_instance(&engine, id, "retry").await;
    let mods = engine.directories.instances_dir().join("retry/mods");
    std::fs::create_dir_all(&mods).unwrap();
    std::fs::write(mods.join("a-1.jar"), "version 1").unwrap();
    let first =
        modrinth_version(&api, "v1", "version 1", "2026-01-01T00:00:00Z");
    modrinth.answer(
        "/v2/version_files",
        200,
        serde_json::json!({ hex::encode(sha1::Sha1::digest("version 1")): first }),
    );
    client
        .call(SyncContentFiles {
            instance_id: id.into(),
        })
        .await
        .unwrap();

    modrinth.answer(
        "/v2/versions",
        200,
        serde_json::json!([
            modrinth_version(&api, "v1", "version 1", "2026-01-01T00:00:00Z"),
            modrinth_version(&api, "v2", "version 2", "2026-02-01T00:00:00Z"),
        ]),
    );
    modrinth.answer("/v2/version_files/update_many", 200, "{}");
    modrinth.answer("/v2/files/v2.jar", 500, "down");

    let update = BulkUpdateContent {
        run_id: "retry".into(),
        instance_id: id.into(),
        updates: vec![ContentUpdate {
            project_path: "mods/a-1.jar".into(),
            version_id: "v2".into(),
        }],
    };
    let execution_id =
        client.call(BulkUpdateContentDiscard(update)).await.unwrap();
    let rows =
        watch_until(&client, |rows| failed_with(rows, &execution_id).is_some())
            .await;
    let error = failed_with(&rows, &execution_id).unwrap();
    assert_eq!(error.phase, InstallPhaseId::DownloadingContent);
    assert!(
        error.cause.0.to_string().contains("500"),
        "{:?}",
        error.cause
    );
    assert_eq!(file_names(&mods), ["a-1.jar"]);

    modrinth.answer("/v2/files/v2.jar", 200, "version 2");
    client
        .call(BulkUpdateContentResume {
            execution_id: execution_id.clone(),
        })
        .await
        .unwrap();
    watch_until(&client, gone(&execution_id)).await;
    assert_eq!(file_names(&mods), ["a-v2.jar"]);
    assert_eq!(
        std::fs::read_to_string(mods.join("a-v2.jar")).unwrap(),
        "version 2"
    );
}

/// What a version of the share holds: Modrinth versions `ids`.
pub(super) fn modrinth_content(ids: &[&str]) -> serde_json::Value {
    serde_json::json!({
        "modrinthIds": ids,
        "modpackId": null,
        "removedFiles": [],
        "gameVersion": "1.21.1",
        "loader": "fabric",
        "loaderVersion": "",
    })
}

/// A modpack whose one file, `mods/helper.jar`, Modrinth does not know.
fn helper_pack() -> Vec<u8> {
    use std::io::Write;

    let mut pack = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    pack.start_file("modrinth.index.json", options).unwrap();
    pack.write_all(br#"{"formatVersion":1,"game":"minecraft","versionId":"1","name":"Pack","dependencies":{"minecraft":"1.21.1"},"files":[]}"#).unwrap();
    pack.start_file("overrides/mods/helper.jar", options)
        .unwrap();
    pack.write_all(b"helper").unwrap();
    pack.finish().unwrap().into_inner()
}

/// An App signed in as the owner of `share`, whose latest version is `version`, holding `content`.
/// The backend refuses the version a push makes, once it was sent. Version `pack` on Modrinth is
/// [`helper_pack`].
async fn owners_app(
    dir: &std::path::Path,
    version: i32,
    content: serde_json::Value,
) -> (Arc<Engine>, FakeBackend) {
    use sha1::Digest;

    let modrinth = FakeModrinth::default();
    let api = modrinth.serve().await;
    let mut versions = ["v1", "v2", "own"].map(|id| {
        modrinth.answer(&format!("/v2/files/{id}.jar"), 200, id);
        modrinth_version(&api, id, id, "2026-01-01T00:00:00Z")
    });
    versions[2]["project_id"] = "q".into();
    let bytes = helper_pack();
    let mut pack = modrinth_version(&api, "pack", "", "2026-01-01T00:00:00Z");
    pack["project_id"] = "packs".into();
    pack["files"][0]["size"] = bytes.len().into();
    pack["files"][0]["hashes"] = serde_json::json!({
        "sha1": hex::encode(sha1::Sha1::digest(&bytes)),
        "sha512": hex::encode(sha2::Sha512::digest(&bytes)),
    });
    modrinth.answer_bytes("/v2/files/pack.jar", 200, bytes);
    let versions = [versions.as_slice(), &[pack]].concat();
    modrinth.answer("/v2/versions", 200, serde_json::json!(versions));
    modrinth.answer("/v2/version_files", 200, "{}");

    let fake = FakeBackend::default();
    for _ in 0..4 {
        fake.share_of::<GetShare>(true, version, content.clone());
    }
    fake.fail::<CreateVersion>(BackendError::Forbidden(BackendForbidden {
        reason: ForbiddenReason::SharingBlocked,
        message: "blocked".into(),
    }));
    let server = fake
        .server::<Owned>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<CreateVersion>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let mut config = config(dir.to_path_buf()).await;
    config.accounts = Some(AccountEndpoints::new(&url).unwrap());
    config.modrinth_api = Some(api);
    let engine = Engine::new(config).await.unwrap();
    engine.sessions.set_backend_session(Some(BackendSession {
        base_url: url.parse().unwrap(),
        bearer: "token".into(),
        kind: BackendSessionKind::User {
            user_id: "me".into(),
        },
    }));
    (engine, fake)
}

/// Puts version `id` of `project` in the instance, as `source` placed it.
async fn place(
    engine: &Engine,
    instance_id: &str,
    project: &str,
    id: &str,
    source: ContentSourceKind,
) {
    engine
        .content_files
        .add_project_bytes(
            instance_id,
            &format!("a-{id}.jar"),
            id.to_owned().into(),
            None,
            Some(::instances::ProjectType::Mod),
            source,
            Some(project),
            Some(id),
        )
        .await
        .unwrap();
}

/// Makes the instance its owner's copy of `share`, up to date with `version`.
async fn own(
    engine: &Engine,
    instance_id: &str,
    link: &::instances::InstanceLink,
    version: i32,
) {
    engine
        .pool
        .with_transaction(async |tx| {
            instance_rows::upsert_instance_link(instance_id, link, tx).await
        })
        .await
        .unwrap();
    ::instances::commands::attach_shared_instance(
        instance_id,
        ::instances::SharedInstanceAttachmentInput {
            id: "share".into(),
            role: ::instances::SharedInstanceRole::Owner,
            restored_from_remote: false,
            manager_id: None,
            server_manager_name: None,
            server_manager_icon_url: None,
            linked_user_id: Some("me".into()),
            status: ::instances::ContentSetSyncStatus::UpToDate,
            applied_version: Some(version),
            applied_backtrack_version: None,
            latest_version: Some(version),
        },
        &engine.pool,
    )
    .await
    .unwrap();
}

/// The Modrinth versions a push of the instance sends.
async fn pushed_ids(
    engine: &Engine,
    fake: &FakeBackend,
    instance_id: &str,
) -> Vec<String> {
    let pushed = crate::api::instance::publish_shared_instance(
        engine,
        instance_id,
        vec![],
        vec![],
        None,
        &|_, _| {},
    )
    .await;
    let calls = fake.calls();
    let made = calls
        .iter()
        .find(|call| call.tag == "CreateVersion")
        .unwrap_or_else(|| panic!("nothing was pushed: {pushed:?}"));
    // No files were pushed, so only the preview comes before the manifest.
    let preview = made.payload["preview"].as_u64().unwrap() as usize;
    let manifest = &made.attachment.as_ref().unwrap()[preview..];
    let manifest: serde_json::Value = serde_json::from_slice(manifest).unwrap();
    let ids = &manifest["content"]["modrinthIds"];
    let mut ids: Vec<String> = serde_json::from_value(ids.clone())
        .unwrap_or_else(|error| panic!("{error}: {manifest}"));
    ids.sort_unstable();
    ids
}

/// The bug these two guard: a push left out what an install of the share had placed, so friends
/// who updated lost those mods.
#[tokio::test]
async fn an_owners_push_after_restoring_a_version_holds_what_it_restored() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, fake) =
        owners_app(dir.path(), 2, modrinth_content(&["v2"])).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:owner";
    add_instance(&engine, id, "owner").await;
    std::fs::create_dir_all(engine.directories.instances_dir().join("owner"))
        .unwrap();
    // As an earlier restore left it. Its first one installs Minecraft again.
    let link = ::instances::InstanceLink::SharedInstance {
        modpack_project_id: None,
        modpack_version_id: None,
    };
    own(&engine, id, &link, 2).await;
    place(&engine, id, "p", "v2", ContentSourceKind::Local).await;
    for (version, pushed) in [(1, "v1"), (2, "v2")] {
        let entry = serde_json::json!({
            "version": version,
            "created": 0,
            "content": modrinth_content(&[pushed]),
            "files": [],
            "diffs": [],
        });
        sqlx::query(
            "INSERT INTO share_history (share_id, version, entry)
             VALUES ('share', ?, ?)",
        )
        .bind(version)
        .bind(entry.to_string())
        .execute(&engine.pool)
        .await
        .unwrap();
    }

    let restore = ApplyShare {
        run_id: "restore".into(),
        instance_id: id.into(),
        share: ShareVersion::Kept { version: 1 },
    };
    let execution_id = client.call(ApplyShareDiscard(restore)).await.unwrap();
    let rows = watch_until(&client, |rows| {
        !rows.contains_key(&execution_id)
            || failed_with(rows, &execution_id).is_some()
    })
    .await;
    let failed = failed_with(&rows, &execution_id);
    assert!(failed.is_none(), "{failed:?}");
    let mods = engine.directories.instances_dir().join("owner/mods");
    assert_eq!(file_names(&mods), ["a-v1.jar"]);

    assert_eq!(pushed_ids(&engine, &fake, id).await, ["v1"]);
}

#[tokio::test]
async fn an_owners_push_from_a_second_computer_holds_the_whole_share() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, fake) =
        owners_app(dir.path(), 1, modrinth_content(&["v1"])).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:second";
    stub::installs(id, [Install::Succeed]);
    let joined = client.call(CreateSharedInstanceDiscard(join(id))).await;
    watch_until(&client, gone(&joined.unwrap())).await;
    // The install, which the stub leaves out, and then a mod of the owner's.
    place(&engine, id, "p", "v1", ContentSourceKind::SharedInstance).await;
    place(&engine, id, "q", "own", ContentSourceKind::Local).await;

    assert_eq!(pushed_ids(&engine, &fake, id).await, ["own", "v1"]);
}

#[tokio::test]
async fn a_share_provides_the_files_of_the_modpack_it_was_made_from() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, _fake) =
        owners_app(dir.path(), 1, modrinth_content(&["v1"])).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:member";
    stub::installs(id, [Install::Succeed]);
    let friends = CreateSharedInstance {
        manager_id: Some("friend".into()),
        ..join(id)
    };
    let joined = client.call(CreateSharedInstanceDiscard(friends)).await;
    watch_until(&client, gone(&joined.unwrap())).await;
    place(&engine, id, "p", "v1", ContentSourceKind::SharedInstance).await;
    place(&engine, id, "q", "pack", ContentSourceKind::ModrinthModpack).await;
    place(&engine, id, "r", "own", ContentSourceKind::Local).await;

    let provided =
        crate::api::instance::get_linked_modpack_content_counts(&engine, id)
            .await
            .unwrap();
    assert_eq!(provided[&::instances::ProjectType::Mod], 2);
}

#[tokio::test]
async fn an_owner_sees_the_mods_an_install_of_their_share_placed() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, _fake) =
        owners_app(dir.path(), 1, modrinth_content(&["v1"])).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let id = "local:mine";
    stub::installs(id, [Install::Succeed]);
    let joined = client.call(CreateSharedInstanceDiscard(join(id))).await;
    watch_until(&client, gone(&joined.unwrap())).await;
    place(&engine, id, "p", "v1", ContentSourceKind::SharedInstance).await;

    let listed = engine
        .modrinth_content
        .list_content(id, None, Freshness::Any)
        .await
        .unwrap();
    let paths = listed.iter().map(|item| &item.file_path);
    assert_eq!(paths.collect::<Vec<_>>(), ["mods/a-v1.jar"]);
}

#[tokio::test]
async fn a_push_lists_a_modpacks_own_file_only_once_it_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let mut content = modrinth_content(&["pack"]);
    content["modpackId"] = "pack".into();
    let (engine, _fake) = owners_app(dir.path(), 1, content).await;
    let id = "local:packed";
    add_instance(&engine, id, "packed").await;
    let link = ::instances::InstanceLink::ModrinthModpack {
        project_id: "packs".into(),
        version_id: "pack".into(),
    };
    own(&engine, id, &link, 1).await;
    engine
        .content_files
        .add_project_bytes(
            id,
            "helper.jar",
            "helper".into(),
            None,
            Some(::instances::ProjectType::Mod),
            ContentSourceKind::ModrinthModpack,
            None,
            None,
        )
        .await
        .unwrap();
    let changed_files = async || {
        let preview =
            crate::api::instance::get_shared_instance_publish_preview(
                &engine, id,
            )
            .await
            .unwrap()
            .unwrap();
        let files = preview.diffs.into_iter().filter_map(|diff| diff.file_name);
        files.collect::<std::collections::BTreeSet<_>>()
    };
    assert!(changed_files().await.is_empty());

    engine
        .content_files
        .remove_project(id, "mods/helper.jar")
        .await
        .unwrap();
    let mods = engine.directories.instances_dir().join("packed/mods");
    std::fs::write(mods.join("by-hand.jar"), "by hand").unwrap();
    let changed = changed_files().await;
    assert_eq!(Vec::from_iter(changed), ["by-hand.jar", "helper.jar"]);
}

/// As after an import, which links the modpack without reading it.
#[tokio::test]
async fn the_first_push_of_a_modpack_never_read_here_lists_the_owners_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut content = modrinth_content(&["pack"]);
    content["modpackId"] = "pack".into();
    let (engine, _fake) = owners_app(dir.path(), 1, content).await;
    let id = "local:never-read";
    add_instance(&engine, id, "never-read").await;
    let link = ::instances::InstanceLink::ModrinthModpack {
        project_id: "packs".into(),
        version_id: "pack".into(),
    };
    own(&engine, id, &link, 1).await;
    let mods = engine.directories.instances_dir().join("never-read/mods");
    std::fs::create_dir_all(&mods).unwrap();
    std::fs::write(mods.join("by-hand.jar"), "by hand").unwrap();

    let preview =
        crate::api::instance::get_shared_instance_publish_preview(&engine, id)
            .await
            .unwrap()
            .unwrap();
    let listed = |name: &str| {
        let mut names = preview
            .diffs
            .iter()
            .filter_map(|diff| diff.file_name.as_deref());
        names.any(|listed| listed == name)
    };
    assert!(listed("by-hand.jar"));
}
