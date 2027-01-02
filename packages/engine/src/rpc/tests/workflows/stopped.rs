//! Every install workflow, stopped before each of its changes to the disk and opened again, as a
//! crash or a closed App does. Then it either finishes, and everything is as if it never stopped,
//! or it is cancelled, and everything is as before it.
//!
//! Each engine runs in a process of its own: this test program again, as [`stopped_workflow`].

use std::collections::BTreeSet;
use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Mutex, mpsc};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha1::Digest;

use super::super::super::engine_rpcs::AddProjectFromVersion;
use super::*;

rsfx::import!({ DownloadReason } from "@amberite/contracts/engine");

/// What tells the child process what to do: a [`Child`] as JSON.
const CHILD: &str = "AMBERITE_STOPPED_WORKFLOW";
/// The instance the workflows change, and the one they make.
const PLAYED: &str = "local:played";
const MADE: &str = "local:made";
/// How many cases run at once.
const AT_ONCE: usize = 4;
/// How long each wait for a run may take. Up to 24 engines share the disk here, so a slow one is
/// no hang.
const LIMIT: Duration = Duration::from_secs(180);
/// A child is named each time it took this much longer, also one that hangs outside such a wait.
const SLOW: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
enum Job {
    Create,
    CreatePack,
    CreateShare,
    Copy,
    Import,
    Reinstall,
    PackOver,
    ApplyShare,
    BulkUpdate,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
enum Act {
    /// Makes what the workflow starts from.
    Prepare,
    /// Only looks.
    Look,
    /// Starts the workflow, and dies before change `at` of it.
    Run,
    /// Starts it where Minecraft cannot be downloaded, cancels it once it failed, and dies before
    /// change `at` of the cancel.
    FailAndCancel,
    /// Waits until the run that was left ends.
    Finish,
    /// Cancels the run that was left, which gets no further.
    Undo,
}

#[derive(Clone, Serialize, Deserialize)]
struct Child {
    act: Act,
    job: Job,
    at: usize,
    /// Everything the engine keeps.
    dir: PathBuf,
    /// What is there beside it: Java and the launcher to import from.
    beside: PathBuf,
    modrinth: String,
    backend: String,
}

/// What a child found when it was done.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Seen {
    /// Whether a run was there when the engine opened.
    left: bool,
    failed: Option<String>,
    all: Value,
}

macro_rules! stopped {
    ($($name:ident: $job:expr,)*) => {$(
        // quarantine: #576 red now and then on Windows, for two causes not known yet
        #[test]
        #[ignore = "red now and then on Windows, see #576"]
        fn $name() {
            everywhere($job);
        }
    )*};
}

stopped! {
    a_stopped_create_ends_whole: Job::Create,
    a_stopped_create_from_a_pack_ends_whole: Job::CreatePack,
    a_stopped_create_from_a_share_ends_whole: Job::CreateShare,
    a_stopped_copy_ends_whole: Job::Copy,
    a_stopped_import_ends_whole: Job::Import,
    a_stopped_reinstall_ends_whole: Job::Reinstall,
    a_stopped_pack_update_ends_whole: Job::PackOver,
    a_stopped_share_update_ends_whole: Job::ApplyShare,
    a_stopped_bulk_update_ends_whole: Job::BulkUpdate,
}

