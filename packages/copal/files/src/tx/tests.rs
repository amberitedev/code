use std::{
    collections::{BTreeMap, HashMap},
    io,
    path::Path,
    sync::{Arc, Mutex},
};

use cap_std::fs::Dir;
use proptest::prelude::*;

use super::{
    disk::There,
    plan::{Plan, Spot},
    *,
};

#[derive(Debug, Clone, Copy, PartialEq)]
enum Fails {
    Before,
    /// It happened, and then an error came back. A move never does this.
    After,
}

type Hook = Box<dyn FnMut(&str, &str) + Send>;
type DirId = (u64, u64);

#[cfg_attr(windows, allow(unused_variables))]
fn dir_id(dir: &Dir) -> DirId {
    #[cfg(unix)]
    {
        use cap_fs_ext::MetadataExt;
        let found = dir.dir_metadata().unwrap();
        (found.dev(), found.ino())
    }
    // Every rename waits for the disk itself there.
    #[cfg(windows)]
    (0, 0)
}

/// The disk's power. Once it is out, no change reaches the disk any more, as in a crash.
#[derive(Clone, Default)]
pub(super) struct Power(Arc<Mutex<Meter>>);

#[derive(Default)]
struct Meter {
    /// How many more changes there is power for. `None` for any number.
    left: Option<usize>,
    /// Only one change fails when `left` is used up, and the power stays.
    once: Option<Fails>,
    /// The change that runs now happens and still fails.
    failing: bool,
    out: bool,
    log: Vec<String>,
    /// The renames no sync has covered yet: from, to, and the folders of both.
    unsynced: Vec<(String, String, [DirId; 2])>,
    /// Called before each change with what it is and its path.
    hook: Option<Hook>,
}

impl Power {
    fn for_changes(count: usize) -> Self {
        let power = Self::default();
        power.0.lock().unwrap().left = Some(count);
        power
    }

    fn failing_once_after(count: usize, fails: Fails) -> Self {
        let power = Self::for_changes(count);
        power.0.lock().unwrap().once = Some(fails);
        power
    }

    fn with_hook(hook: impl FnMut(&str, &str) + Send + 'static) -> Self {
        let power = Self::default();
        power.0.lock().unwrap().hook = Some(Box::new(hook));
        power
    }

    pub fn spend(&self, what: &str, path: &str) -> io::Result<()> {
        let mut meter = self.0.lock().unwrap();
        let meter = &mut *meter;
        if let Some(hook) = &mut meter.hook {
            hook(what, path);
        }
        match &mut meter.left {
            Some(0) if meter.once.is_some() => {
                meter.left = None;
                if meter.once == Some(Fails::Before)
                    || matches!(what, "rename" | "remove_empty_dir")
                {
                    return Err(io::Error::other("one bad moment"));
                }
                meter.failing = true;
            }
            Some(0) => {
                meter.out = true;
                return Err(io::Error::other("the power is out"));
            }
            Some(left) => *left -= 1,
            None => {}
        }
        meter.log.push(format!("{what} {path}"));
        Ok(())
    }

    pub fn done(&self) -> io::Result<()> {
        if std::mem::take(&mut self.0.lock().unwrap().failing) {
            return Err(io::Error::other("one bad moment, too late"));
        }
        Ok(())
    }

    pub fn renamed(&self, from: &str, to: &str, dirs: [&Dir; 2]) {
        let renamed = (from.to_owned(), to.to_owned(), dirs.map(dir_id));
        self.0.lock().unwrap().unsynced.push(renamed);
    }

    #[cfg_attr(windows, allow(unused_variables))]
    pub fn synced(&self, touched: &disk::Touched) {
        let mut meter = self.0.lock().unwrap();
        #[cfg(unix)]
        meter.unsynced.retain(|(_, _, dirs)| {
            !dirs.iter().all(|dir| touched.dirs.contains_key(dir))
        });
        #[cfg(windows)]
        meter.unsynced.clear();
    }

    /// The process that used `before` died, but what it did not sync may still be lost.
    fn inherit(&self, before: &Self) {
        let unsynced = before.0.lock().unwrap().unsynced.clone();
        self.0.lock().unwrap().unsynced = unsynced;
    }

    /// What moved out of a removed folder has to be on disk before: losing only that move would
    /// lose the file.
    pub fn removed(&self, path: &str) {
        let mut meter = self.0.lock().unwrap();
        let moved = meter
            .unsynced
            .iter()
            .find(|(from, ..)| moved_with(from, path, "").is_some());
        assert_eq!(moved, None, "{path} is removed too early");
        // Where an empty folder or a journal was before it went does not matter.
        meter.unsynced.retain(|(_, to, _)| to != path);
    }

    /// Lose renames that no sync waited for, as a power cut may: those whose bit in `lost` is set.
    /// A name in a folder goes where the folder goes.
    fn lose_unsynced(&self, root: &Path, lost: u32) {
        let unsynced = std::mem::take(&mut self.0.lock().unwrap().unsynced);
        let mut kept: Vec<&(String, String, [DirId; 2])> = Vec::new();
        for (number, renamed) in unsynced.iter().enumerate().rev() {
            if lost >> (number % 32) & 1 == 0 {
                kept.push(renamed);
                continue;
            }
            // It moved on, and that is on disk.
            if kept.iter().any(|(from, ..)| *from == renamed.1) {
                continue;
            }
            let now = |path: &str| {
                let path = kept.iter().rev().fold(
                    path.to_owned(),
                    |path, (from, to, _)| {
                        moved_with(&path, from, to).unwrap_or(path)
                    },
                );
                root.join(path)
            };
            let (from, to) = (now(&renamed.0), now(&renamed.1));
            assert!(!from.exists(), "{renamed:?} was not synced in time");
            std::fs::rename(to, from)
                .unwrap_or_else(|error| panic!("{renamed:?}: {error}"));
        }
    }

    fn went_out(&self) -> bool {
        self.0.lock().unwrap().out
    }
}

/// Where `path` is after `from` moved to `to`, if it is inside `from`.
fn moved_with(path: &str, from: &str, to: &str) -> Option<String> {
    let inside = path.strip_prefix(from)?;
    inside.starts_with('/').then(|| format!("{to}{inside}"))
}

/// Every file with its text and every folder, by path. A transaction's own files count too, so a
/// folder that is wholly old or new has none left.
type Tree = BTreeMap<String, Option<String>>;

fn tree(root: &Path) -> Tree {
    tree_without(root, None)
}

/// What is there but the transactions' own files. Windows lets no one read a lock that is held.
fn theirs(root: &Path) -> Tree {
    tree_without(root, Some(HOME))
}

fn tree_without(root: &Path, skipped: Option<&str>) -> Tree {
    fn walk(root: &Path, dir: &Path, skipped: Option<&str>, tree: &mut Tree) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .unwrap()
                .replace('\\', "/");
            if Some(name.as_str()) == skipped {
                continue;
            }
            if path.is_dir() {
                tree.insert(name, None);
                walk(root, &path, skipped, tree);
            } else {
                tree.insert(name, Some(std::fs::read_to_string(path).unwrap()));
            }
        }
    }
    let mut found = Tree::new();
    walk(root, root, skipped, &mut found);
    found
}

fn lay(root: &Path, tree: &Tree) {
    for (path, text) in tree {
        match text {
            Some(text) => std::fs::write(root.join(path), text).unwrap(),
            None => std::fs::create_dir(root.join(path)).unwrap(),
        }
    }
}

