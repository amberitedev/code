//! Adding, updating, switching and removing one mod: its files and rows change together.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ::instances::adapters::sqlite::content_rows::tracked_files;
use ::instances::apply::{Placed, placed_files, set_placed_file};
use ::instances::content::{ContentError, InstallContent};
use ::instances::{ContentSourceKind, InstanceFile, ProjectType};

use crate::Engine;
use crate::state::tests::{add_instance, add_server, engine};

const ID: &str = "local:one";

async fn with_mod(dir: &Path) -> (Arc<Engine>, PathBuf) {
    let engine = engine(dir.to_owned()).await;
    add_instance(&engine, ID, "One").await;
    add_mod(engine).await
}

async fn add_mod(engine: Arc<Engine>) -> (Arc<Engine>, PathBuf) {
    let mods = engine.directories.instances_dir().join("One/mods");
    let added = engine.content_files.add_project_bytes(
        ID,
        "a-1.jar",
        "one".into(),
        None,
        Some(ProjectType::Mod),
        ContentSourceKind::Local,
        None,
        None,
    );
    assert_eq!(added.await.unwrap(), "mods/a-1.jar");
    (engine, mods)
}

async fn update(engine: &Engine) -> Result<String, ContentError> {
    let stored = engine.content_store.store_bytes("two").await.unwrap();
    let request = InstallContent {
        requested_path: "mods/a-2.jar",
        stored_file: &stored,
        project_type: ProjectType::Mod,
        source_kind: ContentSourceKind::Local,
        origin: None,
        enabled_override: None,
        previous_path: Some("mods/a-1.jar"),
    };
    engine.content_files.install_stored_file(ID, request).await
}

fn on_disk(mods: &Path) -> BTreeMap<String, String> {
    let files = fs::read_dir(mods).unwrap().map(|file| {
        let file = file.unwrap();
        let name = file.file_name().into_string().unwrap();
        (name, fs::read_to_string(file.path()).unwrap())
    });
    files.collect()
}

fn files<const N: usize>(files: [(&str, &str); N]) -> BTreeMap<String, String> {
    files.map(|(name, text)| (name.into(), text.into())).into()
}

async fn scan(engine: &Engine) -> Vec<InstanceFile> {
    let scanned = engine.content_files.sync_content_files(ID).await;
    scanned.unwrap()
}

async fn is_kept(engine: &Engine, text: &str) -> bool {
    let sha512 = copal_library::Sha512::of(text.as_bytes()).to_string();
    let kept = engine.content_store.lookup(&sha512).await.unwrap();
    kept.is_some()
}

#[tokio::test]
async fn a_new_version_stays_off_and_frozen_as_the_old_one_was() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    let content = &engine.content_files;
    content
        .toggle_disable_project(ID, "mods/a-1.jar", None)
        .await
        .unwrap();
    assert_eq!(on_disk(&mods), files([("a-1.jar.disabled", "one")]));
    content
        .set_project_locked(ID, "mods/a-1.jar", true)
        .await
        .unwrap();

    assert_eq!(update(&engine).await.unwrap(), "mods/a-2.jar");
    assert_eq!(on_disk(&mods), files([("a-2.jar.disabled", "two")]));
    assert!(content.is_project_locked(ID, "mods/a-2.jar").await.unwrap());
    let rows = scan(&engine).await;
    let rows: Vec<_> = rows
        .iter()
        .map(|row| (&*row.relative_path, row.enabled, row.missing))
        .collect();
    assert_eq!(rows, [("mods/a-2.jar", false, false)]);
}

#[tokio::test]
async fn a_new_version_does_not_go_over_someones_own_file() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    fs::write(mods.join("a-2.jar"), "mine").unwrap();

    let error = update(&engine).await.unwrap_err();
    assert!(matches!(error, ContentError::InTheWay(_)), "{error}");
    assert_eq!(
        on_disk(&mods),
        files([("a-1.jar", "one"), ("a-2.jar", "mine")])
    );
}