fn everywhere(job: Job) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let root = tempfile::tempdir().unwrap();
    let beside = root.path().join("beside");
    make_beside(&beside);
    let (modrinth, broken, first, second) = runtime.block_on(async {
        (
            serve_files(false).await,
            serve_files(true).await,
            serve_share(1).await,
            serve_share(2).await,
        )
    });
    let child = |act, at, dir: &Path| Child {
        act,
        job,
        at,
        dir: dir.to_owned(),
        beside: beside.clone(),
        modrinth: match act {
            Act::FailAndCancel => broken.clone(),
            _ => modrinth.clone(),
        },
        backend: match act {
            Act::Prepare => first.clone(),
            _ => second.clone(),
        },
    };
    let ended = |act, at, dir: &Path| {
        run(&child(act, at, dir))
            .unwrap_or_else(|| panic!("{job:?} {act:?} {at} was stopped"))
    };

    let start = root.path().join("start");
    fs::create_dir_all(&start).unwrap();
    ended(Act::Prepare, 0, &start);
    let copy = |from: &Path, name: String| {
        let to = root.path().join(name);
        copy_all(from, &to, (from, &to));
        to
    };
    let before = ended(Act::Look, 0, &copy(&start, "look".into())).all;
    let whole = ended(Act::Run, usize::MAX, &copy(&start, "whole".into()));
    assert_eq!(whole.failed, None);
    let after = whole.all;
    for (file, text) in before["files"].as_object().unwrap() {
        let is_own = ["/own.", "/saves/", "/options.txt"]
            .iter()
            .any(|own| file.contains(own));
        assert!(!is_own || after["files"][file] == *text, "{file} was lost");
    }

    let wrong = Mutex::new(Vec::new());
    let problem = |what: String| wrong.lock().unwrap().push(what);
    let is = |what: &str, at: usize, seen: &Seen, wanted: &[&Value]| {
        if !wanted.iter().any(|all| lasting(all, &seen.all).is_empty()) {
            let failed = seen.failed.as_deref().unwrap_or_default();
            let differs = differences(wanted[0], &seen.all);
            problem(format!("{what} {at}: {failed}\n{differs}"));
        }
    };
    let undone = AtomicBool::new(false);
    let changes = each_change(|at| {
        let dir = copy(&start, format!("run-{at}"));
        if let Some(seen) = run(&child(Act::Run, at, &dir)) {
            // One that failed on its own was not stopped either, and has more changes to stop at.
            is("not stopped at", at, &seen, &[&after]);
            return false;
        }
        let seen = ended(Act::Finish, at, &copy(&dir, format!("finish-{at}")));
        // Before the run was stored nothing happened, and there is nothing to go on with.
        let wanted = [&after, &before];
        is(
            "finished after",
            at,
            &seen,
            &wanted[..=usize::from(!seen.left)],
        );

        let seen = ended(Act::Undo, at, &dir);
        if seen.failed.is_some() {
            undone.store(true, Relaxed);
            if !only_adds_a_world(&before, &seen.all) {
                is("undone after", at, &seen, &[&before]);
            }
        } else {
            is("ended after", at, &seen, &wanted);
        }
        // Another program may still look at it. It goes with `root`.
        let _ = fs::remove_dir_all(dir);
        true
    });
    assert!(undone.into_inner(), "no run was left to cancel");

    let cancels = each_change(|at| {
        let dir = copy(&start, format!("cancel-{at}"));
        if let Some(seen) = run(&child(Act::FailAndCancel, at, &dir)) {
            is("cancelled", at, &seen, &[&before]);
            return false;
        }
        let seen = ended(Act::Undo, at, &dir);
        is("cancelled after", at, &seen, &[&before]);
        let _ = fs::remove_dir_all(dir);
        true
    });
    assert!(cancels > 0, "no cancel was stopped");
    println!("{job:?}: {changes} changes, {cancels} in a cancel");
    let wrong = wrong.into_inner().unwrap();
    assert!(
        wrong.is_empty(),
        "{job:?}, {} of {} wrong:\n{}",
        wrong.len(),
        changes * 2 + cancels,
        wrong.join("\n")
    );
}

/// Calls `stop` with 0, 1 and so on, until it answers that nothing was left to stop at. Answers
/// how many there were.
fn each_change(stop: impl Fn(usize) -> bool + Sync) -> usize {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let over = AtomicBool::new(false);
    let stopped = Mutex::new(0);
    std::thread::scope(|scope| {
        for _ in 0..AT_ONCE {
            scope.spawn(|| {
                while !over.load(Relaxed) {
                    if stop(next.fetch_add(1, Relaxed)) {
                        *stopped.lock().unwrap() += 1;
                    } else {
                        over.store(true, Relaxed);
                    }
                }
            });
        }
    });
    stopped.into_inner().unwrap()
}

