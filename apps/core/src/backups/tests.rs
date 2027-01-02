//! The engine against a real in-memory database and a server folder on disk.

use std::{
    collections::BTreeMap,
    io::{Read, Write},
};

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
            loader: instances::ModLoader::Vanilla,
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
    // A file where the server's backups go: the backup fails.
    let blocked = setup.paths.backups().join(&setup.server);
    std::fs::write(&blocked, "").unwrap();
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

    // An hour on, with that file gone, the same backup is made again.
    std::fs::remove_file(&blocked).unwrap();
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

/// The install waits for the server to stop, so the backup would wait for that too, and hold up
/// those of every other server.
#[tokio::test]
async fn a_backup_of_a_server_that_runs_waits_for_no_install() {
    let setup = setup().await;
    let (backups, server) = (&setup.backups, &setup.server);
    let _install = install(&setup, Install::Hang).await;
    backups.servers.pretend_running(server);
    let zip = setup.paths.root().join("running.zip");
    // It gets as far as asking the game to save, and this one has no Java.
    assert!(backups.snapshot(server, &zip, |_| {}).await.is_err());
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

/// Whether a restore left anything of its own in the server folder.
fn restore_left_behind(setup: &Setup) -> bool {
    std::fs::read_dir(setup.paths.server(&setup.server))
        .unwrap()
        .any(|entry| {
            let name = entry.unwrap().file_name();
            let name = name.to_string_lossy();
            name == copal_files::TX_FOLDER
                || name == UNFINISHED
                || name.starts_with(KEPT)
        })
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

/// Every file in `root` with its text, and every folder, by path.
fn tree(root: &Path) -> BTreeMap<String, Option<String>> {
    fn walk(
        root: &Path,
        dir: &Path,
        found: &mut BTreeMap<String, Option<String>>,
    ) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(root).unwrap().to_string_lossy();
            let name = name.replace('\\', "/");
            if path.is_dir() {
                found.insert(name, None);
                walk(root, &path, found);
            } else {
                let text = std::fs::read_to_string(&path).unwrap();
                found.insert(name, Some(text));
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, root, &mut found);
    found
}

const KILLED_IN: &str = "CORE_TEST_RESTORE_FOLDER";
const KILLED_BACKUP: &str = "CORE_TEST_RESTORE_BACKUP";

/// Not a test by itself: the process that [`ends_by_itself`] starts, which ends before one of its
/// changes. It restores a backup, or without one does what Core does when it starts.
#[tokio::test]
async fn the_restore_that_is_killed() {
    let Some(root) = std::env::var_os(KILLED_IN).map(PathBuf::from) else {
        return;
    };
    match std::env::var_os(KILLED_BACKUP) {
        Some(zip) => restore(&root, Path::new(&zip)).await.unwrap(),
        None => drop(settled(&root).await),
    }
}

/// Whether the process got to its end, and was not killed before change number `die_at`.
fn ends_by_itself(root: &Path, zip: Option<&Path>, die_at: usize) -> bool {
    use copal_files::crash_test::{DIE_AT, DIED};
    let mut process =
        std::process::Command::new(std::env::current_exe().unwrap());
    process
        .args(["--exact", "backups::tests::the_restore_that_is_killed"])
        .env(KILLED_IN, root)
        .env(DIE_AT, die_at.to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(zip) = zip {
        process.env(KILLED_BACKUP, zip);
    }
    let status = process.status().unwrap();
    assert!(status.success() || status.code() == Some(DIED), "{status}");
    status.success()
}

/// A server folder whose world is not the backup's any more, and one of whose worlds is new since.
fn lay_changed(root: &Path) {
    for (path, text) in [
        ("world/level.dat", "since"),
        ("world/region/r.0.0.mca", "more chunks"),
        ("world/playerdata/a.dat", "a player"),
        ("world_nether/level.dat", "made since"),
        ("mods/a.jar", "mod"),
        ("server.properties", "motd=Since\nwhite-list=true\n"),
    ] {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}

#[tokio::test]
async fn a_killed_restore_leaves_the_whole_old_or_the_whole_new_world() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let zip = setup.backups.file(&setup.server, &id);
    let folder = || {
        let dir = tempfile::tempdir().unwrap();
        lay_changed(dir.path());
        dir
    };
    let old = tree(folder().path());
    let new = {
        let dir = folder();
        restore(dir.path(), &zip).await.unwrap();
        tree(dir.path())
    };
    assert_eq!(new["world/level.dat"].as_deref(), Some("level"));
    assert_eq!(
        new["server.properties"].as_deref(),
        Some("motd=Hi\nwhite-list=true\n")
    );
    assert!(!new.contains_key("world_nether"));

    let mut ends = [0, 0];
    for first in 0.. {
        // Core's next start is killed too, each time somewhere else.
        let second = first * 7 % 30;
        let dir = folder();
        let finished = ends_by_itself(dir.path(), Some(&zip), first);
        ends_by_itself(dir.path(), None, second);
        drop(settled(dir.path()).await.unwrap());
        let end = tree(dir.path());
        assert!(end == old || end == new, "{first}, {second}: {end:#?}");
        assert!(!finished || end == new, "{first}, {second}");
        ends[usize::from(end == new)] += 1;
        if finished {
            break;
        }
    }
    assert!(ends[0] > 0 && ends[1] > 0, "{ends:?}");
}

/// Kill a restore once the server's folder looks as `until` says.
fn cut_short(setup: &Setup, backup: &str, until: impl Fn(&Path) -> bool) {
    let root = setup.paths.server(&setup.server);
    let zip = setup.backups.file(&setup.server, backup);
    for die_at in 0.. {
        assert!(!ends_by_itself(&root, Some(&zip), die_at));
        if until(&root) {
            break;
        }
    }
}

fn world_is_away(root: &Path) -> bool {
    !root.join("world").exists()
}

#[tokio::test]
async fn a_restore_core_stopped_during_is_undone_before_the_server_can_start() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world/level.dat"), "since").unwrap();
    let before = tree(&dir);
    cut_short(&setup, &id, world_is_away);
    setup.backups.recover_restores().await.unwrap();
    assert_eq!(tree(&dir), before);
    // Nothing holds the server any more.
    drop(setup.backups.servers.hold(&setup.server).unwrap());
}

#[tokio::test]
async fn a_restore_core_stopped_during_waits_until_its_server_is_off() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    let before = tree(&dir);
    cut_short(&setup, &id, world_is_away);
    let half = tree(&dir);
    let servers = &setup.backups.servers;
    servers.pretend_running(&setup.server);
    setup.backups.recover_restores().await.unwrap();
    assert_eq!(tree(&dir), half);

    servers.pretend_ended(&setup.server);
    let transaction = dir.join(copal_files::TX_FOLDER);
    servers
        .until(|servers| {
            servers.phase(&setup.server).is_none() && !transaction.exists()
        })
        .await;
    assert_eq!(tree(&dir), before);
}

#[tokio::test]
async fn a_restore_nobody_can_undo_stops_the_server_until_another_which_keeps_everything()
 {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world/level.dat"), "since").unwrap();
    // Everything in it but the files that wait there, which have numbers, is its journal.
    cut_short(&setup, &id, world_is_away);
    let left = std::fs::read_dir(dir.join(copal_files::TX_FOLDER))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.is_dir())
        .unwrap();
    for entry in std::fs::read_dir(left).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy();
        if name.parse::<usize>().is_err() {
            std::fs::write(&path, "not a journal").unwrap();
        }
    }
    setup.backups.recover_restores().await.unwrap();
    assert!(setup.backups.servers.hold(&setup.server).is_err());
    let Err(ServerError::StartFailed(why)) =
        setup.backups.servers.start(&setup.server).await
    else {
        panic!("it can start");
    };
    assert!(why.contains("Nothing was deleted"), "{why}");
    assert!(why.contains(&*dir.to_string_lossy()), "{why}");

    let half = setup
        .backups
        .create(&setup.server, "half", Kind::Manual, None)
        .await
        .unwrap();
    assert!(setup.backups.wait(half.1).await.is_err());

    // A backup that cannot be restored changes nothing about that.
    let zip = setup.backups.file(&setup.server, &id);
    let whole = std::fs::read(&zip).unwrap();
    std::fs::write(&zip, "damaged").unwrap();
    let again = async || {
        let restore = setup
            .backups
            .restore(&setup.server, &id, None)
            .await
            .unwrap();
        setup.backups.wait(restore).await
    };
    assert!(again().await.is_err());
    assert!(setup.backups.servers.held_because(&setup.server).is_some());

    std::fs::write(&zip, whole).unwrap();
    again().await.unwrap();
    let now = tree(&dir);
    assert_eq!(now["world/level.dat"].as_deref(), Some("level"));
    assert_eq!(now["server.properties"].as_deref(), Some("motd=Hi\n"));
    let kept = now.iter().any(|(path, text)| {
        path.starts_with(KEPT) && text.as_deref() == Some("since")
    });
    assert!(kept, "{now:#?}");
    assert!(!dir.join(UNFINISHED).exists());
    drop(setup.backups.servers.hold(&setup.server).unwrap());
}

