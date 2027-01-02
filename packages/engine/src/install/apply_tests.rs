//! What `instances::apply` does to an instance: everything or nothing, and never to what someone
//! made or edited themselves.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};

use ::instances::adapters::sqlite::content_rows::{
    EntrySides, TrackedFile, set_entry_sides, tracked_files,
    upsert_tracked_file,
};
use ::instances::apply::{
    Bytes, Current, FileChange, NewWorld, Old, Placed, Plan, Ready, RowChanges,
    placed_files, set_placed_file,
};
use ::instances::content::{ContentError, InstallContent};
use ::instances::{ContentSourceKind, EditInstance, ProjectType};
use copal_files::crash_test::{DIE_AT, DIED, die_at};
use copal_files::{Folder, TX_FOLDER, TxFileSystem};
use serde_json::{Value, json};

use crate::Engine;
use crate::state::tests::{add_instance, engine};

const ID: &str = "local:changed";
const BY: ContentSourceKind = ContentSourceKind::ModrinthModpack;

/// What an instance has before [`change`], which its pack placed, and someone edited one file of.
const FILES: [(&str, &str, &str); 4] = [
    ("config/a.toml", "a of 1", "a of 1"),
    ("config/edited.toml", "e of 1", "mine"),
    ("mods/gone.jar", "gone", "gone"),
    ("mods/off.jar", "off", "off"),
];

fn sha1(text: &str) -> String {
    sha1_smol::Sha1::from(text).hexdigest()
}

fn text(text: &str) -> Ready {
    Ready {
        from: Bytes::Text(text.into()),
        sha1: sha1(text),
        size: text.len() as u64,
    }
}

fn placed(text: &str) -> Placed {
    Placed {
        sha1: sha1(text),
        by: BY,
        project_id: None,
        on: true,
    }
}

fn mod_row(path: &str, text: &str) -> TrackedFile {
    TrackedFile {
        relative_path: path.into(),
        source_kind: BY,
        sha1: sha1(text),
        size: text.len() as u64,
        project_id: None,
        version_id: None,
    }
}

async fn instance(dir: &Path) -> Arc<Engine> {
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, ID, "Changed").await;
    let folder = engine.directories.instances_dir().join("Changed");
    for (path, of_pack, now) in FILES {
        let file = folder.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, now).unwrap();
        engine
            .pool
            .with_transaction(async |tx| {
                set_placed_file(&mut *tx, ID, path, Some(&placed(of_pack)))
                    .await
            })
            .await
            .unwrap();
        if path.starts_with("mods/") {
            let (pool, set) = (&engine.pool, format!("content-set:{ID}"));
            upsert_tracked_file(pool, ID, &set, &mod_row(path, of_pack))
                .await
                .unwrap();
            let sides = EntrySides::default();
            set_entry_sides(pool, ID, path, &sides).await.unwrap();
        }
    }
    engine
}

/// One of everything a plan can change.
fn change() -> Plan {
    let replace = |path: &str, new: &str, old| FileChange::Replace {
        path: path.into(),
        file: text(new),
        moved_from: None,
        old,
    };
    let world = ["level.dat", "region/r.0.0.mca"];
    Plan {
        files: vec![
            replace("config/a.toml", "a of 2", Old::Gone),
            replace("config/edited.toml", "e of 2", Old::Aside),
            FileChange::Add {
                path: "config/new/b.toml".into(),
                file: text("b of 2"),
            },
            FileChange::Remove {
                path: "mods/gone.jar".into(),
                old: Old::Gone,
            },
            FileChange::Switch {
                path: "mods/off.jar".into(),
                on: false,
            },
        ],
        worlds: vec![NewWorld {
            folder: "saves/New".into(),
            files: world.map(|path| (path.into(), text(path))).into(),
        }],
        rows: RowChanges {
            tracked: BTreeMap::from([
                ("mods/gone.jar".into(), None),
                (
                    "mods/off.jar".into(),
                    Some((
                        mod_row("mods/off.jar", "off"),
                        EntrySides::default().as_on_disk(false),
                    )),
                ),
            ]),
            placed: BTreeMap::from([
                ("config/a.toml".into(), Some(placed("a of 2"))),
                ("config/edited.toml".into(), Some(placed("e of 2"))),
                ("config/new/b.toml".into(), Some(placed("b of 2"))),
                ("mods/gone.jar".into(), None),
            ]),
            details: EditInstance {
                name: Some("After".into()),
                ..Default::default()
            },
            ..Default::default()
        },
        aside: "replaced-files/1".into(),
    }
}

fn asked() -> BTreeSet<String> {
    let paths = FILES.iter().map(|(path, ..)| *path);
    paths
        .chain(["config/new/b.toml", "saves/New/level.dat"])
        .map(str::to_owned)
        .collect()
}

async fn apply(
    engine: &Engine,
    plan: impl Fn(&Current) -> Plan + Send + Sync + 'static,
) -> Result<(), ContentError> {
    let content = &engine.content_files;
    content
        .apply_plan(ID, asked(), move |now| Ok(plan(now)))
        .await
}