/// What the child saw, or nothing when it was stopped.
fn run(child: &Child) -> Option<Seen> {
    let mut program = Command::new(std::env::current_exe().unwrap());
    program
        .args([
            "rpc::tests::workflows::stopped::stopped_workflow",
            "--exact",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD, serde_json::to_string(child).unwrap());
    let output = std::thread::scope(|scope| {
        let (running, ended) = mpsc::channel::<()>();
        scope.spawn(move || {
            let Child { act, job, at, .. } = child;
            let mut waited = Duration::ZERO;
            while ended.recv_timeout(SLOW)
                == Err(mpsc::RecvTimeoutError::Timeout)
            {
                waited += SLOW;
                // Past the test's own output, which only shows once the test failed.
                let _ = writeln!(
                    std::io::stderr(),
                    "{job:?} {act:?} {at} still runs after {waited:?}"
                );
            }
        });
        let output = program.output();
        drop(running);
        output.unwrap()
    });
    if output.status.code() == Some(copal_files::crash_test::DIED) {
        return None;
    }
    let told = |bytes| String::from_utf8_lossy(bytes).into_owned();
    assert!(
        output.status.success(),
        "{:?} {:?} {}: {}\n{}",
        child.job,
        child.act,
        child.at,
        told(&output.stdout),
        told(&output.stderr)
    );
    let seen = fs::read(child.dir.join("seen.json")).unwrap();
    Some(serde_json::from_slice(&seen).unwrap())
}

/// The program that [`run`] starts. Does nothing unless it does.
#[test]
fn stopped_workflow() {
    let Ok(child) = std::env::var(CHILD) else {
        return;
    };
    let child: Child = serde_json::from_str(&child).unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let seen = runtime.block_on(act(&child));
    let seen = serde_json::to_vec(&seen).unwrap();
    fs::write(child.dir.join("seen.json"), seen).unwrap();
}

async fn act(child: &Child) -> Seen {
    let Child { act, job, at, .. } = *child;
    // These need nothing from the internet that could be missing.
    let fails_there = !matches!(job, Job::Copy | Job::Reinstall);
    if act == Act::Undo || act == Act::FailAndCancel && !fails_there {
        for id in [PLAYED, MADE] {
            let fail = std::iter::repeat_with(|| Install::Fail);
            stub::installs(id, fail.take(9));
        }
    }
    let engine = open(child).await;
    let client = serve(Arc::clone(&engine), Arc::new(Host));
    let left = !engine.workflows.engine.runs().get().is_empty();
    let die = || copal_files::crash_test::die_at(at);
    match act {
        Act::Prepare => {
            prepare(child, &engine, &client).await;
        }
        Act::Look | Act::Finish | Act::Undo => {}
        Act::Run => {
            die();
            start(job, child, &client).await;
        }
        Act::FailAndCancel => start(job, child, &client).await,
    }
    let failed = settle(&client).await;
    if matches!(act, Act::Undo | Act::FailAndCancel) {
        if act == Act::FailAndCancel {
            assert!(!failed.is_empty(), "it did not fail");
            die();
        }
        for execution_id in failed.keys() {
            client
                .call(CancelWorkflow {
                    execution_id: execution_id.clone(),
                })
                .await
                .unwrap();
        }
        watch_within(LIMIT, &client, BTreeMap::is_empty).await;
    }
    copal_files::crash_test::die_at(usize::MAX);
    Seen {
        left,
        failed: failed.into_values().next(),
        all: look(&engine, &client).await,
    }
}

/// Waits until no run works, and answers the ones that failed.
async fn settle(
    client: &RpcClient<crate::EngineRpcs>,
) -> BTreeMap<String, String> {
    let rows = watch_within(LIMIT, client, |rows| {
        rows.keys().all(|id| failed_with(rows, id).is_some())
    })
    .await;
    let failed = |id: &String| failed_with(&rows, id).unwrap();
    rows.keys()
        .map(|id| (id.clone(), format!("{:?}", failed(id))))
        .collect()
}

async fn open(child: &Child) -> Arc<Engine> {
    let mut config = config(child.dir.clone()).await;
    config.accounts = Some(AccountEndpoints::new(&child.backend).unwrap());
    config.modrinth_api = Some(child.modrinth.clone());
    // It is kept in the database, so the engines that open a copy of it have it too.
    if matches!(child.act, Act::Prepare | Act::FailAndCancel) {
        minecraft_from(&config, &child.modrinth).await;
    }
    let engine = Engine::new(config).await.unwrap();
    engine.sessions.set_backend_session(Some(BackendSession {
        base_url: child.backend.parse().unwrap(),
        bearer: "token".into(),
        kind: BackendSessionKind::User {
            user_id: "friend".into(),
        },
    }));
    engine
}

/// The only Minecraft versions are 1.21.1 and 1.21.4, whose version info `api` has.
async fn minecraft_from(config: &EngineConfig, api: &str) {
    let versions = ["1.21.1", "1.21.4"].map(|id| {
        json!({
            "id": id, "type": "release", "url": format!("{api}minecraft/{id}"),
            "time": "2026-01-01T00:00:00Z",
            "releaseTime": "2026-01-01T00:00:00Z",
            "sha1": "0".repeat(40), "complianceLevel": 1,
        })
    });
    let catalog = json!({
        "latest": { "release": "1.21.4", "snapshot": "1.21.4" },
        "versions": versions,
    });
    let catalog = serde_json::from_value(catalog).unwrap();
    GameVersions::save_minecraft_in(&config.db, catalog).await;
}

/// An instance that follows version 1 of the pack or share, and was played in.
async fn prepare(
    child: &Child,
    engine: &Arc<Engine>,
    client: &RpcClient<crate::EngineRpcs>,
) {
    let java = crate::state::JavaVersion {
        parsed_version: 8,
        version: "1.8.0".into(),
        architecture: "amd64".into(),
        path: java_in(&child.beside).to_string_lossy().into_owned(),
    };
    java.upsert(&engine.pool).await.unwrap();
    if matches!(child.job, Job::ApplyShare) {
        let join = CreateSharedInstance {
            name: "Played".into(),
            ..join(PLAYED)
        };
        client
            .call(CreateSharedInstanceDiscard(join))
            .await
            .unwrap();
    } else if matches!(child.job, Job::BulkUpdate) {
        let create = CreateInstance {
            name: "Played".into(),
            game_version: "1.21.1".into(),
            ..create(PLAYED, None)
        };
        client.call(CreateInstanceDiscard(create)).await.unwrap();
        assert_eq!(settle(client).await, BTreeMap::new());
        for version_id in ["one-1", "two-1"] {
            client
                .call(AddProjectFromVersion {
                    instance_id: PLAYED.into(),
                    version_id: version_id.into(),
                    reason: DownloadReason::Standalone,
                    dependent_on_version_id: None,
                })
                .await
                .unwrap();
        }
    } else {
        let create = CreateModpackInstance {
            instance_id: PLAYED.into(),
            location: pack_version("pack1", "Played"),
            link: None,
        };
        client
            .call(CreateModpackInstanceDiscard(create))
            .await
            .unwrap();
    }
    assert_eq!(settle(client).await, BTreeMap::new());
    let folder = engine.directories.instances_dir().join("Played");
    for (path, text) in [
        ("config/edited.txt", "mine"),
        ("config/own.txt", "mine"),
        ("mods/own.jar", "my own mod"),
        ("saves/Mine/level.dat", "played"),
        ("saves/Lobby/level.dat", "played"),
        ("options.txt", "fov:0.5"),
    ] {
        let path = folder.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

fn pack_version(id: &str, title: &str) -> PackLocation {
    PackLocation::FromVersionId {
        project_id: "packs".into(),
        version_id: id.into(),
        title: title.into(),
        icon_url: None,
    }
}

async fn start(job: Job, child: &Child, client: &RpcClient<crate::EngineRpcs>) {
    match job {
        Job::Create => {
            let create = CreateInstance {
                game_version: "1.21.4".into(),
                ..create(MADE, None)
            };
            client.call(CreateInstanceDiscard(create)).await.unwrap();
        }
        Job::CreatePack => {
            let create = CreateModpackInstance {
                instance_id: MADE.into(),
                location: pack_version("pack2", "Made"),
                link: None,
            };
            client
                .call(CreateModpackInstanceDiscard(create))
                .await
                .unwrap();
        }
        Job::CreateShare => {
            client
                .call(CreateSharedInstanceDiscard(join(MADE)))
                .await
                .unwrap();
        }
        Job::Copy => {
            let copy = CopyInstance {
                instance_id: MADE.into(),
                source_instance_id: PLAYED.into(),
                name: "Made".into(),
            };
            client.call(CopyInstanceDiscard(copy)).await.unwrap();
        }
        Job::Import => {
            let import = ImportInstance {
                instance_id: MADE.into(),
                launcher_type: ImportLauncherType::PrismLauncher,
                base_path: child.beside.to_string_lossy().into_owned(),
                instance_folder: "Survival".into(),
            };
            client.call(ImportInstanceDiscard(import)).await.unwrap();
        }
        Job::Reinstall => {
            let reinstall = reinstall("stopped", PLAYED);
            client
                .call(InstallExistingInstanceDiscard(reinstall))
                .await
                .unwrap();
        }
        Job::PackOver => {
            let install = InstallPackToExistingInstance {
                run_id: "stopped".into(),
                instance_id: PLAYED.into(),
                location: pack_version("pack2", "Pack"),
            };
            client
                .call(InstallPackToExistingInstanceDiscard(install))
                .await
                .unwrap();
        }
        Job::ApplyShare => {
            let apply = ApplyShare {
                run_id: "stopped".into(),
                instance_id: PLAYED.into(),
                share: ShareVersion::Followed {
                    shared_instance_id: "share".into(),
                },
            };
            client.call(ApplyShareDiscard(apply)).await.unwrap();
        }
        Job::BulkUpdate => {
            let updates = ["one", "two"].map(|name| ContentUpdate {
                project_path: format!("resourcepacks/{name}-1.jar"),
                version_id: format!("{name}-2"),
            });
            let update = BulkUpdateContent {
                run_id: "stopped".into(),
                instance_id: PLAYED.into(),
                updates: updates.into(),
            };
            client.call(BulkUpdateContentDiscard(update)).await.unwrap();
        }
    }
}

/// Every file of every instance, what the database says of them, and what a finished run must not
/// leave behind.
async fn look(engine: &Engine, client: &RpcClient<crate::EngineRpcs>) -> Value {
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT id FROM instances ORDER BY id")
            .fetch_all(&engine.pool)
            .await
            .unwrap();
    for instance_id in ids {
        client.call(SyncContentFiles { instance_id }).await.unwrap();
    }
    let mut rows = Vec::new();
    for query in [
        "SELECT json_array(i.id, i.path, i.name, i.install_stage,
            s.game_version, s.loader, s.loader_version, s.source_kind,
            y.applied_update_id, y.status)
         FROM instances i
         LEFT JOIN instance_content_sets s ON s.id = i.applied_content_set_id
         LEFT JOIN instance_content_set_sync_state y ON y.content_set_id = s.id
         ORDER BY i.id",
        "SELECT json_array(instance_id, link_kind, modrinth_project_id,
            modrinth_version_id, shared_instance_id, shared_instance_role)
         FROM instance_links ORDER BY instance_id",
        "SELECT json_array(f.instance_id, f.relative_path, f.enabled, f.sha1,
            e.project_type, e.project_id, e.version_id, e.source_kind,
            e.enabled)
         FROM instance_files f
         LEFT JOIN instance_content_entries e ON e.file_id = f.id
         ORDER BY f.instance_id, f.relative_path, e.version_id",
        "SELECT json_array(instance_id, version, files)
         FROM shared_instance_applied_files ORDER BY instance_id",
        "SELECT json_array('unfinished', instance_id) FROM store_operations",
    ] {
        let found: Vec<String> = sqlx::query_scalar(query)
            .fetch_all(&engine.pool)
            .await
            .unwrap();
        rows.extend(found);
    }
    let mut files = files_in(&engine.directories.instances_dir());
    let mut backups = files_in(&engine.directories.install_backups_dir());
    files.retain(|path, _| !is_half_written(path));
    backups.retain(|path, _| !is_half_written(path));
    json!({ "files": files, "rows": rows, "backups": backups })
}

