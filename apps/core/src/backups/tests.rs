//! The engine against a real in-memory database and a server folder on disk.

use std::io::{Read, Write};

use engine::install::stub::{self, Install};

use super::*;
use crate::{daemon::folders, db, servers::server_rows};

struct Setup {
    _dir: tempfile::TempDir,
    paths: Paths,
    db: SqlitePool,
    backups: Arc<Backups>,
    server: String,
}

async fn setup() -> Setup {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path());
    folders::create(&paths, None).unwrap();
    let db = db::memory().await;
    let servers = Servers::open_for_test(paths.clone(), db.clone()).await;
    let server = servers.create("A").await.unwrap().id;
    crate::servers::platform::set(
        servers.engine(),
        &server,
        &crate::servers::platform::Platform {
            loader: engine::state::ModLoader::Vanilla,
            game_version: "1.21.1".into(),
            loader_version: None,
        },
    )
    .await
    .unwrap();
    let world = paths.server(&server).join("world");
    std::fs::create_dir_all(world.join("region")).unwrap();
    std::fs::write(world.join("level.dat"), "level").unwrap();
    std::fs::write(world.join("region").join("r.0.0.mca"), "chunks").unwrap();
    std::fs::write(
        paths.server(&server).join("server.properties"),
        "motd=Hi\n",
    )
    .unwrap();
    std::fs::create_dir_all(paths.server(&server).join("mods")).unwrap();
    std::fs::write(paths.server(&server).join("mods").join("a.jar"), "mod")
        .unwrap();
    let backups = Backups::open(
        paths.clone(),
        db.clone(),
        servers,
        rsfx::reactivity::Reactivity::new(),
    )
    .await
    .unwrap();
    Setup {
        _dir: dir,
        paths,
        db,
        backups,
        server,
    }
}

fn entries(zip: &Path) -> Vec<String> {
    let mut archive =
        zip::ZipArchive::new(std::fs::File::open(zip).unwrap()).unwrap();
    let mut names: Vec<String> = (0..archive.len())
        .map(|index| {
            archive
                .by_index(index)
                .unwrap()
                .name()
                .unwrap()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_backup_holds_the_world_and_settings_and_restores_them() {
    let setup = setup().await;
    let backups = &setup.backups;
    let mut changed = Box::pin(
        backups.reactivity.stream([super::key(&setup.server)], || {
            std::future::ready(Ok::<_, rsfx::Never>(()))
        }),
    );
    futures::StreamExt::next(&mut changed).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("server.properties"), "motd=Hi\nwhite-list=true\n")
        .unwrap();
    let (id, operation) = backups
        .create(&setup.server, "First", Kind::Manual, None)
        .await
        .unwrap();
    backups.wait(operation).await.unwrap();
    futures::StreamExt::next(&mut changed).await;
    assert_eq!(backups.progress(operation), None, "it ended");
    let ran = records::operation(&setup.db, operation)
        .await
        .unwrap()
        .unwrap();
    let (started, finished) = (ran.started_at.unwrap(), ran.ended_at.unwrap());
    let now = crate::access::now();
    assert!((now - 60..=now).contains(&started), "{started}");
    assert!((started..=now).contains(&finished), "{finished}");
    let zip = backups.file(&setup.server, &id);
    assert_eq!(
        entries(&zip),
        [
            "core-backup.json",
            "server.properties",
            "world/",
            "world/level.dat",
            "world/region/",
            "world/region/r.0.0.mca"
        ]
    );

    std::fs::write(dir.join("world").join("level.dat"), "changed").unwrap();
    std::fs::write(dir.join("world").join("new.dat"), "added since").unwrap();
    std::fs::write(
        dir.join("server.properties"),
        "motd=Changed\nwhite-list=false\n",
    )
    .unwrap();
    let restore = backups.restore(&setup.server, &id, None).await.unwrap();
    backups.wait(restore).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("world").join("level.dat")).unwrap(),
        "level"
    );
    assert!(!dir.join("world").join("new.dat").exists());
    assert_eq!(
        std::fs::read_to_string(dir.join("server.properties")).unwrap(),
        "motd=Hi\nwhite-list=false\n",
        "who may join stays as it is now"
    );
    std::fs::remove_file(dir.join("server.properties")).unwrap();
    let restore = backups.restore(&setup.server, &id, None).await.unwrap();
    backups.wait(restore).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("server.properties")).unwrap(),
        "motd=Hi\nwhite-list=true\n",
        "a lost setting comes from the backup"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("mods").join("a.jar")).unwrap(),
        "mod"
    );
    let mut level = String::new();
    zip::ZipArchive::new(std::fs::File::open(&zip).unwrap())
        .unwrap()
        .by_name("world/level.dat")
        .unwrap()
        .read_to_string(&mut level)
        .unwrap();
    assert_eq!(level, "level");
}