fn tree_of(entries: &[(&str, Option<&str>)]) -> Tree {
    entries
        .iter()
        .map(|(path, text)| ((*path).to_owned(), text.map(str::to_owned)))
        .collect()
}

fn text(text: &str) -> io::Cursor<Vec<u8>> {
    io::Cursor::new(text.as_bytes().to_vec())
}

fn with_power(mut builder: Builder, power: &Power) -> Builder {
    builder.disk.power = power.clone();
    builder
}

/// With a log that says that nothing was stored.
fn builder(root: &Path, power: &Power) -> Builder {
    let builder = TxFileSystem::builder(Folder::open(root).unwrap());
    with_power(builder, power).verify_commit(async |_| Ok(false))
}

async fn fs(root: &Path) -> TxFileSystem {
    builder(root, &Power::default()).make().await.unwrap()
}

/// What the host stored, for tests where a transaction has to know.
type Stored = Arc<Mutex<Vec<TxId>>>;

fn verify(stored: &Stored) -> impl TransactionLog + use<> {
    let stored = Arc::clone(stored);
    move |id: TxId| {
        let known = stored.lock().unwrap().contains(&id);
        async move { Ok(known) }
    }
}

fn old() -> Tree {
    tree_of(&[
        ("config", None),
        ("config/a.toml", Some("a = 1")),
        ("config/b.toml", Some("b = 1")),
        ("mods", None),
        ("mods/sodium.jar", Some("sodium 1")),
        ("mods/lithium.jar", Some("lithium")),
        ("resourcepacks", None),
        ("resourcepacks/pack.zip", Some("pack")),
        ("saves", None),
        ("saves/level.dat", Some("saved")),
        ("saves/region", None),
        ("saves/region/r.mca", Some("region")),
        ("world", None),
        ("world/level.dat", Some("old level")),
        ("world/playerdata", None),
        ("world/playerdata/a.dat", Some("a")),
    ])
}

/// Every kind of change, some on what an earlier one did.
async fn change(tx: &mut Transaction) -> Result<(), TxError> {
    tx.remove("mods/sodium.jar").await?;
    tx.write_file("mods/sodium.jar", text("sodium 2")).await?;
    tx.rename("mods/lithium.jar", "mods/lithium.jar.disabled")
        .await?;
    // Two files trade names.
    tx.rename("config/a.toml", "config/c.toml").await?;
    tx.rename("config/b.toml", "config/a.toml").await?;
    tx.rename("config/c.toml", "config/b.toml").await?;
    // A folder moves, and something changes inside it.
    tx.rename("resourcepacks", "packs/resource").await?;
    tx.write_file("packs/resource/new.zip", text("new")).await?;
    tx.write_file("packs/resource/pack.zip", text("pack 2"))
        .await?;
    tx.make_directory("shaders/empty").await?;
    // A new folder with a new folder and a new file in it, which nobody can tell from the old ones.
    tx.renew("saves").await?;
    tx.renew("saves/region").await?;
    tx.renew("saves/level.dat").await?;
    tx.remove("world").await?;
    tx.write_directory("world", |world| -> Result<(), TxError> {
        for (path, content) in [("level.dat", "level"), ("region/r.mca", "r")] {
            world.write(path, &mut content.as_bytes()).unwrap();
        }
        Ok(())
    })
    .await
}

fn new() -> Tree {
    tree_of(&[
        ("config", None),
        ("config/a.toml", Some("b = 1")),
        ("config/b.toml", Some("a = 1")),
        ("mods", None),
        ("mods/sodium.jar", Some("sodium 2")),
        ("mods/lithium.jar.disabled", Some("lithium")),
        ("packs", None),
        ("packs/resource", None),
        ("packs/resource/new.zip", Some("new")),
        ("packs/resource/pack.zip", Some("pack 2")),
        ("saves", None),
        ("saves/level.dat", Some("saved")),
        ("saves/region", None),
        ("saves/region/r.mca", Some("region")),
        ("shaders", None),
        ("shaders/empty", None),
        ("world", None),
        ("world/level.dat", Some("level")),
        ("world/region", None),
        ("world/region/r.mca", Some("r")),
    ])
}

fn platform_tag(error: &TxError) -> Option<SystemErrorTag> {
    match error {
        TxError::Platform(error) | TxError::Unfinished(error) => error.tag(),
        _ => None,
    }
}

#[tokio::test]
async fn changes_all_happen_or_none_do() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let fs = fs(dir.path()).await;

    let failed = fs
        .with_transaction(async |tx| {
            change(tx).await?;
            Err::<(), _>(TxError::Conflict {
                path: "from the body".into(),
                undone: true,
            })
        })
        .await;
    assert!(
        matches!(failed, Err(TxError::Conflict { path, .. }) if path == "from the body")
    );
    assert_eq!(tree(dir.path()), old());

    fs.with_transaction(async |tx| change(tx).await)
        .await
        .unwrap();
    assert_eq!(tree(dir.path()), new());
}

/// The step between the points where the clean-up is stopped. Larger on Windows, where every rename
/// waits for the disk.
const SECOND_CRASHES: usize = if cfg!(windows) { 5 } else { 1 };

/// Stop the disk after every change a transaction makes, and again after every change the next
/// start makes to clean up.
#[tokio::test]
async fn a_crash_anywhere_leaves_the_folder_wholly_old_or_new() {
    let mut ends = [0, 0];
    for first in 0.. {
        let mut finished = false;
        for second in (0..).step_by(SECOND_CRASHES) {
            let dir = tempfile::tempdir().unwrap();
            lay(dir.path(), &old());
            let power = Power::for_changes(first);
            let done = match builder(dir.path(), &power).make().await {
                Ok(fs) => {
                    fs.with_transaction(async |tx| change(tx).await).await
                }
                Err(error) => Err(error),
            };
            finished = !power.went_out();
            let left = theirs(dir.path());
            let folder = Folder::open(dir.path()).unwrap();
            let half_done = TxFileSystem::is_half_done(&folder).unwrap();
            drop(folder);

            let again = Power::for_changes(second);
            let recovered = builder(dir.path(), &again).make().await;
            let recovery_finished = !again.went_out();
            // Tidying up afterwards may fail in silence, so it can work without power left.
            assert!(
                recovered.is_ok() || !recovery_finished,
                "{first}, {second}"
            );
            if !recovery_finished {
                fs(dir.path()).await;
            }
            let end = tree(dir.path());
            assert!(
                end == old() || end == new(),
                "{first}, {second}: {end:#?}"
            );
            assert!(half_done || end == left, "{first}, {second}: {left:#?}");
            // What the caller was told is true.
            if done.is_ok() {
                assert_eq!(end, new(), "{first}, {second}");
                assert!(!half_done, "{first}, {second}");
            }
            ends[usize::from(end == new())] += 1;
            if recovery_finished {
                break;
            }
        }
        if finished {
            break;
        }
    }
    assert!(ends[0] > 0 && ends[1] > 0, "{ends:?}");
}

/// Not a test by itself: the process that `a_killed_process_leaves_the_folder_wholly_old_or_new`
/// starts, which ends before one of its changes.
#[tokio::test]
async fn the_process_that_is_killed() {
    let Ok(root) = std::env::var(KILLED_IN) else {
        return;
    };
    let fs = fs(Path::new(&root)).await;
    if std::env::var(CHANGES).is_ok() {
        fs.with_transaction(async |tx| change(tx).await)
            .await
            .unwrap();
    }
}