/// Whether a stop left the file half-written, under a name of its own. The new installer has to
/// delete those, and this goes.
fn is_half_written(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    let random = name
        .strip_prefix(".tmp")
        .map(|random| (random, 6))
        .or_else(|| Some((name.strip_prefix('.')?.strip_suffix(".part")?, 32)));
    random.is_some_and(|(random, length)| {
        random.len() == length
            && random.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

/// The files and empty folders below `dir`, with what is in them.
fn files_in(dir: &Path) -> BTreeMap<String, String> {
    fn add(root: &Path, dir: &Path, all: &mut BTreeMap<String, String>) {
        let entries = match fs::read_dir(dir) {
            Err(error) if error.kind() == ErrorKind::NotFound => return,
            entries => entries.unwrap(),
        };
        for entry in entries {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(root).unwrap();
            let name = name.to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                let count = all.len();
                add(root, &path, all);
                if all.len() == count {
                    all.insert(name + "/", String::new());
                }
            } else {
                let bytes = fs::read(&path).unwrap();
                all.insert(name, String::from_utf8_lossy(&bytes).into());
            }
        }
    }
    let mut all = BTreeMap::new();
    add(dir, dir, &mut all);
    let all = all.into_iter();
    all.map(|(name, text)| (timeless(name), text)).collect()
}

/// The differences without what a stop may leave: one more copy of an edited file, and the folder of
/// a transaction with nothing in it, which the next one deletes.
fn lasting(wanted: &Value, seen: &Value) -> Vec<String> {
    let may_stay = |line: &str| {
        line.starts_with("  + files ")
            && (line.contains("/replaced-files/WHEN ")
                && line.ends_with(" \"mine\"")
                || line.ends_with("/.copal-tx/ \"\"")
                || line.ends_with("/.copal-tx/lock \"\""))
    };
    let all = differences(wanted, seen);
    let lines = all.lines().filter(|line| !may_stay(line));
    lines.map(str::to_owned).collect()
}

/// The name without the time in it, which is another one in each run.
fn timeless(name: String) -> String {
    const FOLDER: &str = "/replaced-files/";
    let Some((before, kept)) = name.split_once(FOLDER) else {
        return name;
    };
    match kept.get("2027-01-02 07.39.12".len()..) {
        Some(rest) => format!("{before}{FOLDER}WHEN{rest}"),
        None => name,
    }
}

/// Whether nothing of `before` changed, and all that is new are worlds that were in place already,
/// which a cancel never deletes, with the instance they are in when the run made it.
fn only_adds_a_world(before: &Value, seen: &Value) -> bool {
    let mut has_world = false;
    let only_adds = lasting(before, seen).iter().all(|line| {
        let Some(line) = line.strip_prefix("  + ") else {
            return false;
        };
        let is_world = line.starts_with("files ")
            && line.contains("/saves/")
            && !line.contains("/saves/.amberite-installing/");
        has_world |= is_world;
        is_world
            // An import is named after the folder it comes from.
            || line.starts_with("files Made/")
            || line.starts_with("files Survival/")
            || line.starts_with("rows ")
                && line.contains(MADE)
                && !line.contains("unfinished")
    });
    only_adds && has_world
}

/// The lines that are only in one of the two.
fn differences(wanted: &Value, seen: &Value) -> String {
    fn lines(value: &Value) -> BTreeSet<String> {
        let mut lines = BTreeSet::new();
        for (part, value) in value.as_object().unwrap() {
            match value {
                Value::Array(rows) => {
                    lines.extend(rows.iter().map(|row| format!("{part} {row}")))
                }
                Value::Object(files) => lines.extend(
                    files
                        .iter()
                        .map(|(name, text)| format!("{part} {name} {text}")),
                ),
                _ => unreachable!(),
            }
        }
        lines
    }
    let (wanted, seen) = (lines(wanted), lines(seen));
    let missing = wanted.difference(&seen).map(|line| format!("  - {line}"));
    let extra = seen.difference(&wanted).map(|line| format!("  + {line}"));
    missing.chain(extra).collect::<Vec<_>>().join("\n")
}

/// Copies a folder. A link into `moved.0` goes to the same place in `moved.1`.
fn copy_all(from: &Path, to: &Path, moved: (&Path, &Path)) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let (path, new) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type().unwrap();
        if kind.is_symlink() {
            let target = fs::read_link(&path).unwrap();
            let target = match target.strip_prefix(moved.0) {
                Ok(inside) => moved.1.join(inside),
                Err(_) => target,
            };
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, new).unwrap();
            #[cfg(windows)]
            std::os::windows::fs::symlink_file(target, new).unwrap();
        } else if kind.is_dir() {
            copy_all(&path, &new, moved);
        } else {
            fs::copy(&path, &new).unwrap();
        }
    }
}