#[tokio::test]
async fn each_kind_keeps_its_own_count() {
    let setup = setup().await;
    let backups = &setup.backups;
    records::set_schedule(
        &setup.db,
        &setup.server,
        records::Schedule {
            interval_hours: 24,
            keep: 3,
            skipped_at: None,
        },
    )
    .await
    .unwrap();
    for (kind, count) in [
        (Kind::Manual, 4),
        (Kind::Scheduled, 5),
        (Kind::PreUpdate, 4),
    ] {
        for _ in 0..count {
            let (_, operation) = backups
                .create(&setup.server, "x", kind, None)
                .await
                .unwrap();
            backups.wait(operation).await.unwrap();
        }
    }
    let kept = records::backups(&setup.db, &setup.server).await.unwrap();
    let count = |kind| kept.iter().filter(|backup| backup.kind == kind).count();
    assert_eq!(count(Kind::Manual), 4, "manual backups stay until deleted");
    assert_eq!(count(Kind::Scheduled), 3);
    assert_eq!(count(Kind::PreUpdate), 2);
    // Only the kept ones have files.
    let files = std::fs::read_dir(setup.paths.backups().join(&setup.server))
        .unwrap()
        .count();
    assert_eq!(files, kept.len());
}

const DAY: i64 = 24 * 3600;

/// The server ran and stopped a moment ago.
async fn ran(setup: &Setup) {
    server_rows::start_run(&setup.db, &setup.server, "run", now() - 100)
        .await
        .unwrap();
    server_rows::end_run(
        &setup.db,
        "run",
        &server_rows::Ended {
            at: now() - 50,
            outcome: server_rows::Outcome::Stopped,
            last_lines: None,
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn a_schedule_backs_up_only_a_world_that_may_have_changed() {
    let setup = setup().await;
    let backups = &setup.backups;
    let engine = backups.servers.engine().pool();
    let created: i64 =
        sqlx::query_scalar("SELECT created FROM instances WHERE id = ?")
            .bind(&setup.server)
            .fetch_one(engine)
            .await
            .unwrap();
    // A new server is not backed up while its first world is still being written.
    ran(&setup).await;
    backups.queue_due().await.unwrap();
    assert!(
        records::backups(&setup.db, &setup.server)
            .await
            .unwrap()
            .is_empty(),
        "not due on the day it was made"
    );
    assert_eq!(
        backups.next_scheduled(&setup.server).await.unwrap(),
        Some(created + DAY),
        "due an interval after it was made"
    );

    // The first time it comes due, a server that never ran is only checked.
    sqlx::query("UPDATE instances SET created = ? WHERE id = ?")
        .bind(created - 2 * DAY)
        .bind(&setup.server)
        .execute(engine)
        .await
        .unwrap();
    sqlx::query("DELETE FROM runs")
        .execute(&setup.db)
        .await
        .unwrap();
    backups.queue_due().await.unwrap();
    assert!(
        records::backups(&setup.db, &setup.server)
            .await
            .unwrap()
            .is_empty(),
        "never ran"
    );
    let skipped = records::schedule(&setup.db, &setup.server)
        .await
        .unwrap()
        .skipped_at
        .expect("the check is recorded");
    assert_eq!(
        backups.next_scheduled(&setup.server).await.unwrap(),
        Some(skipped + DAY),
        "due again an interval after the check"
    );

    // The schedule came due two days ago, and the server ran since.
    records::set_skipped(&setup.db, &setup.server, now() - 2 * DAY)
        .await
        .unwrap();
    ran(&setup).await;
    backups.queue_due().await.unwrap();
    let queued = records::backups(&setup.db, &setup.server).await.unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].kind, Kind::Scheduled);
    let operation =
        records::operations(&setup.db, &setup.server).await.unwrap()[0].id;
    backups.wait(operation).await.unwrap();
    backups.queue_due().await.unwrap();
    assert_eq!(
        records::backups(&setup.db, &setup.server)
            .await
            .unwrap()
            .len(),
        1,
        "not again within the interval"
    );
    let last = records::last_scheduled(&setup.db, &setup.server)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        backups.next_scheduled(&setup.server).await.unwrap(),
        Some(last.queued_at + DAY)
    );
}