const KILLED_IN: &str = "COPAL_FILES_TEST_FOLDER";
const CHANGES: &str = "COPAL_FILES_TEST_CHANGES";

/// Whether the process got to its end, starting on `root` and, with `changes`, changing it.
fn ends_by_itself(root: &Path, changes: bool, die_at: usize) -> bool {
    let mut process =
        std::process::Command::new(std::env::current_exe().unwrap());
    process
        .args(["--exact", "tx::tests::the_process_that_is_killed"])
        .env(KILLED_IN, root)
        .env(crate::crash_test::DIE_AT, die_at.to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if changes {
        process.env(CHANGES, "1");
    }
    let status = process.status().unwrap();
    assert!(
        status.success() || status.code() == Some(crate::crash_test::DIED),
        "{status}"
    );
    status.success()
}

/// A process that ends before any of its changes, and a next one that ends while it cleans up, each
/// time somewhere else. The tests around this one stop at every pair of changes; this one shows that
/// a real process does the same.
#[tokio::test]
async fn a_killed_process_leaves_the_folder_wholly_old_or_new() {
    let mut ends = [0, 0];
    for first in 0.. {
        let second = first * 7 % 30;
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let finished = ends_by_itself(dir.path(), true, first);
        ends_by_itself(dir.path(), false, second);
        fs(dir.path()).await;
        let end = tree(dir.path());
        assert!(end == old() || end == new(), "{first}, {second}: {end:#?}");
        assert!(!finished || end == new(), "{first}, {second}");
        ends[usize::from(end == new())] += 1;
        if finished {
            break;
        }
    }
    assert!(ends[0] > 0 && ends[1] > 0, "{ends:?}");
}

/// As the test above, but renames that were not synced yet are lost in several patterns. On Windows
/// each rename waits for the disk itself.
#[cfg(not(windows))]
#[tokio::test]
async fn a_power_cut_that_loses_renames_leaves_the_folder_wholly_old_or_new() {
    for (lost, fails) in [u32::MAX, 0x5555_5555, 0xaaaa_aaaa, 0x3333_3333]
        .into_iter()
        .flat_map(|lost| [(lost, false), (lost, true)])
    {
        for first in 0.. {
            let dir = tempfile::tempdir().unwrap();
            lay(dir.path(), &old());
            let power = Power::for_changes(first);
            let mut done = false;
            if let Ok(fs) = builder(dir.path(), &power).make().await {
                done = fs
                    .with_transaction(async |tx| {
                        change(tx).await?;
                        if fails {
                            tx.apply().await?;
                            return Err(TxError::Conflict {
                                path: "x".into(),
                                undone: true,
                            });
                        }
                        Ok(())
                    })
                    .await
                    .is_ok();
            }
            power.lose_unsynced(dir.path(), lost);
            fs(dir.path()).await;
            let end = tree(dir.path());
            let context = format!("{lost:x}, {fails}, {first}: {end:#?}");
            assert!(end == old() || (end == new() && !fails), "{context}");
            assert!(!done || end == new(), "{context}");
            if !power.went_out() {
                break;
            }
        }
    }
}

/// Which file or folder is at `path`, whatever its name.
fn identity(path: &Path) -> (u64, u64) {
    use cap_fs_ext::MetadataExt;
    let folder = Folder::open(path.parent().unwrap()).unwrap();
    let name = path.file_name().unwrap().to_str().unwrap();
    let found = folder.metadata(name).unwrap();
    (found.dev(), found.ino())
}

#[tokio::test]
async fn a_renewed_file_or_folder_is_another_one_with_the_same_in_it() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let at = |path: &str| dir.path().join(path);
    let long_ago =
        std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    std::fs::File::options()
        .write(true)
        .open(at("world/level.dat"))
        .unwrap()
        .set_modified(long_ago)
        .unwrap();
    let mut permissions = std::fs::metadata(at("world/level.dat"))
        .unwrap()
        .permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(at("world/level.dat"), permissions).unwrap();
    // Kept open, so that no new file can get the number of an old one.
    let kept: Vec<_> = ["world/level.dat", "world/playerdata/a.dat"]
        .map(|path| std::fs::File::open(at(path)).unwrap())
        .into();
    let paths = [
        "world",
        "world/level.dat",
        "world/playerdata",
        "world/playerdata/a.dat",
    ];
    let before = paths.map(|path| identity(&at(path)));

    fs(dir.path())
        .await
        .with_transaction(async |tx| {
            tx.renew("world").await?;
            tx.renew("world/playerdata").await?;
            tx.renew("world/level.dat").await
        })
        .await
        .unwrap();

    drop(kept);
    assert_eq!(tree(dir.path()), old());
    let after = paths.map(|path| identity(&at(path)));
    assert_ne!(before[0], after[0]);
    assert_ne!(before[1], after[1]);
    assert_ne!(before[2], after[2]);
    assert_eq!(before[3], after[3], "nothing else is copied");
    let level = std::fs::metadata(at("world/level.dat")).unwrap();
    assert_eq!(level.modified().unwrap(), long_ago);
    assert!(level.permissions().readonly());
}

#[tokio::test]
async fn someone_changing_what_is_renewed_keeps_their_change() {
    for theirs in ["world/level.dat", "world/new.dat"] {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let mut expected = old();
        expected.insert(theirs.to_owned(), Some("a longer text".to_owned()));
        let done = fs(dir.path())
            .await
            .with_transaction(async |tx| {
                tx.renew("world").await?;
                tx.renew("world/level.dat").await?;
                std::fs::write(dir.path().join(theirs), "a longer text")
                    .unwrap();
                Ok::<_, TxError>(())
            })
            .await;
        assert!(
            matches!(&done, Err(TxError::Conflict { path, undone: true }) if path == theirs),
            "{done:?}"
        );
        assert_eq!(tree(dir.path()), expected);
    }
}

/// A folder that an earlier renew moved is back in its place too, for a caller that goes on.
#[tokio::test]
async fn a_file_that_comes_while_its_folder_is_renewed_stays() {
    for (first, renewed) in [(None, "saves"), (Some("saves"), "saves/region")] {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let theirs = format!("{renewed}/new.dat");
        let mut expected = old();
        expected.insert(theirs.clone(), Some("theirs".to_owned()));
        let power = Power::default();
        builder(dir.path(), &power)
            .make()
            .await
            .unwrap()
            .with_transaction(async |tx| {
                if let Some(first) = first {
                    tx.renew(first).await?;
                }
                let path = dir.path().join(&theirs);
                // Its new folder is made once what is in it was listed.
                power.0.lock().unwrap().hook =
                    Some(Box::new(move |what, _| {
                        if what == "create_dir" {
                            std::fs::write(&path, "theirs").unwrap();
                        }
                    }));
                let refused = tx.renew(renewed).await;
                power.0.lock().unwrap().hook = None;
                assert!(
                    matches!(&refused, Err(TxError::Conflict { path, .. }) if *path == theirs),
                    "{refused:?}"
                );
                Ok::<_, TxError>(())
            })
            .await
            .unwrap();
        assert_eq!(tree(dir.path()), expected);
    }
}