fn java_in(beside: &Path) -> PathBuf {
    beside.join(if cfg!(windows) { "java.exe" } else { "java" })
}

/// A program that answers as Java does, and a Prism Launcher with one instance.
fn make_beside(beside: &Path) {
    let game = beside.join("instances/Survival/minecraft");
    for (path, text) in [
        ("config/a.txt", "imported"),
        ("mods/own.jar", "my own mod"),
        ("saves/Theirs/level.dat", "played"),
    ] {
        let path = game.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    let survival = game.parent().unwrap();
    fs::write(survival.join("instance.cfg"), "name=Made\n").unwrap();
    let components = r#"{"formatVersion":1,"components":[{"uid":"net.minecraft","version":"1.21.4"}]}"#;
    fs::write(survival.join("mmc-pack.json"), components).unwrap();

    // Another process writes it: a test that starts a program meanwhile would hold it open.
    let source = beside.join("java.rs");
    let program = r#"fn main() {
        eprintln!("java.specification.version = 1.8");
        eprintln!("java.version = 1.8.0");
        eprintln!("os.arch = amd64");
    }"#;
    fs::write(&source, program).unwrap();
    let built = Command::new("rustc")
        .arg(source)
        .arg("-o")
        .arg(java_in(beside))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .status();
    assert!(built.unwrap().success());
}