#[tokio::test]
async fn a_failed_scheduled_backup_is_tried_again_within_the_hour() {
    let setup = setup().await;
    let backups = &setup.backups;
    records::set_skipped(&setup.db, &setup.server, now() - 2 * DAY)
        .await
        .unwrap();
    ran(&setup).await;
    // Nothing to copy from: the backup fails.
    let folder = setup.paths.server(&setup.server);
    let aside = setup.paths.server("aside");
    std::fs::rename(&folder, &aside).unwrap();
    backups.queue_due().await.unwrap();
    let operation =
        records::operations(&setup.db, &setup.server).await.unwrap()[0].id;
    assert!(backups.wait(operation).await.is_err());
    let failed = records::last_scheduled(&setup.db, &setup.server)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(failed.state, records::State::Failed);
    assert_eq!(
        backups.next_scheduled(&setup.server).await.unwrap(),
        Some(failed.queued_at + RETRY_FAILED),
        "sooner than the interval"
    );
    backups.queue_due().await.unwrap();
    assert_eq!(
        records::operations(&setup.db, &setup.server)
            .await
            .unwrap()
            .len(),
        1,
        "not yet"
    );

    // An hour on, with the folder back, the same backup is made again.
    std::fs::rename(&aside, &folder).unwrap();
    sqlx::query("UPDATE backup_operations SET queued_at = queued_at - 3600")
        .execute(&setup.db)
        .await
        .unwrap();
    backups.queue_due().await.unwrap();
    let operations =
        records::operations(&setup.db, &setup.server).await.unwrap();
    assert_eq!(operations.len(), 2);
    assert_eq!(operations[1].backup_id, failed.backup_id);
    backups.wait(operations[1].id).await.unwrap();
    let backup = records::backup(&setup.db, &setup.server, &failed.backup_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(backup.state, records::State::Done);
}

#[tokio::test]
async fn a_failed_backup_leaves_nothing_behind() {
    let setup = setup().await;
    let backups = &setup.backups;
    // The server's folder is gone, so there is nothing to copy from.
    std::fs::remove_dir_all(setup.paths.server(&setup.server)).unwrap();
    let (id, operation) = backups
        .create(&setup.server, "x", Kind::Manual, None)
        .await
        .unwrap();
    assert!(backups.wait(operation).await.is_err());
    let backup = records::backup(&setup.db, &setup.server, &id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(backup.state, records::State::Failed);
    let folder = setup.paths.backups().join(&setup.server);
    assert!(
        !folder.exists() || std::fs::read_dir(folder).unwrap().count() == 0
    );
}

#[tokio::test]
async fn a_cancelled_operation_never_runs_and_a_claimed_one_cannot_be_cancelled()
 {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path());
    folders::create(&paths, None).unwrap();
    let db = db::memory().await;
    // No engine runs here, so nothing claims the operations but the test.
    let servers = Servers::open_for_test(paths, db.clone()).await;
    let server = servers.create("A").await.unwrap().id;
    let queue = |name: &'static str| {
        let db = db.clone();
        let server = server.clone();
        async move {
            let backup = records::Backup {
                id: Uuid::new_v4().to_string(),
                server_id: server,
                name: name.into(),
                kind: Kind::Manual,
                state: records::State::Queued,
                created_at: now(),
            };
            let id = records::queue_backup(&db, &backup, None).await.unwrap();
            records::operation(&db, id).await.unwrap().unwrap()
        }
    };

    let cancelled = queue("cancelled").await;
    assert!(records::cancel(&db, &server, cancelled.id).await.unwrap());
    assert!(!records::start(&db, &cancelled).await.unwrap());

    let claimed = queue("claimed").await;
    assert!(records::start(&db, &claimed).await.unwrap());
    assert!(!records::cancel(&db, &server, claimed.id).await.unwrap());
    assert_eq!(
        records::operation(&db, claimed.id)
            .await
            .unwrap()
            .unwrap()
            .state,
        OpState::Running
    );
}