#[tokio::test]
async fn everything_is_on_disk_before_what_relies_on_it() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a"), "old").unwrap();
    let power = Power::default();
    let fs = builder(dir.path(), &power).make().await.unwrap();
    power.0.lock().unwrap().log.clear();
    let id = fs
        .with_transaction(async |tx| {
            tx.write_file("a", text("new")).await?;
            tx.apply().await
        })
        .await
        .unwrap();
    let log = power.0.lock().unwrap().log.clone();
    let log: Vec<_> = log
        .iter()
        .map(|line| line.replace(&format!("{HOME}/{id}"), "tx"))
        .skip_while(|line| !line.starts_with("write"))
        .take_while(|line| !line.starts_with("remove"))
        .filter(|line| !line.starts_with("check_movable"))
        .collect();
    // `write` waits for the disk itself.
    assert_eq!(
        log,
        [
            "write tx/1",
            "write tx/journal",
            "rename tx/taking",
            "sync ",
            "rename tx/2",
            "sync ",
            "rename tx/placing",
            "sync ",
            "rename a",
            "sync ",
            "rename tx/placed",
            "sync ",
            "sync ",
            "rename tx/committed",
            "sync ",
        ]
    );
}

/// As the test above, but the first process only dies: what it did not sync is lost by a power cut
/// while the next one cleans up.
#[cfg(not(windows))]
#[tokio::test]
async fn a_power_cut_after_a_crash_leaves_the_folder_wholly_old_or_new() {
    for (lost, stores) in [u32::MAX, 0x5555_5555]
        .into_iter()
        .flat_map(|lost| [(lost, false), (lost, true)])
    {
        for first in 0.. {
            let mut finished = false;
            for second in 0.. {
                let dir = tempfile::tempdir().unwrap();
                lay(dir.path(), &old());
                let power = Power::for_changes(first);
                let stored = Stored::default();
                let logged = |power: &Power| {
                    builder(dir.path(), power).verify_commit(verify(&stored))
                };
                if let Ok(fs) = logged(&power).make().await {
                    let _ = fs
                        .with_transaction(async |tx| {
                            change(tx).await?;
                            let id = tx.apply().await?;
                            if stores {
                                stored.lock().unwrap().push(id);
                                return Ok(());
                            }
                            Err(TxError::Conflict {
                                path: "x".into(),
                                undone: true,
                            })
                        })
                        .await;
                }
                finished = !power.went_out();
                let again = Power::for_changes(second);
                again.inherit(&power);
                let _ = logged(&again).make().await;
                again.lose_unsynced(dir.path(), lost);
                logged(&Power::default()).make().await.unwrap();
                let end = if stored.lock().unwrap().is_empty() {
                    old()
                } else {
                    new()
                };
                assert_eq!(
                    tree(dir.path()),
                    end,
                    "{lost:x}, {stores}, {first}, {second}"
                );
                if !again.went_out() {
                    break;
                }
            }
            if finished {
                break;
            }
        }
    }
}

/// The first process dies, and before the next one cleans up a person uses what it placed.
#[cfg(not(windows))]
#[tokio::test]
async fn what_a_person_does_after_a_crash_survives_a_power_cut() {
    let mut edits = [0, 0];
    for lost in [u32::MAX, 0x5555_5555] {
        // The power goes out before the clean-up, or during it.
        for cleans in [false, true] {
            for first in 0.. {
                let mut finished = false;
                for second in 0.. {
                    let dir = tempfile::tempdir().unwrap();
                    lay(dir.path(), &old());
                    let power = Power::for_changes(first);
                    if let Ok(fs) = builder(dir.path(), &power).make().await {
                        let _ = fs
                            .with_transaction(async |tx| {
                                change(tx).await?;
                                tx.apply().await?;
                                Err::<(), _>(TxError::Conflict {
                                    path: "x".into(),
                                    undone: true,
                                })
                            })
                            .await;
                    }
                    finished = !power.went_out();

                    let file = dir.path().join("mods/sodium.jar");
                    let edited = std::fs::read_to_string(&file)
                        .is_ok_and(|text| text == "sodium 2");
                    if edited {
                        std::fs::write(&file, "mine").unwrap();
                    }
                    let folder = dir.path().join("shaders/empty");
                    let added = folder.exists();
                    if added {
                        std::fs::write(folder.join("theirs"), "x").unwrap();
                    }
                    edits[0] += usize::from(edited);
                    edits[1] += usize::from(added);

                    let again = Power::for_changes(second);
                    again.inherit(&power);
                    if cleans {
                        let _ = builder(dir.path(), &again).make().await;
                    }
                    again.lose_unsynced(dir.path(), lost);
                    // A conflict is said once, and then the folder is settled.
                    let _ = builder(dir.path(), &Power::default()).make().await;
                    fs(dir.path()).await;

                    let mut expected = old();
                    if edited {
                        expected.insert(
                            "mods/sodium.jar".into(),
                            Some("mine".into()),
                        );
                        expected.insert(
                            "mods/sodium.jar.old".into(),
                            Some("sodium 1".into()),
                        );
                    }
                    if added {
                        expected.insert("shaders".into(), None);
                        expected.insert("shaders/empty".into(), None);
                        expected.insert(
                            "shaders/empty/theirs".into(),
                            Some("x".into()),
                        );
                    }
                    assert_eq!(
                        tree(dir.path()),
                        expected,
                        "{lost:x}, {cleans}, {first}, {second}"
                    );
                    if !cleans || !again.went_out() || !(edited || added) {
                        break;
                    }
                }
                if finished {
                    break;
                }
            }
        }
    }
    assert!(edits.iter().all(|count| *count > 0), "{edits:?}");
}

/// One change fails and the disk works again, so the folder settles while the program runs.
#[tokio::test]
async fn one_failure_anywhere_ends_as_the_caller_is_told() {
    #[derive(Debug, Clone, Copy, PartialEq)]
    enum Body {
        Stores,
        DoesNotStore,
        Fails,
    }
    for (body, fails) in [Body::Stores, Body::DoesNotStore, Body::Fails]
        .into_iter()
        .flat_map(|body| [(body, Fails::Before), (body, Fails::After)])
    {
        for count in 0.. {
            let dir = tempfile::tempdir().unwrap();
            lay(dir.path(), &old());
            let power = Power::failing_once_after(count, fails);
            let stored = Stored::default();
            let made = builder(dir.path(), &power)
                .verify_commit(verify(&stored))
                .make()
                .await;
            let result = match made {
                Ok(fs) => {
                    fs.with_transaction(async |tx| {
                        change(tx).await?;
                        let id = tx.apply().await?;
                        match body {
                            Body::Stores => stored.lock().unwrap().push(id),
                            Body::DoesNotStore => {}
                            Body::Fails => {
                                return Err(TxError::Conflict {
                                    path: "x".into(),
                                    undone: true,
                                });
                            }
                        }
                        Ok(())
                    })
                    .await
                }
                Err(error) => Err(error),
            };
            let context = format!("{body:?}, {fails:?}, {count}: {result:?}");
            let end = if result.is_ok() { new() } else { old() };
            if stored.lock().unwrap().is_empty() {
                assert!(result.is_err() || body != Body::Stores, "{context}");
            } else {
                assert!(result.is_ok(), "{context}");
            }
            if !matches!(result, Err(TxError::Unfinished(_))) {
                assert_eq!(theirs(dir.path()), end, "{context}");
            }
            builder(dir.path(), &Power::default())
                .verify_commit(verify(&stored))
                .make()
                .await
                .unwrap();
            assert_eq!(tree(dir.path()), end, "{context}");
            // It never came to the failure.
            if power.0.lock().unwrap().left.is_some() {
                break;
            }
        }
    }
}