/// Every file of the instance and every row a plan changes.
async fn look(engine: &Engine) -> Value {
    fn walk(root: &Path, dir: &Path, files: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            // Only waits to be deleted, as `is_half_done` says.
            if path.ends_with(TX_FOLDER) {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                let name = path.strip_prefix(root).unwrap().to_string_lossy();
                let text = fs::read_to_string(&path).unwrap();
                files.insert(name.replace('\\', "/"), text);
            }
        }
    }
    let folder = engine.directories.instances_dir().join("Changed");
    let open = Folder::open(&folder).unwrap();
    assert!(!TxFileSystem::is_half_done(&open).unwrap());
    let mut files = BTreeMap::new();
    walk(&folder, &folder, &mut files);
    let tracked = tracked_files(&engine.pool, ID).await.unwrap();
    let placed = placed_files(&engine.pool, ID).await.unwrap();
    let found = crate::api::instance::get(engine, ID).await.unwrap();
    json!({
        "files": files,
        "tracked": format!("{tracked:?}"),
        "placed": format!("{placed:?}"),
        "name": found.unwrap().instance.name,
    })
}

#[tokio::test]
async fn a_change_keeps_what_was_edited_aside_and_the_last_copy_of_a_mod() {
    let dir = tempfile::tempdir().unwrap();
    let engine = instance(dir.path()).await;
    apply(&engine, |_| change()).await.unwrap();

    let now = look(&engine).await;
    assert_eq!(
        now["files"],
        json!({
            "config/a.toml": "a of 2",
            "config/edited.toml": "e of 2",
            "config/new/b.toml": "b of 2",
            "mods/off.jar.disabled": "off",
            "replaced-files/1/config/edited.toml": "mine",
            "saves/New/level.dat": "level.dat",
            "saves/New/region/r.0.0.mca": "region/r.0.0.mca",
        })
    );
    assert_eq!(now["name"], "After");
    let gone = copal_library::Sha512::of(b"gone").to_string();
    let kept = engine.content_store.lookup(&gone).await.unwrap();
    assert!(kept.is_some(), "Modrinth was not asked for it");
}

/// The plan was made from what was there before the edit.
#[tokio::test]
async fn a_file_edited_while_it_is_replaced_is_planned_again() {
    let dir = tempfile::tempdir().unwrap();
    let engine = instance(dir.path()).await;
    let folder = engine.directories.instances_dir().join("Changed");
    let plans = Arc::new(AtomicUsize::new(0));
    let (planned, file) = (Arc::clone(&plans), folder.join("config/a.toml"));
    apply(&engine, move |now| {
        let mut plan = change();
        if planned.fetch_add(1, Relaxed) == 0 {
            fs::write(&file, "edited just now").unwrap();
        } else {
            let found = now.file("config/a.toml").unwrap();
            assert_eq!(found.sha1, sha1("edited just now"));
            let FileChange::Replace { old, .. } = &mut plan.files[0] else {
                unreachable!()
            };
            *old = Old::Aside;
        }
        plan
    })
    .await
    .unwrap();
    assert_eq!(plans.load(Relaxed), 2);
    let kept = folder.join("replaced-files/1/config/a.toml");
    assert_eq!(fs::read_to_string(kept).unwrap(), "edited just now");
}

#[tokio::test]
async fn a_change_that_cannot_be_made_whole_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let engine = instance(dir.path()).await;
    let folder = engine.directories.instances_dir().join("Changed");
    let before = look(&engine).await;

    let error = apply(&engine, |_| {
        let mut plan = change();
        let files = &mut plan.worlds[0].files;
        files.get_mut("level.dat").unwrap().sha1 = sha1("something else");
        plan
    });
    error.await.unwrap_err();
    assert_eq!(look(&engine).await, before, "a file with the wrong content");

    // A world that came meanwhile, and a plan that reaches into one.
    fs::create_dir_all(folder.join("saves/New")).unwrap();
    fs::write(folder.join("saves/New/level.dat"), "played").unwrap();
    let before = look(&engine).await;
    let error = apply(&engine, |_| change()).await.unwrap_err();
    assert!(matches!(error, ContentError::InTheWay(_)), "{error}");
    let error = apply(&engine, |_| {
        let mut plan = change();
        plan.worlds.clear();
        plan.files.push(FileChange::Remove {
            path: "saves/New/level.dat".into(),
            old: Old::Gone,
        });
        plan
    });
    let error = error.await.unwrap_err();
    assert!(matches!(error, ContentError::InWorld(_)), "{error}");
    assert_eq!(look(&engine).await, before, "a world that is there");

    // The same mod is there on and off, and the plan takes only one of them.
    fs::remove_dir_all(folder.join("saves")).unwrap();
    fs::write(folder.join("mods/off.jar.disabled"), "older").unwrap();
    let before = look(&engine).await;
    let error = apply(&engine, |_| change()).await.unwrap_err();
    assert!(matches!(error, ContentError::InTheWay(_)), "{error}");
    assert_eq!(look(&engine).await, before, "a file nobody asked about");

    // A folder where the plan takes a file away.
    fs::remove_file(folder.join("mods/off.jar.disabled")).unwrap();
    fs::remove_file(folder.join("mods/gone.jar")).unwrap();
    fs::create_dir(folder.join("mods/gone.jar")).unwrap();
    fs::write(folder.join("mods/gone.jar/mine.txt"), "mine").unwrap();
    let before = look(&engine).await;
    let error = apply(&engine, |_| change()).await.unwrap_err();
    assert!(matches!(error, ContentError::InTheWay(_)), "{error}");
    assert_eq!(look(&engine).await, before, "a folder");
}