/// Make a backup of the set-up server and wait for it.
async fn backed_up(setup: &Setup) -> String {
    let (id, operation) = setup
        .backups
        .create(&setup.server, "x", Kind::Manual, None)
        .await
        .unwrap();
    setup.backups.wait(operation).await.unwrap();
    id
}

/// Starts an install of the server's instance that ends as `step`.
async fn install(setup: &Setup, step: Install) -> String {
    stub::installs(&setup.server, [step]);
    let engine = setup.backups.servers.engine();
    engine::install::install_existing_instance(engine, &setup.server, false)
        .await
        .unwrap()
}

/// Cancelling the install would put files from before it over the restored world.
#[tokio::test]
async fn a_restore_an_install_failed_before_restores_nothing() {
    let setup = setup().await;
    let (backups, server) = (&setup.backups, &setup.server);
    let level = setup.paths.server(server).join("world/level.dat");
    let id = backed_up(&setup).await;
    std::fs::write(&level, "changed").unwrap();

    let restore = backups.restore(server, &id, None).await.unwrap();
    let held = |servers: &Servers| servers.phase(server).is_some();
    // The backup before the restore holds the server while it copies. Whoever waits to copy from
    // then on is before the restore.
    backups.servers.until(held).await;
    let copying = backups.copying.lock().await;
    backups.servers.until(held).await;
    let execution_id = install(&setup, Install::Fail).await;
    let engine = backups.servers.engine();
    let failed = engine::install::settled(engine, &execution_id).await;
    assert!(failed.is_err());
    drop(copying);

    assert!(backups.wait(restore).await.is_err());
    assert_eq!(std::fs::read_to_string(&level).unwrap(), "changed");
}

/// It would hold files the install had half written.
#[tokio::test]
async fn a_backup_waits_for_an_install_to_end() {
    let setup = setup().await;
    let (backups, server) = (&setup.backups, &setup.server);
    let level = setup.paths.server(server).join("world/level.dat");
    let execution_id = install(&setup, Install::Hang).await;
    std::fs::write(&level, "half").unwrap();

    let zip = setup.paths.root().join("during.zip");
    let end_install = async {
        assert_eq!(backups.servers.phase(server), None, "it copies already");
        std::fs::write(&level, "whole").unwrap();
        let engine = backups.servers.engine();
        engine::install::cancel(engine, &execution_id).await;
    };
    let (size, ()) =
        tokio::join!(backups.snapshot(server, &zip, |_| {}), end_install);
    size.unwrap();
    let mut archive =
        zip::ZipArchive::new(std::fs::File::open(&zip).unwrap()).unwrap();
    let mut copied = String::new();
    let mut entry = archive.by_name("world/level.dat").unwrap();
    entry.read_to_string(&mut copied).unwrap();
    assert_eq!(copied, "whole");
}

/// An install lets go of its server once it is done, which can be before the copy is: a start
/// waits for a server that is taken.
#[tokio::test]
async fn a_backup_of_a_server_an_install_holds_takes_it_too() {
    let setup = setup().await;
    let (servers, server) = (&setup.backups.servers, &setup.server);
    let _hold = servers.hold(server).unwrap();
    let zip = setup.paths.root().join("held.zip");
    let copying = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let seen = {
        let (copying, servers) = (Arc::clone(&copying), Arc::clone(servers));
        let server = server.clone();
        move |_| {
            let taken = servers.is_copying(&server);
            copying.store(taken, std::sync::atomic::Ordering::SeqCst);
        }
    };
    setup.backups.snapshot(server, &zip, seen).await.unwrap();
    assert!(copying.load(std::sync::atomic::Ordering::SeqCst));
}

/// Whether a restore left its folder behind, or anything of it in the server folder.
fn restore_left_behind(setup: &Setup) -> bool {
    let named = |dir: PathBuf, prefix: &str| {
        std::fs::read_dir(dir).is_ok_and(|mut entries| {
            entries.any(|entry| {
                entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(prefix)
            })
        })
    };
    named(setup.paths.backups().join(&setup.server), "restore-")
        || named(setup.paths.server(&setup.server), ".core-restore-")
}