#[tokio::test]
async fn after_a_crash_the_log_says_whether_the_changes_stay() {
    for stored in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let power = Power::default();
        let log = Stored::default();
        let fs = builder(dir.path(), &power)
            .verify_commit(verify(&log))
            .make()
            .await
            .unwrap();
        let crashed = fs
            .with_transaction(async |tx| {
                change(tx).await?;
                let id = tx.apply().await?;
                if stored {
                    log.lock().unwrap().push(id);
                }
                power.0.lock().unwrap().left = Some(0);
                Ok::<_, TxError>(())
            })
            .await;
        assert!(matches!(crashed, Err(TxError::Unfinished(_))));
        drop(fs);
        let expected = if stored { new() } else { old() };

        // One that cannot tell leaves everything for later: a log that fails, and none at all.
        let unsure = builder(dir.path(), &Power::default())
            .verify_commit(|_| async {
                Err(Arc::new(io::Error::other("locked")) as Cause)
            })
            .make()
            .await;
        assert!(matches!(unsure, Err(TxError::Unfinished(_))));
        let without = TxFileSystem::builder(Folder::open(dir.path()).unwrap());
        assert!(matches!(without.make().await, Err(TxError::Unfinished(_))));
        assert_eq!(theirs(dir.path()), new());

        builder(dir.path(), &Power::default())
            .verify_commit(verify(&log))
            .make()
            .await
            .unwrap();
        assert_eq!(tree(dir.path()), expected);
    }
}

#[tokio::test]
async fn a_dropped_transaction_goes_back_before_the_next_one() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let fs = fs(dir.path()).await;
    let (applied, reached) = tokio::sync::oneshot::channel();
    let running = tokio::spawn({
        let fs = fs.clone();
        async move {
            fs.with_transaction(async move |tx| {
                change(tx).await?;
                tx.apply().await?;
                applied.send(()).unwrap();
                std::future::pending::<Result<(), TxError>>().await
            })
            .await
        }
    });
    reached.await.unwrap();
    running.abort();
    assert!(running.await.unwrap_err().is_cancelled());

    let seen = fs
        .with_transaction(async |_| Ok::<_, TxError>(theirs(dir.path())))
        .await
        .unwrap();
    assert_eq!(seen, old());
}

#[tokio::test(flavor = "multi_thread")]
async fn one_transaction_runs_at_a_time() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("count"), "0").unwrap();
    // Each has its own, as two programs would.
    let adding: Vec<_> = (0..8)
        .map(|_| {
            let root = dir.path().to_owned();
            tokio::spawn(async move {
                fs(&root)
                    .await
                    .with_transaction(async |tx| {
                        let count: u32 =
                            std::fs::read_to_string(root.join("count"))
                                .unwrap()
                                .parse()
                                .unwrap();
                        tx.write_file("count", text(&(count + 1).to_string()))
                            .await
                    })
                    .await
            })
        })
        .collect();
    for one in adding {
        one.await.unwrap().unwrap();
    }
    assert_eq!(tree(dir.path()), tree_of(&[("count", Some("8"))]));
}

#[tokio::test]
async fn a_hand_edit_is_kept_and_so_is_the_old_file() {
    for by_folder in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let fs = fs(dir.path()).await;
        let conflict = fs
            .with_transaction(async |tx| {
                change(tx).await?;
                tx.apply().await?;
                let placed = dir.path().join("mods/sodium.jar");
                if by_folder {
                    std::fs::remove_file(&placed).unwrap();
                    std::fs::create_dir(&placed).unwrap();
                } else {
                    std::fs::write(&placed, "mine").unwrap();
                }
                // A file of theirs in a folder of ours.
                std::fs::write(dir.path().join("shaders/theirs"), "x").unwrap();
                Err::<(), _>(TxError::Conflict {
                    path: "x".into(),
                    undone: true,
                })
            })
            .await;
        assert!(
            matches!(conflict, Err(TxError::Conflict { path, undone: false }) if path == "mods/sodium.jar")
        );
        let mut expected = old();
        expected.insert(
            "mods/sodium.jar".into(),
            (!by_folder).then(|| "mine".into()),
        );
        expected.insert("mods/sodium.jar.old".into(), Some("sodium 1".into()));
        expected.insert("shaders".into(), None);
        expected.insert("shaders/theirs".into(), Some("x".into()));
        assert_eq!(tree(dir.path()), expected);
        // It is over: the next one is not in its way.
        fs.with_transaction(async |tx| tx.remove("mods/sodium.jar.old").await)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn an_edit_after_a_change_was_planned_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let fs = fs(dir.path()).await;
    let config = dir.path().join("config/a.toml");
    for replaces in [true, false] {
        for by_folder in [false, true] {
            let conflict = fs
                .with_transaction(async |tx| {
                    if replaces {
                        tx.write_file("config/a.toml", text("ours")).await?;
                    } else {
                        tx.remove("config/a.toml").await?;
                    }
                    if by_folder {
                        std::fs::remove_file(&config).unwrap();
                        std::fs::create_dir(&config).unwrap();
                    } else {
                        std::fs::write(&config, "edited meanwhile").unwrap();
                    }
                    Ok(())
                })
                .await;
            assert!(
                matches!(conflict, Err(TxError::Conflict { path, undone: true }) if path == "config/a.toml")
            );
            let mut expected = old();
            let edited = (!by_folder).then(|| "edited meanwhile".to_owned());
            expected.insert("config/a.toml".into(), edited);
            assert_eq!(tree(dir.path()), expected);
            if by_folder {
                std::fs::remove_dir(&config).unwrap();
            }
            std::fs::write(&config, "a = 1").unwrap();
        }
    }
}

#[tokio::test]
async fn an_edit_in_a_folder_that_goes_is_kept() {
    let edits: [(&str, fn(&Path)); 3] = [
        ("config/a.toml", |config| {
            std::fs::write(config.join("a.toml"), "edited").unwrap();
        }),
        ("config/deep/new.toml", |config| {
            std::fs::write(config.join("deep/new.toml"), "new").unwrap();
        }),
        ("config/b.toml", |config| {
            std::fs::remove_file(config.join("b.toml")).unwrap();
        }),
    ];
    for (changed, edit) in edits {
        let dir = tempfile::tempdir().unwrap();
        let mut before = old();
        before.insert("config/deep".into(), None);
        before.insert("config/deep/c.toml".into(), Some("c".into()));
        lay(dir.path(), &before);
        let fs = fs(dir.path()).await;
        // What the transaction itself takes out of the folder is no edit.
        let removing = async |tx: &mut Transaction| {
            tx.rename("config/deep/c.toml", "c.toml").await?;
            tx.remove("config").await
        };
        let mut expected = Tree::new();
        let conflict = fs
            .with_transaction(async |tx| {
                removing(tx).await?;
                edit(&dir.path().join("config"));
                expected = theirs(dir.path());
                Ok(())
            })
            .await;
        assert!(
            matches!(&conflict, Err(TxError::Conflict { path, undone: true }) if path == changed),
            "{changed}: {conflict:?}"
        );
        assert_eq!(tree(dir.path()), expected);

        fs.with_transaction(removing).await.unwrap();
        expected.retain(|path, _| !path.starts_with("config"));
        expected.insert("c.toml".into(), Some("c".into()));
        assert_eq!(tree(dir.path()), expected);
    }
}