#[tokio::test]
async fn a_world_changed_before_its_restore_is_undone_stays_stopped_and_whole()
{
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    let level = dir.join("world/level.dat");
    std::fs::write(&level, "since").unwrap();
    cut_short(&setup, &id, |_| {
        std::fs::read_to_string(&level).is_ok_and(|level| level == "level")
    });
    std::fs::write(dir.join("world/.DS_Store"), "theirs").unwrap();

    setup.backups.recover_restores().await.unwrap();
    assert!(setup.backups.servers.held_because(&setup.server).is_some());
    // As when Core starts again.
    setup.backups.stuck.lock().unwrap().clear();
    setup.backups.recover_restores().await.unwrap();
    let why = setup.backups.servers.held_because(&setup.server).unwrap();
    assert!(why.contains("Nothing was deleted"), "{why}");
    let old = std::fs::read_to_string(dir.join("world.old/level.dat"));
    assert_eq!(old.unwrap(), "since");

    let again = setup.backups.restore(&setup.server, &id, None).await;
    setup.backups.wait(again.unwrap()).await.unwrap();
    let now = tree(&dir);
    assert_eq!(now["world/level.dat"].as_deref(), Some("level"));
    assert!(!now.contains_key("world/.DS_Store"));
    assert!(now.iter().any(|(path, text)| {
        path.starts_with(KEPT) && text.as_deref() == Some("theirs")
    }));
    assert_eq!(now["world.old/level.dat"].as_deref(), Some("since"));
    drop(setup.backups.servers.hold(&setup.server).unwrap());
}