#[tokio::test]
async fn a_damaged_backup_changes_nothing_when_restored() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    // Damage the stored region file's bytes, so its checksum fails only once it is unpacked.
    let zip = setup.backups.file(&setup.server, &id);
    let mut bytes = std::fs::read(&zip).unwrap();
    let at = bytes
        .windows(6)
        .position(|window| window == b"chunks")
        .unwrap();
    bytes[at] = b'X';
    std::fs::write(&zip, bytes).unwrap();
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world").join("level.dat"), "now").unwrap();

    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    assert!(setup.backups.wait(restore).await.is_err());
    assert_eq!(
        std::fs::read_to_string(dir.join("world").join("level.dat")).unwrap(),
        "now"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("world/region/r.0.0.mca")).unwrap(),
        "chunks"
    );
    assert!(!restore_left_behind(&setup));
}

#[tokio::test]
async fn a_restore_replaces_only_the_worlds_and_settings_it_names() {
    let setup = setup().await;
    let dir = setup.paths.server(&setup.server);
    // The world is inside config, beside a config file a restore must not touch.
    std::fs::write(dir.join("server.properties"), "level-name=config/world\n")
        .unwrap();
    std::fs::create_dir_all(dir.join("config/world")).unwrap();
    std::fs::write(dir.join("config/world/level.dat"), "level").unwrap();
    std::fs::write(dir.join("config/other.toml"), "keep").unwrap();
    let id = backed_up(&setup).await;
    std::fs::write(dir.join("config/world/level.dat"), "changed").unwrap();
    std::fs::create_dir_all(dir.join("config/world_nether")).unwrap();
    std::fs::write(dir.join("config/world_nether/made-since"), "x").unwrap();

    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    setup.backups.wait(restore).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("config/world/level.dat")).unwrap(),
        "level"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("config/other.toml")).unwrap(),
        "keep"
    );
    // The backup speaks for the nether too, which did not exist then.
    assert!(!dir.join("config/world_nether").exists());
    // The world folder of the old name is not the backup's to touch.
    assert!(dir.join("world/level.dat").exists());
    assert!(!restore_left_behind(&setup));
}

#[tokio::test]
async fn a_backup_naming_more_than_it_may_is_refused_before_anything_changes() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let zip = setup.backups.file(&setup.server, &id);
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    writer.start_file(MANIFEST, options).unwrap();
    writer
        .write_all(br#"{"v":1,"worlds":["world"],"settings":[]}"#)
        .unwrap();
    writer.start_file("mods/a.jar", options).unwrap();
    writer.write_all(b"replaced").unwrap();
    writer.finish().unwrap();

    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    assert!(setup.backups.wait(restore).await.is_err());
    let dir = setup.paths.server(&setup.server);
    assert_eq!(
        std::fs::read_to_string(dir.join("mods").join("a.jar")).unwrap(),
        "mod"
    );
    assert!(dir.join("world").join("level.dat").exists());
}

#[tokio::test]
async fn files_are_listed_after_the_save_so_what_it_wrote_is_kept() {
    let setup = setup().await;
    let dir = setup.paths.server(&setup.server);
    let folder = Arc::new(Folder::open(&dir).unwrap());
    let destination = setup.paths.backups().join("after-save.zip");
    let flushed = dir.join("world").join("region").join("r.1.0.mca");
    let save = async {
        // What `save-all flush` writes.
        std::fs::write(&flushed, "flushed").unwrap();
        Ok(None)
    };
    copy(folder, &destination, |_| {}, save, || Ok(()))
        .await
        .unwrap();
    assert!(entries(&destination).contains(&"world/region/r.1.0.mca".into()));
}