/// The transaction took a file out of a folder that goes, and a program writes that file again just
/// before the folder goes too.
#[tokio::test]
async fn a_file_written_again_in_a_folder_that_goes_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let config = dir.path().join("config");
    let mut taken = 0;
    let power = Power::with_hook({
        let config = config.clone();
        move |what, _| {
            if what == "rename" && !config.join("a.toml").exists() {
                taken += 1;
                if taken == 1 {
                    std::fs::write(config.join("a.toml"), "again").unwrap();
                }
            }
        }
    });
    let conflict = builder(dir.path(), &power)
        .make()
        .await
        .unwrap()
        .with_transaction(async |tx| {
            tx.remove("config/a.toml").await?;
            tx.remove("config").await
        })
        .await;
    assert!(
        matches!(&conflict, Err(TxError::Conflict { path, undone: false }) if path == "config/a.toml"),
        "{conflict:?}"
    );
    let mut expected = old();
    expected.insert("config/a.toml".into(), Some("again".into()));
    expected.insert("config/a.toml.old".into(), Some("a = 1".into()));
    assert_eq!(tree(dir.path()), expected);
}

/// Someone changes a folder that was written whole before it goes back.
#[tokio::test]
async fn an_edit_in_a_folder_written_whole_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let conflict = fs(dir.path())
        .await
        .with_transaction(async |tx| {
            change(tx).await?;
            let inside = tx.write_file("world/new", text("new")).await;
            assert_eq!(
                platform_tag(&inside.unwrap_err()),
                None,
                "it is one thing"
            );
            tx.apply().await?;
            std::fs::write(dir.path().join("world/mine"), "mine").unwrap();
            Err::<(), _>(TxError::Conflict {
                path: "x".into(),
                undone: true,
            })
        })
        .await;
    assert!(
        matches!(&conflict, Err(TxError::Conflict { path, undone: false }) if path == "world"),
        "{conflict:?}"
    );
    let tree = tree(dir.path());
    assert_eq!(tree["world/mine"].as_deref(), Some("mine"));
    assert_eq!(tree["world.old/level.dat"].as_deref(), Some("old level"));
    assert_eq!(tree["mods/sodium.jar"].as_deref(), Some("sodium 1"));
}

/// Going back checks that a file is still ours, then moves it: an edit in between is kept too, also
/// when the power goes out right after.
#[tokio::test]
async fn an_edit_while_going_back_is_kept() {
    let mut kept = 0;
    for count in 0.. {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a");
        std::fs::write(&file, "old").unwrap();
        let edited = Arc::new(Mutex::new(false));
        let power = Power::with_hook({
            let (file, edited) = (file.clone(), Arc::clone(&edited));
            move |what, path| {
                // Its new file has the first slot, and only moves there when going back.
                if what == "rename" && path.ends_with("/1") {
                    std::fs::write(&file, "mine").unwrap();
                    *edited.lock().unwrap() = true;
                }
            }
        });
        power.0.lock().unwrap().left = Some(count);
        let heard = Arc::new(Mutex::new(false));
        let hearing = |power: &Power| {
            let heard = Arc::clone(&heard);
            builder(dir.path(), power).on_conflict(move |_| {
                *heard.lock().unwrap() = true;
                Ok(())
            })
        };
        if let Ok(fs) = hearing(&power).make().await {
            let _ = fs
                .with_transaction(async |tx| {
                    tx.write_file("a", text("ours")).await?;
                    tx.apply().await?;
                    Err::<(), _>(TxError::Conflict {
                        path: "x".into(),
                        undone: true,
                    })
                })
                .await;
        }
        let _ = hearing(&Power::default()).make().await;
        fs(dir.path()).await;
        let expected = if *edited.lock().unwrap() {
            kept += 1;
            assert!(*heard.lock().unwrap(), "{count}");
            tree_of(&[("a", Some("mine")), ("a.old", Some("old"))])
        } else {
            tree_of(&[("a", Some("old"))])
        };
        assert_eq!(tree(dir.path()), expected, "{count}");
        if !power.went_out() {
            break;
        }
    }
    assert!(kept > 1);
}

/// A change that could not be undone is still reported when going back is cut short after it.
#[tokio::test]
async fn an_edit_is_reported_however_often_going_back_is_cut_short() {
    // The edit is in the way of taking a new file back, or of putting an old one back.
    edit_while_going_back(false).await;
    edit_while_going_back(true).await;
}

async fn edit_while_going_back(removed: bool) {
    let edited = if removed { "a" } else { "new" };
    let mut late = 0;
    for count in 0.. {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a"), "old").unwrap();
        let power = Power::default();
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hearing = |power: &Power| {
            let heard = Arc::clone(&heard);
            builder(dir.path(), power).on_conflict(move |path| {
                heard.lock().unwrap().push(path.to_owned());
                Ok(())
            })
        };
        let fs = hearing(&power).make().await.unwrap();
        let first = fs
            .with_transaction(async |tx| {
                if removed {
                    tx.remove("a").await?;
                } else {
                    tx.write_file("a", text("ours")).await?;
                    tx.write_file("new", text("ours")).await?;
                }
                tx.apply().await?;
                std::fs::write(dir.path().join(edited), "mine").unwrap();
                power.0.lock().unwrap().left = Some(count);
                Err::<(), _>(TxError::Conflict {
                    path: "x".into(),
                    undone: true,
                })
            })
            .await;
        // Without a journal it had ended, and only the answer was lost.
        let unended = dir.path().join(HOME).exists()
            && std::fs::read_dir(dir.path().join(HOME))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .any(|home| {
                    ["taking", "placing", "placed"]
                        .iter()
                        .any(|journal| home.join(journal).exists())
                });
        let second = hearing(&Power::default()).make().await;
        assert!(heard.lock().unwrap().iter().any(|p| p == edited), "{count}");
        let told = |result: Option<TxError>| matches!(result, Some(TxError::Conflict { path, undone: false }) if path == edited);
        if unended {
            late += 1;
            assert!(told(second.err()), "{count}");
        } else if !power.went_out() {
            assert!(told(first.err()), "{count}");
        }
        let expected = if removed {
            tree_of(&[("a", Some("mine")), ("a.old", Some("old"))])
        } else {
            tree_of(&[("a", Some("old")), ("new", Some("mine"))])
        };
        assert_eq!(tree(dir.path()), expected, "{count}");
        if !power.went_out() {
            break;
        }
    }
    assert!(late > 2, "{late}");
}

/// Windows does not let anyone delete it: the folder is open.
#[cfg(unix)]
#[tokio::test]
async fn a_folder_that_is_gone_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("server");
    std::fs::create_dir(&root).unwrap();
    let fs = fs(&root).await;
    std::fs::remove_dir(&root).unwrap();
    let gone = fs.with_transaction(async |_| Ok::<_, TxError>(())).await;
    assert_eq!(
        platform_tag(&gone.unwrap_err()),
        Some(SystemErrorTag::NotFound)
    );
}

#[tokio::test]
async fn a_file_that_appears_meanwhile_is_not_replaced() {
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let root = dir.path().to_owned();
    let power = Power::with_hook(move |what, path| {
        if (what, path) == ("rename", "mods/sodium.jar")
            && !root.join(path).exists()
        {
            std::fs::write(root.join(path), "theirs").unwrap();
        }
    });
    let fs = builder(dir.path(), &power).make().await.unwrap();
    let conflict = fs.with_transaction(async |tx| change(tx).await).await;
    assert!(matches!(conflict, Err(TxError::Conflict { .. })));
    let mut expected = old();
    expected.insert("mods/sodium.jar".into(), Some("theirs".into()));
    expected.insert("mods/sodium.jar.old".into(), Some("sodium 1".into()));
    assert_eq!(tree(dir.path()), expected);
}