#[tokio::test]
async fn a_mixed_world_is_known_wherever_core_is_killed() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let zip = setup.backups.file(&setup.server, &id);
    // Killed at `first`, the backup's world is in place and the restore is not over.
    let folder = |first| {
        let dir = tempfile::tempdir().unwrap();
        lay_changed(dir.path());
        assert!(!ends_by_itself(dir.path(), Some(&zip), first));
        let level = std::fs::read_to_string(dir.path().join("world/level.dat"));
        (dir, level.is_ok_and(|level| level == "level"))
    };
    let first = (0..).find(|first| folder(*first).1).unwrap();
    for second in 0.. {
        let (dir, _) = folder(first);
        std::fs::write(dir.path().join("world/.DS_Store"), "theirs").unwrap();
        let ended = ends_by_itself(dir.path(), None, second);
        let settled = settled(dir.path()).await;
        assert!(matches!(settled, Err(Error::Mixed(_))), "{second}");
        if ended {
            break;
        }
    }
}

#[tokio::test]
async fn a_restore_keeps_a_world_the_server_no_longer_uses() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world/level.dat"), "since").unwrap();
    std::fs::write(dir.join("server.properties"), "level-name=other\n")
        .unwrap();

    let restore = setup.backups.restore(&setup.server, &id, None).await;
    setup.backups.wait(restore.unwrap()).await.unwrap();
    let now = tree(&dir);
    assert_eq!(now["world/level.dat"].as_deref(), Some("level"));
    let kept = now.iter().any(|(path, text)| {
        path.starts_with(KEPT) && text.as_deref() == Some("since")
    });
    assert!(kept, "{now:#?}");
}