#[tokio::test]
async fn a_copy_that_would_outlast_the_hold_fails_and_leaves_nothing() {
    let setup = setup().await;
    let folder =
        Arc::new(Folder::open(&setup.paths.server(&setup.server)).unwrap());
    let destination = setup.paths.backups().join("late.zip");
    let save = async { Ok(Some(Instant::now())) };
    let result = copy(folder, &destination, |_| {}, save, || Ok(())).await;
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert!(!destination.exists());
    assert!(!destination.with_extension("zip.part").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_copy_that_may_not_be_on_disk_fails_and_leaves_nothing() {
    use std::os::unix::fs::PermissionsExt;

    if nix::unistd::geteuid().is_root() {
        return;
    }
    let setup = setup().await;
    let folder =
        Arc::new(Folder::open(&setup.paths.server(&setup.server)).unwrap());
    let backups = setup.paths.backups().join(&setup.server);
    std::fs::create_dir_all(&backups).unwrap();
    // Files can be made in it, but it cannot be opened to sync it.
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o300))
        .unwrap();
    let result = copy(
        folder,
        &backups.join("x.zip"),
        |_| {},
        async { Ok(None) },
        || Ok(()),
    )
    .await;
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o700))
        .unwrap();
    assert!(matches!(result, Err(Error::Io(_))));
    assert_eq!(std::fs::read_dir(&backups).unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn a_file_that_became_private_during_the_copy_is_in_it() {
    use std::os::unix::fs::PermissionsExt;

    let setup = setup().await;
    let dir = setup.paths.server(&setup.server);
    let folder = Folder::open(&dir).unwrap();
    let listing = files(&folder).unwrap();
    let level = dir.join("world/level.dat");
    let set = |mode| {
        std::fs::set_permissions(&level, std::fs::Permissions::from_mode(mode))
    };
    set(0o000).unwrap();
    let path = setup.paths.backups().join("private.zip");
    write_zip(&folder, &listing, &path, None, &|_| {}, &|| Ok(set(0o600)?))
        .unwrap();
    assert!(entries(&path).contains(&"world/level.dat".into()));
}

#[tokio::test]
async fn a_file_the_game_has_open_is_listed_with_the_size_it_has_now() {
    let setup = setup().await;
    let server = setup.paths.server(&setup.server);
    let mut region = std::fs::File::options()
        .append(true)
        .open(server.join("world/region/r.0.0.mca"))
        .unwrap();
    region.write_all(b" and more").unwrap();
    let listing = files(&Folder::open(&server).unwrap()).unwrap();
    let region = ("world/region/r.0.0.mca".to_owned(), 15);
    assert!(listing.files.contains(&region), "{:?}", listing.files);
}

#[tokio::test]
async fn a_file_that_grows_past_its_listed_size_fails_the_copy() {
    let setup = setup().await;
    let folder = Folder::open(&setup.paths.server(&setup.server)).unwrap();
    let mut listing = files(&folder).unwrap();
    // As if a mod grew the region file between the listing and the copy.
    for (name, size) in &mut listing.files {
        if name.ends_with(".mca") {
            *size -= 1;
        }
    }
    let path = setup.paths.backups().join("grown.zip");
    assert!(matches!(
        write_zip(&folder, &listing, &path, None, &|_| {}, &|| Ok(())),
        Err(Error::Conflict(_))
    ));
}

#[test]
fn names_and_counts_a_restore_refuses_fail_the_backup() {
    // Fine on Linux, but a name Windows would change: a restore refuses it.
    assert!(restorable("world/bad:name").is_err());
    assert!(restorable("world/region/r.0.0.mca").is_ok());
    assert!(check_count(LIMITS.max_entries - 1).is_ok());
    assert!(check_count(LIMITS.max_entries).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn a_world_file_a_restore_would_refuse_fails_the_backup() {
    let setup = setup().await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world").join("bad:name"), "x").unwrap();
    let (id, operation) = setup
        .backups
        .create(&setup.server, "x", Kind::Manual, None)
        .await
        .unwrap();
    assert!(setup.backups.wait(operation).await.is_err());
    assert!(!setup.backups.file(&setup.server, &id).exists());
}

#[test]
fn a_manifest_naming_a_root_twice_is_refused() {
    let manifest = |worlds: &[&str], settings: &[&str]| Manifest {
        v: 1,
        worlds: worlds.iter().map(|name| (*name).to_owned()).collect(),
        settings: settings.iter().map(|name| (*name).to_owned()).collect(),
    };
    assert!(manifest(&["world"], &["server.properties"]).check().is_ok());
    for (worlds, settings) in [
        (
            &["world"][..],
            &["server.properties", "server.properties"][..],
        ),
        // One file where case does not count.
        (
            &["world"][..],
            &["server.properties", "SERVER.properties"][..],
        ),
        // The settings file inside the world folder.
        (&["server.properties"][..], &["server.properties"][..]),
    ] {
        assert!(
            manifest(worlds, settings).check().is_err(),
            "{worlds:?} {settings:?}"
        );
    }
}

/// A restore folder as a Core that stopped at `step` left it: the world moved aside, and from
/// unpacking on, part of the backup's world in its place.
fn interrupted(setup: &Setup, step: Step) -> PathBuf {
    let server = Folder::open(&setup.paths.server(&setup.server)).unwrap();
    let stage = setup
        .paths
        .backups()
        .join(&setup.server)
        .join("restore-interrupted");
    std::fs::create_dir_all(&stage).unwrap();
    let aside = Folder::open(&stage).unwrap();
    server.move_to("world", &aside, "old/world").unwrap();
    // By the time it unpacks, every root that existed is aside.
    if step != Step::Aside {
        server
            .move_to("server.properties", &aside, "old/server.properties")
            .unwrap();
        server.write("world/level.dat", &mut &b"half"[..]).unwrap();
    }
    drop(aside);
    write_json(
        &stage.join(JOURNAL),
        &Journal {
            v: 1,
            roots: vec![
                "world".into(),
                "world_nether".into(),
                "world_the_end".into(),
                "server.properties".into(),
            ],
            step,
        },
    )
    .unwrap();
    stage
}

#[tokio::test]
async fn a_restore_core_stopped_during_is_undone_before_the_server_can_start() {
    for step in [Step::Aside, Step::Unpack] {
        let setup = setup().await;
        let stage = interrupted(&setup, step);
        setup.backups.recover_restores().await;
        let dir = setup.paths.server(&setup.server);
        assert_eq!(
            std::fs::read_to_string(dir.join("world").join("level.dat"))
                .unwrap(),
            "level",
            "{step:?}"
        );
        assert!(dir.join("world/region/r.0.0.mca").exists(), "{step:?}");
        // A root the restore had not reached is left as it was.
        assert_eq!(
            std::fs::read_to_string(dir.join("server.properties")).unwrap(),
            "motd=Hi\n"
        );
        assert!(!stage.exists(), "{step:?}");
        // Nothing holds the server any more.
        assert!(setup.backups.stuck.lock().unwrap().is_empty());
        drop(setup.backups.servers.hold(&setup.server).unwrap());
    }
}

#[tokio::test]
async fn what_a_finished_restore_left_goes_while_its_server_runs() {
    let setup = setup().await;
    let stage = interrupted(&setup, Step::Done);
    setup.backups.servers.pretend_running(&setup.server);
    // It would wait for the server to end, if there was something to undo.
    let recover = Arc::clone(&setup.backups);
    recover.recover_restores_of(setup.server.clone()).await;
    assert!(!stage.exists());
    let level = setup.paths.server(&setup.server).join("world/level.dat");
    assert_eq!(std::fs::read_to_string(level).unwrap(), "half");
}

#[tokio::test]
async fn a_restore_that_cannot_be_undone_keeps_its_server_stopped() {
    let setup = setup().await;
    let stage = interrupted(&setup, Step::Unpack);
    std::fs::write(stage.join(JOURNAL), "not a journal").unwrap();
    setup.backups.recover_restores().await;
    assert!(stage.join("old/world/level.dat").exists());
    assert_eq!(setup.backups.stuck.lock().unwrap().len(), 1);
    assert!(setup.backups.servers.hold(&setup.server).is_err());
}

#[tokio::test]
async fn an_old_world_whose_journal_is_gone_goes_back_where_nothing_replaced_it()
 {
    let setup = setup().await;
    let stage = interrupted(&setup, Step::Aside);
    std::fs::remove_file(stage.join(JOURNAL)).unwrap();
    setup.backups.recover_restores().await;
    let dir = setup.paths.server(&setup.server);
    assert_eq!(
        std::fs::read_to_string(dir.join("world/level.dat")).unwrap(),
        "level"
    );
    assert!(!stage.exists());
    assert!(setup.backups.stuck.lock().unwrap().is_empty());
}

#[tokio::test]
async fn an_old_world_whose_journal_is_gone_is_kept_beside_the_one_in_its_place()
 {
    let setup = setup().await;
    let stage = interrupted(&setup, Step::Unpack);
    std::fs::remove_file(stage.join(JOURNAL)).unwrap();
    setup.backups.recover_restores().await;
    let read = |path: PathBuf| std::fs::read_to_string(path).unwrap();
    assert_eq!(read(stage.join("old/world/level.dat")), "level");
    let dir = setup.paths.server(&setup.server);
    assert_eq!(read(dir.join("world/level.dat")), "half");
    assert_eq!(setup.backups.stuck.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn undoing_a_restore_again_after_it_stopped_midway_keeps_the_old_world() {
    // A file where the second root's folder goes stops the undo: in the server's folder while it
    // removes the backup's files, in `old/` once it has put the world back.
    for (in_old, after_first) in [(false, None), (true, Some("level"))] {
        let setup = setup().await;
        let stage = interrupted(&setup, Step::Unpack);
        let dir = setup.paths.server(&setup.server);
        let folder = Folder::open(&dir).unwrap();
        let blocked = if in_old {
            stage.join("old")
        } else {
            dir.clone()
        }
        .join("blocked");
        std::fs::write(&blocked, "").unwrap();
        write_json(
            &stage.join(JOURNAL),
            &Journal {
                v: 1,
                roots: vec!["world".into(), "blocked/world".into()],
                step: Step::Unpack,
            },
        )
        .unwrap();
        let level =
            || std::fs::read_to_string(dir.join("world/level.dat")).ok();
        assert!(undo(&folder, &stage).is_err());
        assert_eq!(level().as_deref(), after_first);
        std::fs::remove_file(blocked).unwrap();
        undo(&folder, &stage).unwrap();
        assert_eq!(level().as_deref(), Some("level"));
        assert!(!stage.exists());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_world_file_written_as_0600_is_still_backed_up() {
    use std::os::unix::fs::PermissionsExt;

    let setup = setup().await;
    let level = setup.paths.server(&setup.server).join("world/level.dat");
    // As Minecraft writes it.
    std::fs::set_permissions(&level, std::fs::Permissions::from_mode(0o600))
        .unwrap();
    let id = backed_up(&setup).await;
    let zip = setup.backups.file(&setup.server, &id);
    assert!(entries(&zip).contains(&"world/level.dat".to_owned()));
}

#[tokio::test]
async fn a_restore_backs_up_the_world_it_replaces_first() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world").join("level.dat"), "since").unwrap();
    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    setup.backups.wait(restore).await.unwrap();
    let before = records::backups(&setup.db, &setup.server)
        .await
        .unwrap()
        .into_iter()
        .find(|backup| backup.name == "Before restore")
        .unwrap();
    assert_eq!(before.kind, Kind::PreUpdate);
    assert_eq!(before.state, records::State::Done);
    let mut level = String::new();
    zip::ZipArchive::new(
        std::fs::File::open(setup.backups.file(&setup.server, &before.id))
            .unwrap(),
    )
    .unwrap()
    .by_name("world/level.dat")
    .unwrap()
    .read_to_string(&mut level)
    .unwrap();
    assert_eq!(level, "since");
}

#[cfg(unix)]
#[tokio::test]
async fn no_restore_happens_when_the_world_cannot_be_backed_up_first() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world").join("level.dat"), "since").unwrap();
    // A name a backup refuses, so the backup before the restore fails.
    std::fs::write(dir.join("world").join("bad:name"), "x").unwrap();
    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    let error = setup.backups.wait(restore).await.unwrap_err();
    assert!(error.contains("nothing was restored"), "{error}");
    assert_eq!(
        std::fs::read_to_string(dir.join("world").join("level.dat")).unwrap(),
        "since"
    );
}

#[tokio::test]
async fn empty_folders_of_a_world_come_back_with_it() {
    let setup = setup().await;
    let dir = setup.paths.server(&setup.server);
    for empty in ["world/datapacks", "world/players"] {
        std::fs::create_dir_all(dir.join(empty)).unwrap();
    }
    let id = backed_up(&setup).await;
    std::fs::remove_dir_all(dir.join("world")).unwrap();
    let restore = setup
        .backups
        .restore(&setup.server, &id, None)
        .await
        .unwrap();
    setup.backups.wait(restore).await.unwrap();
    assert!(dir.join("world/datapacks").is_dir());
    assert!(dir.join("world/players").is_dir());
    assert!(dir.join("world/level.dat").is_file());
}