/// Point `link` at the folder `to`, as a mod can without any privilege.
fn plant(to: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, link).unwrap();
    #[cfg(windows)]
    {
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([link, to])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }
}

#[tokio::test]
async fn a_planted_link_is_never_followed() {
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("sodium.jar"), "outside").unwrap();
    let untouched = tree(outside.path());

    // Before the transaction.
    let dir = tempfile::tempdir().unwrap();
    plant(outside.path(), &dir.path().join("mods"));
    let linked = fs(dir.path()).await;
    for refused in [
        linked
            .with_transaction(async |tx| {
                tx.write_file("mods/a", text("x")).await
            })
            .await,
        linked
            .with_transaction(async |tx| tx.remove("mods/sodium.jar").await)
            .await,
    ] {
        assert_eq!(
            platform_tag(&refused.unwrap_err()),
            Some(SystemErrorTag::BadResource)
        );
    }
    // The link itself can go, and what it points to stays.
    linked
        .with_transaction(async |tx| tx.remove("mods").await)
        .await
        .unwrap();
    assert_eq!(tree(dir.path()), Tree::new());
    assert_eq!(tree(outside.path()), untouched);

    // Between the planning and the moves: the old file is kept where no link is.
    let dir = tempfile::tempdir().unwrap();
    lay(dir.path(), &old());
    let fs = fs(dir.path()).await;
    let conflict = fs
        .with_transaction(async |tx| {
            tx.remove("mods/sodium.jar").await?;
            tx.apply().await?;
            std::fs::rename(dir.path().join("mods"), dir.path().join("moved"))
                .unwrap();
            plant(outside.path(), &dir.path().join("mods"));
            Err::<(), _>(TxError::Conflict {
                path: "x".into(),
                undone: true,
            })
        })
        .await;
    assert!(
        matches!(conflict, Err(TxError::Conflict { path, .. }) if path == "mods/sodium.jar")
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("sodium.jar.old")).unwrap(),
        "sodium 1"
    );
    assert_eq!(tree(outside.path()), untouched);

    // Where the transactions keep their own files.
    let dir = tempfile::tempdir().unwrap();
    plant(outside.path(), &dir.path().join(HOME));
    let refused = builder(dir.path(), &Power::default()).make().await;
    assert!(refused.is_err());
    assert_eq!(tree(outside.path()), untouched);
}

#[tokio::test]
async fn a_journal_that_names_a_path_outside_is_refused() {
    let mut refused =
        vec!["../outside", "mods/../../outside", ".copal-tx/lock"];
    // The same file as the last one here.
    if cfg!(windows) {
        refused.push(".COPAL-TX/lock");
    }
    for path in refused {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join(HOME).join(TxId::new().to_string());
        std::fs::create_dir_all(&home).unwrap();
        let mut plan = Plan::new(false);
        let spot = Spot::Disk(path.to_owned());
        plan.remove(path, spot, There::Other, HashMap::new());
        let journal = serde_json::to_vec(&plan).unwrap();
        std::fs::write(home.join("taking"), journal).unwrap();
        std::fs::write(home.join("1"), "planted").unwrap();
        let refused = builder(dir.path(), &Power::default()).make().await;
        let error = refused.err().unwrap();
        assert_eq!(platform_tag(&error), Some(SystemErrorTag::InvalidData));
        assert!(
            error.to_string().contains("it names a path it may not"),
            "{path}: {error}"
        );
    }
}

#[cfg(windows)]
mod windows {
    use std::os::windows::fs::OpenOptionsExt;

    use super::*;

    /// Hold a file as a program does that lets others read and write it, but not move it.
    fn hold(path: &Path) -> std::fs::File {
        const READ_AND_WRITE: u32 = 1 | 2;
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(READ_AND_WRITE)
            .open(path)
            .unwrap()
    }

    #[tokio::test]
    async fn nothing_moves_while_a_file_is_held() {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let power = Power::default();
        let fs = builder(dir.path(), &power).make().await.unwrap();
        let held = hold(&dir.path().join("mods/lithium.jar"));
        let busy = fs.with_transaction(async |tx| change(tx).await).await;
        assert_eq!(
            platform_tag(&busy.unwrap_err()),
            Some(SystemErrorTag::Busy)
        );
        assert_eq!(tree(dir.path()), old());
        let log = power.0.lock().unwrap().log.clone();
        assert!(
            !log.iter().any(|line| line.starts_with("rename")),
            "{log:?}"
        );
        drop(held);
        fs.with_transaction(async |tx| change(tx).await)
            .await
            .unwrap();
        assert_eq!(tree(dir.path()), new());
    }

    #[tokio::test]
    async fn a_file_held_halfway_puts_everything_back() {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let root = dir.path().to_owned();
        let held = Arc::new(Mutex::new(None));
        let holding = Arc::clone(&held);
        // The last check is done once the journal is written.
        let power = Power::with_hook(move |what, path| {
            if what == "rename" && path.ends_with("/taking") {
                let file = hold(&root.join("mods/lithium.jar"));
                *holding.lock().unwrap() = Some(file);
            }
        });
        let fs = builder(dir.path(), &power).make().await.unwrap();
        let busy = fs
            .with_transaction(async |tx| change(tx).await)
            .await
            .unwrap_err();
        assert_eq!(platform_tag(&busy), Some(SystemErrorTag::Busy));
        assert!(
            busy.to_string()
                .contains("mods/lithium.jar is open in another"),
            "{busy}"
        );
        assert_eq!(tree(dir.path()), old());
        assert!(held.lock().unwrap().take().is_some());
    }

    #[tokio::test]
    async fn a_folder_that_cannot_go_back_yet_is_refused_until_it_can() {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let mut held = None;
        let stuck = fs(dir.path())
            .await
            .with_transaction(async |tx| {
                change(tx).await?;
                tx.apply().await?;
                held = Some(hold(&dir.path().join("mods/sodium.jar")));
                Err::<(), _>(TxError::Conflict {
                    path: "x".into(),
                    undone: true,
                })
            })
            .await;
        assert!(matches!(stuck, Err(TxError::Unfinished(_))), "{stuck:?}");
        let refused = builder(dir.path(), &Power::default()).make().await;
        assert!(matches!(refused, Err(TxError::Unfinished(_))));
        drop(held);
        fs(dir.path()).await;
        assert_eq!(tree(dir.path()), old());
    }

    #[tokio::test]
    async fn a_read_only_file_is_replaced_and_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let path = dir.path().join("mods/sodium.jar");
        let mut permissions = std::fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).unwrap();
        fs(dir.path())
            .await
            .with_transaction(async |tx| change(tx).await)
            .await
            .unwrap();
        assert_eq!(tree(dir.path()), new());
    }

    #[tokio::test]
    async fn only_the_case_of_a_name_can_change() {
        let dir = tempfile::tempdir().unwrap();
        lay(dir.path(), &old());
        let fs = fs(dir.path()).await;
        fs.with_transaction(async |tx| {
            tx.rename("mods", "Mods").await?;
            tx.remove("MODS/SODIUM.jar").await
        })
        .await
        .unwrap();
        let tree = tree(dir.path());
        assert!(tree.contains_key("Mods/lithium.jar"), "{tree:?}");
        assert!(!tree.contains_key("Mods/sodium.jar"), "{tree:?}");
    }
}