/// Copies what is in `from`, but for the lock that a running transaction holds.
fn copy_all(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let path = entry.unwrap().path();
        let to = to.join(path.file_name().unwrap());
        if path.is_dir() {
            copy_all(&path, &to);
        } else if let Err(error) = std::fs::copy(&path, to) {
            assert_eq!(std::fs::metadata(&path).unwrap().len(), 0, "{error}");
        }
    }
}

/// Only the engine knows that it was done, and Core would undo it.
#[tokio::test]
async fn a_restore_keeps_an_install_that_stopped_once_it_was_done() {
    for done in [true, false] {
        let setup = setup().await;
        let id = backed_up(&setup).await;
        let dir = setup.paths.server(&setup.server);
        let stopped = tempfile::tempdir().unwrap();
        // Ends here, as Windows does not delete a folder that is open.
        let install = {
            let files = TxFileSystem::builder(Folder::open(&dir).unwrap())
                .verify_commit(|_: copal_files::TxId| async { Ok(true) })
                .make()
                .await
                .unwrap();
            let install = files.with_transaction(async |tx| {
                tx.remove("mods/a.jar").await?;
                tx.write_file("mods/b.jar", "new".as_bytes()).await?;
                let id = tx.apply().await?;
                copy_all(&dir, stopped.path());
                Ok::<_, TxError>(id)
            });
            install.await.unwrap()
        };
        std::fs::remove_dir_all(&dir).unwrap();
        copy_all(stopped.path(), &dir);
        assert!(
            TxFileSystem::is_half_done(&Folder::open(&dir).unwrap()).unwrap()
        );
        sqlx::query("INSERT INTO file_transactions VALUES (?, ?)")
            .bind(&setup.server)
            .bind(done.then(|| install.to_string()))
            .execute(setup.backups.servers.engine().pool())
            .await
            .unwrap();

        let restore = setup.backups.restore(&setup.server, &id, None).await;
        setup.backups.wait(restore.unwrap()).await.unwrap();
        let now = tree(&dir);
        assert_eq!(now.contains_key("mods/b.jar"), done, "{now:#?}");
        assert_eq!(now.contains_key("mods/a.jar"), !done, "{now:#?}");
        assert!(!now.contains_key(copal_files::TX_FOLDER), "{now:#?}");
    }
}

/// Windows does not move a folder while a file in it is open.
#[cfg(windows)]
#[tokio::test]
async fn a_restore_while_a_world_file_is_open_changes_nothing() {
    let setup = setup().await;
    let id = backed_up(&setup).await;
    let dir = setup.paths.server(&setup.server);
    std::fs::write(dir.join("world/level.dat"), "since").unwrap();
    let before = tree(&dir);
    let zip = setup.backups.file(&setup.server, &id);
    let open = std::fs::File::open(dir.join("world/level.dat")).unwrap();
    assert!(restore(&dir, &zip).await.is_err());
    assert_eq!(tree(&dir), before);
    drop(open);
    restore(&dir, &zip).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("world/level.dat")).unwrap(),
        "level"
    );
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