const DIR: &str = "AMBERITE_APPLY_IN";
const AT: &str = "AMBERITE_APPLY_DIES_AT";
/// Set when it updates one mod, and does not make [`change`].
const ONE_MOD: &str = "AMBERITE_APPLY_ONE_MOD";
const SEEN: &str = "seen.json";

/// The program that [`child`] starts. Makes the instance, changes it when it is told where to stop,
/// or only opens the engine and looks.
#[tokio::test]
async fn the_change_that_is_stopped() {
    let Some(dir) = std::env::var_os(DIR) else {
        return;
    };
    let dir = Path::new(&dir);
    if fs::read_dir(dir).unwrap().next().is_none() {
        instance(dir).await;
        return;
    }
    let engine = engine(dir.to_owned()).await;
    if let Ok(at) = std::env::var(AT) {
        let new = engine.content_store.store_bytes("new").await.unwrap();
        die_at(at.parse().unwrap());
        if std::env::var_os(ONE_MOD).is_some() {
            let request = InstallContent {
                requested_path: "mods/new.jar",
                stored_file: &new,
                project_type: ProjectType::Mod,
                source_kind: ContentSourceKind::Local,
                origin: None,
                enabled_override: None,
                previous_path: Some("mods/gone.jar"),
            };
            let content = &engine.content_files;
            content.install_stored_file(ID, request).await.unwrap();
        } else {
            apply(&engine, |_| change()).await.unwrap();
        }
        die_at(usize::MAX);
    }
    let seen = look(&engine).await.to_string();
    fs::write(dir.join(SEEN), seen).unwrap();
}

/// Whether it got to its end, and was not stopped.
fn child(dir: &Path, vars: &[(&str, usize)]) -> bool {
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "install::apply_tests::the_change_that_is_stopped",
            "--exact",
            "--nocapture",
        ])
        .env(DIR, dir)
        .envs(vars.iter().map(|(name, value)| (name, value.to_string())))
        .output()
        .unwrap();
    let status = output.status;
    let told = String::from_utf8_lossy(&output.stderr);
    assert!(
        status.success() || status.code() == Some(DIED),
        "{status}: {told}"
    );
    status.success()
}

fn copy_all(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let to = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_all(&entry.path(), &to);
        } else {
            fs::copy(entry.path(), to).unwrap();
        }
    }
}

#[test]
fn a_change_stopped_anywhere_leaves_everything_old_or_everything_new() {
    stopped_anywhere(&[]);
}

#[test]
fn an_update_of_one_mod_stopped_anywhere_leaves_it_old_or_new() {
    stopped_anywhere(&[(ONE_MOD, 1)]);
}

fn stopped_anywhere(what: &[(&str, usize)]) {
    let child =
        |dir: &Path, vars: &[(&str, usize)]| child(dir, &[vars, what].concat());
    let root = tempfile::tempdir().unwrap();
    let start = root.path().join("start");
    fs::create_dir(&start).unwrap();
    assert!(child(&start, &[]));
    let seen = |dir: &Path| -> Value {
        serde_json::from_slice(&fs::read(dir.join(SEEN)).unwrap()).unwrap()
    };
    let copy = |name: String| {
        let dir = root.path().join(name);
        copy_all(&start, &dir);
        dir
    };
    let old = copy("old".into());
    assert!(child(&old, &[]));
    let new = copy("new".into());
    assert!(child(&new, &[(AT, usize::MAX)]));
    let (old, new) = (seen(&old), seen(&new));
    assert_ne!(old, new);

    let (next, over) = (AtomicUsize::new(0), AtomicBool::new(false));
    let ends = [AtomicUsize::new(0), AtomicUsize::new(0)];
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while !over.load(Relaxed) {
                    let at = next.fetch_add(1, Relaxed);
                    let dir = copy(format!("at-{at}"));
                    if child(&dir, &[(AT, at)]) {
                        over.store(true, Relaxed);
                        break;
                    }
                    // The next start is stopped too, each time somewhere else.
                    child(&dir, &[(DIE_AT, at * 7 % 30)]);
                    assert!(child(&dir, &[]));
                    let end = seen(&dir);
                    assert!(end == old || end == new, "{at}: {end:#}");
                    ends[usize::from(end == new)].fetch_add(1, Relaxed);
                }
            });
        }
    });
    let ends = ends.map(AtomicUsize::into_inner);
    assert!(ends[0] > 0 && ends[1] > 0, "{ends:?}");
}