#[derive(Debug, Clone)]
enum Op {
    Write(String, String),
    Remove(String),
    Rename(String, String),
    MakeDirectory(String),
    /// A folder written whole, with this text in a file in it.
    WriteDirectory(String, String),
}

#[derive(Debug, Clone, Copy)]
enum End {
    Commit,
    Fail,
    FailApplied,
    /// The power goes out after this many changes, then after this many while cleaning up, and
    /// each time these unsynced renames are lost.
    Crash(usize, usize, u32),
}

/// The changes on a map, one after another.
/// `whole` are the folders this transaction wrote whole, which it cannot change inside.
fn model(tree: &mut Tree, whole: &mut Vec<String>, op: &Op) -> Result<(), ()> {
    fn within(path: &str, folder: &str) -> bool {
        path.strip_prefix(folder)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    }
    fn make(tree: &mut Tree, path: &str) -> Result<(), ()> {
        if let Some((parent, _)) = path.rsplit_once('/') {
            make(tree, parent)?;
        }
        match tree.get(path) {
            Some(Some(_)) => Err(()),
            Some(None) => Ok(()),
            None => {
                tree.insert(path.to_owned(), None);
                Ok(())
            }
        }
    }
    fn make_parent(tree: &mut Tree, path: &str) -> Result<(), ()> {
        path.rsplit_once('/')
            .map_or(Ok(()), |(parent, _)| make(tree, parent))
    }
    let (Op::Write(path, _)
    | Op::Remove(path)
    | Op::Rename(path, _)
    | Op::MakeDirectory(path)
    | Op::WriteDirectory(path, _)) = op;
    let to = match op {
        Op::Rename(_, to) => to,
        _ => path,
    };
    if whole.iter().any(|whole| {
        [path, to]
            .into_iter()
            .any(|path| path != whole && within(path, whole))
    }) {
        return Err(());
    }
    let mut next = tree.clone();
    match op {
        Op::Write(path, text) => {
            make_parent(&mut next, path)?;
            if next.get(path) == Some(&None) {
                return Err(());
            }
            next.insert(path.clone(), Some(text.clone()));
        }
        Op::Remove(path) => {
            next.get(path).ok_or(())?;
            next.retain(|other, _| !within(other, path));
            whole.retain(|other| !within(other, path));
        }
        Op::Rename(from, to) => {
            next.get(from).ok_or(())?;
            if from != to {
                if within(to, from) {
                    return Err(());
                }
                make_parent(&mut next, to)?;
                if next.contains_key(to) {
                    return Err(());
                }
                for whole in whole.iter_mut() {
                    if within(whole, from) {
                        *whole = format!("{to}{}", &whole[from.len()..]);
                    }
                }
                next = next
                    .into_iter()
                    .map(|(path, text)| {
                        if within(&path, from) {
                            (format!("{to}{}", &path[from.len()..]), text)
                        } else {
                            (path, text)
                        }
                    })
                    .collect();
            }
        }
        Op::MakeDirectory(path) => make(&mut next, path)?,
        Op::WriteDirectory(path, text) => {
            make_parent(&mut next, path)?;
            if next.contains_key(path) {
                return Err(());
            }
            next.insert(path.clone(), None);
            next.insert(format!("{path}/a"), None);
            next.insert(format!("{path}/a/b"), Some(text.clone()));
            whole.push(path.clone());
        }
    }
    *tree = next;
    Ok(())
}

async fn run(tx: &mut Transaction, op: &Op) -> Result<(), TxError> {
    match op {
        Op::Write(path, body) => tx.write_file(path, text(body)).await,
        Op::Remove(path) => tx.remove(path).await,
        Op::Rename(from, to) => tx.rename(from, to).await,
        Op::MakeDirectory(path) => tx.make_directory(path).await,
        Op::WriteDirectory(path, text) => {
            let text = text.clone();
            tx.write_directory(path, move |folder| {
                folder.write("a/b", &mut text.as_bytes()).unwrap();
                Ok(())
            })
            .await
        }
    }
}

fn a_path() -> impl Strategy<Value = String> {
    prop::collection::vec(prop::sample::select(vec!["a", "b", "c"]), 1..4)
        .prop_map(|parts| parts.join("/"))
}

fn an_op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => (a_path(), "[xyz]").prop_map(|(path, text)| Op::Write(path, text)),
        2 => a_path().prop_map(Op::Remove),
        3 => (a_path(), a_path()).prop_map(|(from, to)| Op::Rename(from, to)),
        1 => a_path().prop_map(Op::MakeDirectory),
        2 => (a_path(), "[xyz]")
            .prop_map(|(path, text)| Op::WriteDirectory(path, text)),
    ]
}

fn an_end() -> impl Strategy<Value = End> {
    prop_oneof![
        3 => Just(End::Commit),
        1 => Just(End::Fail),
        1 => Just(End::FailApplied),
        3 => (0..60usize, 0..20usize, any::<u32>())
            .prop_map(|(first, second, lost)| End::Crash(first, second, lost)),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 48, ..ProptestConfig::default() })]

    /// Any transactions, one after another, do what the same changes do to a map.
    #[test]
    fn any_transactions_match_the_model(
        transactions in prop::collection::vec(
            (prop::collection::vec(an_op(), 0..8), an_end()),
            1..5,
        ),
    ) {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let mut before = Tree::new();
            for (ops, end) in transactions {
                let mut after = before.clone();
                let mut whole = Vec::new();
                let power = match end {
                    End::Crash(first, ..) => Power::for_changes(first),
                    _ => Power::default(),
                };
                let mut done = false;
                if let Ok(fs) = builder(dir.path(), &power).make().await {
                    done = fs
                        .with_transaction(async |tx| {
                            for op in &ops {
                                let expected = model(&mut after, &mut whole, op);
                                let result = run(tx, op).await;
                                if !power.went_out() {
                                    // One that fails changes nothing, and the rest go on.
                                    assert_eq!(result.is_ok(), expected.is_ok(), "{op:?}: {result:?}");
                                }
                            }
                            if matches!(end, End::FailApplied) {
                                tx.apply().await?;
                            }
                            match end {
                                End::Fail | End::FailApplied => {
                                    Err(TxError::Conflict { path: "x".into(), undone: true })
                                }
                                End::Commit | End::Crash(..) => Ok(()),
                            }
                        })
                        .await
                        .is_ok();
                }
                if let End::Crash(_, second, lost) = end {
                    let again = Power::for_changes(second);
                    if lost & 1 == 0 {
                        power.lose_unsynced(dir.path(), lost);
                    } else {
                        // Only the process died, and the power goes out later.
                        again.inherit(&power);
                    }
                    let _ = builder(dir.path(), &again).make().await;
                    again.lose_unsynced(dir.path(), lost);
                    fs(dir.path()).await;
                }
                let now = tree(dir.path());
                match end {
                    End::Commit => assert_eq!(&now, &after),
                    End::Fail | End::FailApplied => assert_eq!(&now, &before),
                    End::Crash(..) if done => assert_eq!(&now, &after),
                    End::Crash(..) => assert!(now == before || now == after, "{now:?}"),
                }
                before = now;
            }
        });
    }
}