#[tokio::test]
async fn a_mod_whose_file_is_gone_is_switched_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    let content = &engine.content_files;
    let path = "mods/a-1.jar";
    fs::remove_file(mods.join("a-1.jar")).unwrap();
    assert!(scan(&engine).await[0].missing);

    content
        .toggle_disable_project(ID, path, Some(false))
        .await
        .unwrap();
    let row = scan(&engine).await.remove(0);
    assert!(row.missing && !row.enabled);

    content
        .toggle_disable_project(ID, path, Some(true))
        .await
        .unwrap();
    assert_eq!(on_disk(&mods), files([("a-1.jar", "one")]));
    let back = scan(&engine).await.remove(0);
    assert!(!back.missing && back.enabled);
    assert_eq!(back.id, row.id, "what names the row still finds it");

    fs::remove_file(mods.join("a-1.jar")).unwrap();
    scan(&engine).await;
    content.remove_project(ID, path).await.unwrap();
    assert!(scan(&engine).await.is_empty());
}

#[tokio::test]
async fn a_removed_mod_that_someone_edited_is_kept_in_the_library() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    fs::write(mods.join("a-1.jar"), "edited").unwrap();

    engine
        .content_files
        .remove_project(ID, "mods/a-1.jar")
        .await
        .unwrap();
    assert!(on_disk(&mods).is_empty());
    assert!(is_kept(&engine, "edited").await);
}

#[tokio::test]
async fn a_removed_mod_is_no_longer_the_packs() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, _) = with_mod(dir.path()).await;
    let path = "mods/a-1.jar";
    let placed = Placed {
        sha1: sha1_smol::Sha1::from("one").hexdigest(),
        by: ContentSourceKind::ModrinthModpack,
        project_id: None,
        on: true,
    };
    engine
        .pool
        .with_transaction(async |tx| {
            set_placed_file(&mut *tx, ID, path, Some(&placed)).await
        })
        .await
        .unwrap();

    engine.content_files.remove_project(ID, path).await.unwrap();
    assert!(placed_files(&engine.pool, ID).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_mod_someone_switched_by_hand_is_updated_as_it_is_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    let off = |name: &str| mods.join(format!("{name}.disabled"));
    fs::rename(mods.join("a-1.jar"), off("a-1.jar")).unwrap();
    update(&engine).await.unwrap();
    assert_eq!(on_disk(&mods), files([("a-2.jar.disabled", "two")]));

    fs::rename(off("a-2.jar"), mods.join("a-2.jar")).unwrap();
    let content = &engine.content_files;
    content.remove_project(ID, "mods/a-2.jar").await.unwrap();
    assert!(on_disk(&mods).is_empty());
}

/// A server's row that is missing is a file of its pack for players only.
#[tokio::test]
async fn a_servers_mod_whose_file_is_gone_stays_its_own_when_turned_off() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_owned()).await;
    add_server(&engine, ID, "One", 25565).await;
    let (engine, mods) = add_mod(engine).await;
    fs::remove_file(mods.join("a-1.jar")).unwrap();

    let content = &engine.content_files;
    let path = "mods/a-1.jar";
    content
        .toggle_disable_project(ID, path, Some(false))
        .await
        .unwrap();
    let tracked = tracked_files(&engine.pool, ID).await.unwrap();
    let [(file, sides)] = &tracked[..] else {
        panic!("{tracked:?}");
    };
    assert_eq!(file.relative_path, path);
    assert!(!sides.enabled);
}

#[tokio::test]
async fn a_switched_mod_comes_back_as_it_was_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mods) = with_mod(dir.path()).await;
    fs::write(mods.join("mine.jar"), "mine").unwrap();
    scan(&engine).await;
    fs::write(mods.join("a-1.jar"), "edited").unwrap();

    let content = &engine.content_files;
    for (name, text) in [("mine.jar", "mine"), ("a-1.jar", "edited")] {
        let path = format!("mods/{name}");
        let switch = |on| content.toggle_disable_project(ID, &path, Some(on));
        switch(false).await.unwrap();
        assert!(is_kept(&engine, text).await, "{name}");
        fs::remove_file(mods.join(format!("{name}.disabled"))).unwrap();
        switch(true).await.unwrap();
        assert_eq!(fs::read_to_string(mods.join(name)).unwrap(), text);
    }
}