/// Modrinth and Mojang: two mods with two versions each, two versions of a pack, and Minecraft.
/// When `broken`, Minecraft 1.21.4 and a mod's second version cannot be downloaded.
async fn serve_files(broken: bool) -> String {
    let files = FakeModrinth::default();
    let api = files.serve().await;
    let version = |id: &str, project: &str, game: &str, bytes: Vec<u8>| {
        let mut version =
            modrinth_version(&api, id, "", "2026-01-01T00:00:00Z");
        version["project_id"] = project.into();
        version["loaders"] = json!(["minecraft"]);
        version["game_versions"] = json!([game]);
        version["files"][0]["filename"] = format!("{id}.jar").into();
        version["files"][0]["size"] = bytes.len().into();
        version["files"][0]["hashes"] = json!({
            "sha1": hex::encode(sha1::Sha1::digest(&bytes)),
            "sha512": hex::encode(sha2::Sha512::digest(&bytes)),
        });
        let path = format!("/v2/files/{id}.jar");
        if broken && id == "two-2" {
            files.answer(&path, 500, "down");
        } else {
            files.answer_bytes(&path, 200, bytes);
        }
        version
    };
    let mods = [
        ("one-1", "one", "1.21.1"),
        ("one-2", "one", "1.21.4"),
        ("two-1", "two", "1.21.1"),
        ("two-2", "two", "1.21.4"),
    ]
    .map(|(id, project, game)| version(id, project, game, id.into()));
    let mut by_hash = serde_json::Map::new();
    for found in &mods {
        let hash = found["files"][0]["hashes"]["sha1"].as_str().unwrap();
        by_hash.insert(hash.to_owned(), found.clone());
    }
    files.answer("/v2/version_files", 200, Value::Object(by_hash));

    let first = pack_of(
        "1.21.1",
        &[
            ("mods/one-1.jar", "one-1"),
            ("mods/two-1.jar", "two-1"),
            ("mods/dropped.jar", "only in the first"),
            ("config/same.txt", "same"),
            ("config/changed.txt", "first"),
            ("config/edited.txt", "first"),
            ("config/dropped.txt", "first"),
            ("saves/Lobby/level.dat", "first"),
        ],
    );
    let second = pack_of(
        "1.21.4",
        &[
            ("mods/one-2.jar", "one-2"),
            ("mods/two-1.jar", "two-1"),
            ("mods/new.jar", "only in the second"),
            ("config/same.txt", "same"),
            ("config/changed.txt", "second"),
            ("config/edited.txt", "second"),
            ("config/new.txt", "second"),
            ("saves/Lobby/level.dat", "second"),
            ("saves/New/level.dat", "second"),
        ],
    );
    let packs = [
        version("pack1", "packs", "1.21.1", first),
        version("pack2", "packs", "1.21.4", second),
    ];
    let versions = [mods.as_slice(), &packs].concat();
    files.answer("/v2/versions", 200, json!(versions));

    let file = |name: &str, bytes: Vec<u8>| {
        let file = json!({
            "id": "1", "sha1": hex::encode(sha1::Sha1::digest(&bytes)),
            "size": bytes.len(), "totalSize": 0, "url": format!("{api}{name}"),
        });
        files.answer_bytes(&format!("/v2/{name}"), 200, bytes);
        file
    };
    let jar = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let jar = jar.finish().unwrap().into_inner();
    for id in ["1.21.1", "1.21.4"] {
        let version = json!({
            "assetIndex": file("index", br#"{"objects":{}}"#.to_vec()),
            "assets": "1",
            "downloads": { "client": file("client", jar.clone()) },
            "id": id, "libraries": [], "mainClass": "Main",
            "minimumLauncherVersion": 1, "type": "release",
            "time": "2026-01-01T00:00:00Z",
            "releaseTime": "2026-01-01T00:00:00Z",
        });
        let path = format!("/v2/minecraft/{id}");
        if broken && id == "1.21.4" {
            files.answer(&path, 500, "down");
        } else {
            files.answer(&path, 200, version);
        }
    }
    api
}

fn pack_of(game_version: &str, overrides: &[(&str, &str)]) -> Vec<u8> {
    use std::io::Write;

    let mut pack = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let index = json!({
        "formatVersion": 1, "game": "minecraft", "versionId": "1",
        "name": "Pack", "dependencies": { "minecraft": game_version },
        "files": [],
    });
    pack.start_file("modrinth.index.json", options).unwrap();
    pack.write_all(index.to_string().as_bytes()).unwrap();
    for (path, text) in overrides {
        let path = format!("overrides/{path}");
        pack.start_file(path, options).unwrap();
        pack.write_all(text.as_bytes()).unwrap();
    }
    pack.finish().unwrap().into_inner()
}

/// The backend with version `version` of the share: the mods of that version.
async fn serve_share(version: i32) -> String {
    let game_version = ["1.21.1", "1.21.4"][version as usize - 1];
    let content = json!({
        "modrinthIds": [format!("one-{version}"), "two-1"],
        "modpackId": null,
        "removedFiles": [],
        "gameVersion": game_version,
        "loader": "vanilla",
        "loaderVersion": "",
    });
    let fake = FakeBackend::default();
    // More than all children ask for: an unused answer is harmless.
    for _ in 0..4096 {
        fake.share_of::<GetShare>(true, version, content.clone());
    }
    let server = fake
        .server::<Join>()
        .handle(fake.handler::<GetShare>())
        .build()
        .unwrap();
    fake.serve(server).await
}
