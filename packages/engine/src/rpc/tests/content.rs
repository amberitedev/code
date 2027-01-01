//! The content calls each fail with their own errors.

use futures::StreamExt;
use rsfx::persistence::BackingPersistence;
use rsfx::rpc::RpcClient;
use serde_json::json;
use shared::Side;
use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use super::super::EngineRpcs;
use super::super::engine_rpcs::RemoveInstance;
use super::super::engine_rpcs::{
    AddProjectFromVersion, CleanStore, CreateContentGroup, DeleteContentGroup,
    GetLinkedModpack, GetStoreUsage, InstallProjectWithDependencies,
    ListInstallCandidates, ListInstanceProjects, ListPackExportCandidates,
    OrderContentGroups, RefreshContentUpdates, RemoveProject,
    RenameContentGroup, RepairContent, SetContentGroup, SetProjectLocked,
    SetSide, SetSidesUnlocked, SwitchProjectVersion, SyncContentFiles,
    ToggleProject, UpdateProject, WatchContent, WatchContentGroups,
};
use super::{
    Ended, FakeModrinth, client, config, failed, failure, list_until, mine,
    serve,
};
use crate::Engine;
use crate::saved::Freshness;
use crate::state::tests::{add_instance, engine};
use ::instances::{EditInstance, InstanceInstallStage, InstanceLink};

rsfx::import!({
    ContentGroup, ContentRow, ContentSide, ContentType, DownloadReason, ProjectType
} from "@amberite/contracts/engine");
rsfx::import!({ Environment } from "@amberite/contracts/modrinth");

/// A client of an engine of `side` that lets its host in everywhere, with the instance `mine`,
/// and the page Modrinth's answers are cached in.
async fn modrinth_host(
    dir: &std::path::Path,
    side: Side,
) -> (Arc<Engine>, RpcClient<EngineRpcs>, BackingPersistence) {
    let config = config(dir.to_path_buf()).await;
    let page = config.persistence.clone();
    let engine = super::engine_with_mine(config, side).await;
    std::fs::create_dir_all(mine(dir).join("mods")).unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    (engine, client, page)
}

/// Modrinth already answered that `key` has no such thing.
async fn not_found(page: &BackingPersistence, key: &str, tag: &str) {
    let cause = json!([{ "_tag": "Fail", "error": { "_tag": tag } }]);
    page.make("modrinth")
        .set(key, json!({ "_tag": "Failure", "cause": cause }), None)
        .await
        .unwrap();
}

fn toggle(path: &str) -> ToggleProject {
    ToggleProject {
        instance_id: "mine".into(),
        project_path: path.into(),
        desired_enabled: None,
    }
}

fn remove(path: &str) -> RemoveProject {
    RemoveProject {
        instance_id: "mine".into(),
        project_path: path.into(),
    }
}

fn freeze(path: &str) -> SetProjectLocked {
    SetProjectLocked {
        instance_id: "mine".into(),
        project_path: path.into(),
        locked: true,
    }
}

fn switch(path: &str) -> SwitchProjectVersion {
    SwitchProjectVersion {
        instance_id: "mine".into(),
        project_path: path.into(),
        version_id: "v".into(),
    }
}

fn update(path: &str) -> UpdateProject {
    UpdateProject {
        instance_id: "mine".into(),
        project_path: path.into(),
    }
}

fn side(path: &str) -> SetSide {
    SetSide {
        instance_id: "mine".into(),
        project_path: path.into(),
        side: ContentSide::Server,
        enabled: false,
    }
}

fn watch(instance_id: &str) -> WatchContent {
    WatchContent {
        instance_id: instance_id.into(),
    }
}

fn candidates() -> ListInstallCandidates {
    ListInstallCandidates {
        project_id: "p".into(),
        project_type: ProjectType::Mod,
        targets: vec![],
    }
}

#[tokio::test]
async fn access_fails_as_each_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let theirs = RemoveProject {
        instance_id: "theirs".into(),
        project_path: "mods/a.jar".into(),
    };
    assert_eq!(failed(client.call(theirs).await), "Forbidden");
    let mut theirs = client.stream(watch("theirs"));
    assert_eq!(failed(theirs.next().await.unwrap()), "Forbidden");
    let theirs = CreateContentGroup {
        instance_id: "theirs".into(),
        ..group("Speed", &[])
    };
    assert_eq!(failed(client.call(theirs).await), "Forbidden");
    let mut theirs = client.stream(watch_groups("theirs"));
    assert_eq!(failed(theirs.next().await.unwrap()), "Forbidden");
    // Install candidates need the engine's owner, which this caller is not.
    assert_eq!(failed(client.call(candidates()).await), "Forbidden");

    let (_, host, _) =
        modrinth_host(&dir.path().join("host"), Side::Client).await;
    let ghost = ToggleProject {
        instance_id: "ghost".into(),
        project_path: "mods/a.jar".into(),
        desired_enabled: None,
    };
    assert_eq!(failed(host.call(ghost).await), "InstanceNotFound");
    let mut ghost = host.stream(watch("ghost"));
    assert_eq!(failed(ghost.next().await.unwrap()), "InstanceNotFound");

    let ended = serve(engine(dir.path().join("ended")).await, Arc::new(Ended));
    assert_eq!(
        failed(ended.call(toggle("mods/a.jar")).await),
        "SessionEnded"
    );
    assert_eq!(failed(ended.call(candidates()).await), "SessionEnded");
}

#[tokio::test]
async fn an_instance_that_installs_keeps_its_content() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client, _) = modrinth_host(dir.path(), Side::Client).await;
    ::instances::commands::set_instance_install_stage(
        "mine",
        InstanceInstallStage::PackInstalling,
        &engine.pool,
    )
    .await
    .unwrap();

    let error = failure(client.call(remove("mods/a.jar")).await);
    assert_eq!(error["_tag"], "ContentLocked");
    assert_eq!(error["reason"], "installing");
    let version = AddProjectFromVersion {
        instance_id: "mine".into(),
        version_id: "v".into(),
        reason: DownloadReason::Standalone,
        dependent_on_version_id: None,
    };
    assert_eq!(failed(client.call(version).await), "ContentLocked");
}

#[tokio::test]
async fn a_path_outside_the_instance_is_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;

    for path in ["../outside.jar", "mods/../../outside.jar"] {
        let error = failure(client.call(toggle(path)).await);
        assert_eq!(error["_tag"], "InvalidPath");
        assert_eq!(error["path"], path);
        assert_eq!(failed(client.call(remove(path)).await), "InvalidPath");
        assert_eq!(failed(client.call(freeze(path)).await), "InvalidPath");
        assert_eq!(failed(client.call(switch(path)).await), "InvalidPath");
        assert_eq!(failed(client.call(update(path)).await), "InvalidPath");
    }
    let parent = ListPackExportCandidates {
        instance_id: "mine".into(),
        parent: Some("../outside".into()),
    };
    assert_eq!(failed(client.call(parent).await), "InvalidPath");
}

#[tokio::test]
async fn content_the_instance_does_not_have_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;

    let error = failure(client.call(toggle("mods/none.jar")).await);
    assert_eq!(error["_tag"], "ContentNotFound");
    assert_eq!(error["path"], "mods/none.jar");
    assert_eq!(
        failed(client.call(freeze("mods/none.jar")).await),
        "ContentNotFound"
    );
    // A folder that holds no content is not content either.
    assert_eq!(
        failed(client.call(remove("options.txt")).await),
        "ContentNotFound"
    );
}

#[tokio::test]
async fn a_frozen_file_keeps_its_version() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;
    std::fs::write(mine(dir.path()).join("mods/a.jar"), b"not a jar").unwrap();
    client
        .call(SyncContentFiles {
            instance_id: "mine".into(),
        })
        .await
        .unwrap();
    client.call(freeze("mods/a.jar")).await.unwrap();

    let error = failure(client.call(switch("mods/a.jar")).await);
    assert_eq!(error["_tag"], "ProjectFrozen");
    assert_eq!(error["path"], "mods/a.jar");
    assert_eq!(
        failed(client.call(update("mods/a.jar")).await),
        "ProjectFrozen"
    );
}

#[tokio::test]
async fn a_version_modrinth_does_not_have_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, page) = modrinth_host(dir.path(), Side::Client).await;
    not_found(&page, "GetVersion:v", "VersionNotFound").await;

    let version = AddProjectFromVersion {
        instance_id: "mine".into(),
        version_id: "v".into(),
        reason: DownloadReason::Standalone,
        dependent_on_version_id: None,
    };
    assert_eq!(failed(client.call(version).await), "VersionNotFound");
}

#[tokio::test]
async fn a_project_with_no_version_for_the_instance_has_no_compatible_one() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, page) = modrinth_host(dir.path(), Side::Client).await;
    // The only version is for Forge and an older game, and `mine` runs Fabric on 1.21.1.
    let version = json!({
        "id": "v", "project_id": "p", "author_id": "a", "name": "Old",
        "version_number": "1.0.0", "version_type": "release", "status": "listed",
        "featured": false, "date_published": "2020-01-01T00:00:00Z", "downloads": 0,
        "loaders": ["forge"], "game_versions": ["1.12.2"], "dependencies": [], "files": [],
    });
    page.make("modrinth")
        .set(
            "GetProjectVersions:p",
            json!({"_tag": "Success", "value": [version]}),
            None,
        )
        .await
        .unwrap();

    let install = InstallProjectWithDependencies {
        instance_id: "mine".into(),
        project_id: "p".into(),
        version_id: None,
        content_type: ContentType::Mod,
        selected: None,
    };
    let error = failure(client.call(install).await);
    assert_eq!(error["_tag"], "NoCompatibleVersion");
    assert_eq!(error["projectId"], "p");
}

#[tokio::test]
async fn an_install_that_fails_after_it_is_planned_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, page) = modrinth_host(dir.path(), Side::Client).await;
    // It fits `mine`, but has no file to download.
    let version = json!({
        "id": "v", "project_id": "p", "author_id": "a", "name": "Empty",
        "version_number": "1.0.0", "version_type": "release", "status": "listed",
        "featured": false, "date_published": "2026-01-01T00:00:00Z", "downloads": 0,
        "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [], "files": [],
    });
    for (key, value) in [
        ("GetProjectVersions:p", json!([version])),
        ("GetVersion:v", version.clone()),
    ] {
        page.make("modrinth")
            .set(key, json!({"_tag": "Success", "value": value}), None)
            .await
            .unwrap();
    }

    let install = InstallProjectWithDependencies {
        instance_id: "mine".into(),
        project_id: "p".into(),
        version_id: None,
        content_type: ContentType::Mod,
        selected: None,
    };
    let error = client.call(install).await.unwrap_err();
    assert!(format!("{error:?}").contains("no files"), "{error:?}");
}

#[tokio::test]
async fn a_linked_modpack_modrinth_no_longer_has_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client, page) = modrinth_host(dir.path(), Side::Client).await;
    let link = EditInstance {
        link: Some(InstanceLink::ModrinthModpack {
            project_id: "p".into(),
            version_id: "v".into(),
        }),
        ..Default::default()
    };
    engine.instances.edit("mine", link).await.unwrap();
    not_found(&page, "GetProject:p", "ProjectNotFound").await;
    not_found(&page, "GetVersion:v", "VersionNotFound").await;

    let modpack = GetLinkedModpack {
        instance_id: "mine".into(),
    };
    assert_eq!(failed(client.call(modpack).await), "ProjectNotFound");
}

#[tokio::test]
async fn only_a_server_has_sides_and_repairs_its_pack() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;

    let refused = |error: serde_json::Value, operation: &str| {
        assert_eq!(error["_tag"], "NotForThisKind");
        assert_eq!(error["operation"], operation);
        assert_eq!(error["kind"]["_tag"], "Client");
    };
    refused(failure(client.call(side("mods/a.jar")).await), "SetSide");
    let unlocked = SetSidesUnlocked {
        instance_id: "mine".into(),
        project_path: "mods/a.jar".into(),
        unlocked: true,
    };
    refused(failure(client.call(unlocked).await), "SetSidesUnlocked");
    let repair = RepairContent {
        instance_id: "mine".into(),
    };
    refused(failure(client.call(repair).await), "RepairContent");
}

#[tokio::test]
async fn an_addon_of_a_server_is_named_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client, _) = modrinth_host(dir.path(), Side::Server).await;

    assert_eq!(failed(client.call(side("../a.jar")).await), "InvalidPath");
    assert_eq!(failed(client.call(side("notes.txt")).await), "NotAnAddon");
    let error = failure(client.call(side("mods/none.jar")).await);
    assert_eq!(error["_tag"], "ContentNotFound");
    assert_eq!(error["path"], "mods/none.jar");
    let repair = || RepairContent {
        instance_id: "mine".into(),
    };
    // Left from a pack it had before.
    let packs = engine.directories.config_dir.join("packs");
    std::fs::create_dir_all(&packs).unwrap();
    std::fs::write(packs.join("mine.mrpack"), "").unwrap();
    assert_eq!(failed(client.call(repair()).await), "FollowsNoPack");
    let share_without_pack = ::instances::EditInstance {
        link: Some(::instances::InstanceLink::SharedInstance {
            modpack_project_id: None,
            modpack_version_id: None,
        }),
        ..Default::default()
    };
    engine
        .instances
        .apply_edit("mine", share_without_pack)
        .await
        .unwrap();
    assert_eq!(failed(client.call(repair()).await), "FollowsNoPack");
}

#[tokio::test]
async fn the_calls_that_only_read_answer() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;

    let projects = client
        .call(ListInstanceProjects {
            instance_id: "mine".into(),
        })
        .await
        .unwrap();
    assert!(projects.is_empty());
}

fn row<'a>(rows: &'a [ContentRow], path: &str) -> Option<&'a ContentRow> {
    rows.iter().find(|row| row.path == path)
}

#[tokio::test]
async fn the_content_list_follows_each_change() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;
    let mods = mine(dir.path()).join("mods");
    std::fs::write(mods.join("a.jar"), b"not a jar").unwrap();
    let sync = || SyncContentFiles {
        instance_id: "mine".into(),
    };
    client.call(sync()).await.unwrap();

    let mut rows = client.stream(watch("mine"));
    let first = list_until(&mut rows, |rows| !rows.is_empty()).await;
    assert!(row(&first, "mods/a.jar").unwrap().enabled);

    client.call(toggle("mods/a.jar")).await.unwrap();
    list_until(&mut rows, |rows| {
        row(rows, "mods/a.jar").is_some_and(|row| !row.enabled)
    })
    .await;

    std::fs::write(mods.join("b.jar"), b"another").unwrap();
    client.call(sync()).await.unwrap();
    list_until(&mut rows, |rows| row(rows, "mods/b.jar").is_some()).await;

    client.call(remove("mods/a.jar")).await.unwrap();
    let last =
        list_until(&mut rows, |rows| row(rows, "mods/a.jar").is_none()).await;
    let paths: Vec<_> = last.iter().map(|row| row.path.as_str()).collect();
    assert_eq!(paths, ["mods/b.jar"]);
}

#[tokio::test]
async fn a_servers_data_pack_is_switched_off_and_on_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Server).await;
    let packs = mine(dir.path()).join("world/datapacks");
    std::fs::create_dir_all(&packs).unwrap();
    std::fs::write(packs.join("a.zip"), b"not a pack").unwrap();
    client
        .call(SyncContentFiles {
            instance_id: "mine".into(),
        })
        .await
        .unwrap();
    let on_disk =
        || ["a.zip", "a.zip.disabled"].map(|name| packs.join(name).exists());

    let path = "world/datapacks/a.zip";
    client.call(toggle(path)).await.unwrap();
    assert_eq!(on_disk(), [false, true]);
    client.call(toggle(path)).await.unwrap();
    assert_eq!(on_disk(), [true, false]);
    client.call(remove(path)).await.unwrap();
    assert_eq!(on_disk(), [false, false]);
}

/// Modrinth has a file with this content, and nothing else.
fn published(modrinth: &FakeModrinth, content: &str) {
    let version = json!({
        "id": "v", "project_id": "p", "author_id": "a", "name": "Public",
        "version_number": "1.0.0", "version_type": "release", "status": "listed",
        "featured": false, "date_published": "2026-01-01T00:00:00Z", "downloads": 0,
        "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [],
        "files": [{
            "url": "https://cdn.modrinth.com/data/p/versions/v/public.jar",
            "filename": "public.jar", "primary": true, "size": content.len(),
            "hashes": {"sha1": "0".repeat(40), "sha512": sha512(content)},
        }],
    });
    modrinth.answer(
        "/v2/version_files",
        200,
        json!({ sha512(content): version }),
    );
}

/// Modrinth knows `jar` as a version of Sodium.
fn sodium(modrinth: &FakeModrinth, jar: &[u8]) -> serde_json::Value {
    use sha1::Digest;

    let version = json!({
        "id": "v", "project_id": "p", "author_id": "a", "name": "Sodium 1",
        "version_number": "1.0.0", "version_type": "release", "status": "listed",
        "featured": false, "date_published": "2026-01-01T00:00:00Z", "downloads": 0,
        "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [],
        "files": [],
    });
    modrinth.answer(
        "/v2/version_files",
        200,
        json!({ hex::encode(sha1::Sha1::digest(jar)): version }),
    );
    version
}

/// Sodium, as Modrinth has it.
fn project() -> serde_json::Value {
    json!({
        "id": "p", "slug": "sodium", "project_type": "mod", "team": "t",
        "title": "Sodium", "description": "", "body": "Long page",
        "icon_url": "https://cdn.modrinth.com/data/p/icon.webp",
        "status": "approved", "client_side": "required", "server_side": "unsupported",
        "categories": [], "additional_categories": [], "loaders": [],
        "game_versions": [], "versions": ["v"], "downloads": 0, "followers": 0,
        "license": { "id": "MIT", "name": "MIT" }, "gallery": [],
        "published": "2026-01-01T00:00:00Z", "updated": "2026-01-01T00:00:00Z",
    })
}

fn sha512(content: &str) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha512::digest(content))
}

async fn stored<const N: usize>(
    engine: &Engine,
    contents: [&str; N],
) -> [bool; N] {
    let mut stored = [false; N];
    for (stored, content) in stored.iter_mut().zip(contents) {
        let found = engine.content_store.lookup(&sha512(content)).await;
        *stored = found.unwrap().is_some();
    }
    stored
}

#[tokio::test]
async fn clean_up_keeps_the_last_copy_of_a_mod_modrinth_does_not_have() {
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    modrinth.answer("/v2/version_files", 500, "{}");
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let engine = super::engine_with_mine(config, Side::Client).await;
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    let mods = mine(dir.path()).join("mods");
    std::fs::create_dir_all(&mods).unwrap();
    for name in ["private", "public", "used"] {
        std::fs::write(mods.join(name).with_extension("jar"), name).unwrap();
    }
    let sync = SyncContentFiles {
        instance_id: "mine".into(),
    };
    client.call(sync).await.unwrap();
    // The store has a file from the first change to it on.
    for path in ["mods/used.jar", "mods/used.jar"] {
        client.call(toggle(path)).await.unwrap();
    }
    for path in ["mods/private.jar", "mods/public.jar"] {
        client.call(remove(path)).await.unwrap();
    }
    let unused = async || {
        let usage = client.call(GetStoreUsage {}).await.unwrap();
        usage.unused_cache_bytes
    };
    let all = ["private", "public", "used"];

    assert_eq!(unused().await, 0);
    client.call(CleanStore {}).await.unwrap();
    assert_eq!(
        stored(&engine, all).await,
        [true; 3],
        "Modrinth could not be asked"
    );

    published(&modrinth, "public");
    assert_eq!(unused().await, 6);
    assert_eq!(client.call(CleanStore {}).await.unwrap().0, 6);
    assert_eq!(stored(&engine, all).await, [true, false, true]);

    published(&modrinth, "used");
    client.call(CleanStore {}).await.unwrap();
    assert_eq!(stored(&engine, all).await, [true, false, true]);
}

#[tokio::test]
async fn retained_files_stay_until_they_are_released() {
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    published(&modrinth, "pushed");
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let engine = Engine::new(config).await.unwrap();
    let store = &engine.content_store;
    let pushed = store.store_bytes("pushed").await.unwrap().sha512;
    store.retain("share_history", "1", &[pushed]).await.unwrap();

    engine.storage.cleanup(true).await.unwrap();
    assert_eq!(stored(&engine, ["pushed"]).await, [true]);
    store.release("share_history", "1").await.unwrap();
    engine.storage.cleanup(true).await.unwrap();
    assert_eq!(stored(&engine, ["pushed"]).await, [false]);
}

#[tokio::test]
async fn the_files_of_a_store_from_before_the_library_are_kept() {
    let dir = tempfile::tempdir().unwrap();
    for content in ["private", "public"] {
        let sha512 = sha512(content);
        let object = dir
            .path()
            .join("store/content/objects")
            .join(&sha512[..2])
            .join(&sha512);
        std::fs::create_dir_all(object.parent().unwrap()).unwrap();
        std::fs::write(&object, content).unwrap();
        let mut permissions = std::fs::metadata(&object).unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&object, permissions).unwrap();
    }
    let modrinth = FakeModrinth::default();
    published(&modrinth, "public");
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let engine = Engine::new(config).await.unwrap();
    assert_eq!(stored(&engine, ["private", "public"]).await, [true, true]);

    engine.storage.cleanup(true).await.unwrap();
    assert_eq!(stored(&engine, ["private", "public"]).await, [true, false]);
    let kept = engine.content_store.lookup(&sha512("private")).await;
    let kept = kept.unwrap().unwrap();
    assert_eq!(std::fs::read(kept.path()).unwrap(), b"private");
}

#[tokio::test]
async fn refresh_lists_new_files_and_the_updates_it_finds() {
    use sha1::Digest;

    let dir = tempfile::tempdir().unwrap();
    let jar = b"version 1";
    let hash = hex::encode(sha1::Sha1::digest(jar));
    let newer = json!({
        "id": "v2", "project_id": "p", "author_id": "a", "name": "Newer",
        "version_number": "2.0.0", "version_type": "release", "status": "listed",
        "featured": false, "date_published": "2026-01-01T00:00:00Z", "downloads": 0,
        "loaders": ["fabric"], "game_versions": ["1.21.1"], "dependencies": [],
        "files": [{
            "url": "https://cdn.modrinth.com/data/p/versions/v2/a.jar",
            "filename": "a.jar", "primary": true, "size": 9,
            "hashes": {"sha1": "0".repeat(40)},
        }],
    });
    let mut installed = newer.clone();
    installed["id"] = "v1".into();
    let modrinth = FakeModrinth::default();
    modrinth.answer(
        "/v2/version_files",
        200,
        json!({ hash.clone(): installed }),
    );
    modrinth.answer(
        "/v2/version_files/update_many",
        200,
        json!({ hash.clone(): [newer] }),
    );
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let mods = mine(dir.path()).join("mods");
    std::fs::create_dir_all(&mods).unwrap();
    std::fs::write(mods.join("a.jar"), jar).unwrap();
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    client
        .call(SyncContentFiles {
            instance_id: "mine".into(),
        })
        .await
        .unwrap();

    let mut rows = client.stream(watch("mine"));
    let first = list_until(&mut rows, |rows| !rows.is_empty()).await;
    assert_eq!(row(&first, "mods/a.jar").unwrap().update_version_id, None);

    std::fs::write(mods.join("copied.jar"), b"by hand").unwrap();
    client
        .call(RefreshContentUpdates {
            instance_id: "mine".into(),
        })
        .await
        .unwrap();
    list_until(&mut rows, |rows| {
        row(rows, "mods/a.jar")
            .is_some_and(|row| row.update_version_id.as_deref() == Some("v2"))
            && row(rows, "mods/copied.jar").is_some()
    })
    .await;
}

/// An engine whose instance `mine` has `sodium.jar`, which `modrinth` knows.
async fn with_sodium(
    dir: &std::path::Path,
    modrinth: &FakeModrinth,
) -> Arc<Engine> {
    let jar = b"sodium";
    sodium(modrinth, jar);
    let mut config = config(dir.to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let mods = mine(dir).join("mods");
    std::fs::create_dir_all(&mods).unwrap();
    std::fs::write(mods.join("sodium.jar"), jar).unwrap();
    // Nobody watches an instance that did not come from the engine's own calls.
    engine
        .content_files
        .sync_content_files("mine")
        .await
        .unwrap();
    engine
}

/// Whether `sodium.jar` is on Modrinth as far as the list knows, with or without its name.
fn sodium_is_known(rows: &[ContentRow]) -> bool {
    row(rows, "mods/sodium.jar").is_some_and(|row| row.saved.is_some())
}

fn sodium_has_its_name(rows: &[ContentRow]) -> bool {
    row(rows, "mods/sodium.jar")
        .and_then(|row| row.saved.as_ref()?.project.as_ref())
        .is_some_and(|project| project.title == "Sodium")
}

#[tokio::test]
async fn new_names_of_installed_content_reach_the_open_list() {
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    modrinth.answer("/v2/projects", 200, json!([project()]));
    let held = modrinth.hold("/v2/projects");
    let engine = with_sodium(dir.path(), &modrinth).await;
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    let mut rows = client.stream(watch("mine"));
    let first = list_until(&mut rows, sodium_is_known).await;
    assert!(!sodium_has_its_name(&first));

    held.close();
    list_until(&mut rows, sodium_has_its_name).await;
}

#[tokio::test]
async fn names_reach_the_open_list_once_modrinth_answers_again() {
    let dir = tempfile::tempdir().unwrap();
    let modrinth = FakeModrinth::default();
    modrinth.answer("/v2/projects", 400, "{}");
    let engine = with_sodium(dir.path(), &modrinth).await;
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    let mut rows = client.stream(watch("mine"));
    list_until(&mut rows, sodium_is_known).await;

    modrinth.answer("/v2/projects", 200, json!([project()]));
    // The first request can still be failing, and only then starts the minute until the next. In
    // steps, as what waits for the database right now gives up after 30 seconds.
    for _ in 0..60 {
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(20)).await;
        tokio::time::resume();
        let soon = Duration::from_secs(1);
        while let Ok(list) = tokio::time::timeout(soon, rows.next()).await {
            if sodium_has_its_name(&list.expect("the list ended").unwrap()) {
                return;
            }
        }
    }
    panic!("the list never got the name");
}

#[tokio::test]
async fn installed_content_and_its_modpack_keep_their_names_offline() {
    let dir = tempfile::tempdir().unwrap();
    let jar = b"sodium";
    let owner = json!({
        "team_id": "t", "role": "Owner", "accepted": true, "ordering": 0,
        "user": {
            "id": "u", "username": "jelly", "avatar_url": null, "bio": null,
            "created": "2026-01-01T00:00:00Z", "role": "developer",
        },
    });
    let modrinth = FakeModrinth::default();
    let version = sodium(&modrinth, jar);
    modrinth.answer("/v2/projects", 200, json!([project()]));
    modrinth.answer("/v2/versions", 200, json!([version]));
    modrinth.answer("/v2/teams", 200, json!([[owner]]));
    let mut config = config(dir.path().to_path_buf()).await;
    config.modrinth_api = Some(modrinth.serve().await);
    let page = config.persistence.clone();
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    let mods = mine(dir.path()).join("mods");
    std::fs::create_dir_all(&mods).unwrap();
    std::fs::write(mods.join("sodium.jar"), jar).unwrap();
    engine
        .modrinth_content
        .list_content("mine", None, Freshness::Any)
        .await
        .unwrap();

    // As after a restart, with no internet.
    page.make("modrinth").clear().await.unwrap();
    for path in ["/v2/projects", "/v2/versions", "/v3/versions", "/v2/teams"] {
        modrinth.answer(path, 400, "{}");
    }
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    let mut rows = client.stream(watch("mine"));
    let rows = list_until(&mut rows, |rows| !rows.is_empty()).await;
    let names = row(&rows, "mods/sodium.jar")
        .unwrap()
        .saved
        .clone()
        .unwrap();
    let project = names.project.unwrap();
    assert_eq!(project.title, "Sodium");
    assert_eq!(
        project.icon_url.as_deref(),
        Some("https://cdn.modrinth.com/data/p/icon.webp")
    );
    assert_eq!(names.version.unwrap().version_number, "1.0.0");
    // From the project, since Modrinth gives none for this version.
    assert_eq!(names.environment, Some(Environment::ClientOnly));
    assert_eq!(names.owner.unwrap().name, "jelly");
    // Pack syncing compares these.
    let versions = engine.modrinth_content.installed_versions(&["v"]).await;
    assert_eq!(versions.unwrap()[0].game_versions, ["1.21.1"]);

    let link = EditInstance {
        link: Some(InstanceLink::ModrinthModpack {
            project_id: "p".into(),
            version_id: "v".into(),
        }),
        ..Default::default()
    };
    engine.instances.edit("mine", link).await.unwrap();
    let modpack = client
        .call(GetLinkedModpack {
            instance_id: "mine".into(),
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(modpack.project.title, "Sodium");
    assert_eq!(modpack.owner.unwrap().name, "jelly");
}

#[tokio::test]
async fn deleting_the_instance_ends_its_content_list() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Client).await;
    let mut changes = client.stream(watch("mine"));
    assert!(matches!(changes.next().await, Some(Ok(_))));
    let mut groups = client.stream(watch_groups("mine"));
    assert!(matches!(groups.next().await, Some(Ok(_))));

    client
        .call(RemoveInstance { id: "mine".into() })
        .await
        .unwrap();
    let ended = loop {
        match changes.next().await.unwrap() {
            Ok(_) => continue,
            ended => break ended,
        }
    };
    assert_eq!(failed(ended), "InstanceNotFound");
    assert!(changes.next().await.is_none());
    assert_eq!(failed(groups.next().await.unwrap()), "InstanceNotFound");
}

fn watch_groups(instance_id: &str) -> WatchContentGroups {
    WatchContentGroups {
        instance_id: instance_id.into(),
    }
}

fn group(name: &str, items: &[&str]) -> CreateContentGroup {
    CreateContentGroup {
        instance_id: "mine".into(),
        project_type: ProjectType::Mod,
        name: name.into(),
        item_keys: items.iter().map(|&item| item.into()).collect(),
    }
}

fn order(ids: &[&str]) -> OrderContentGroups {
    OrderContentGroups {
        instance_id: "mine".into(),
        project_type: ProjectType::Mod,
        group_ids: ids.iter().map(|&id| id.into()).collect(),
    }
}

fn move_to(id: Option<&str>, items: &[&str]) -> SetContentGroup {
    SetContentGroup {
        instance_id: "mine".into(),
        project_type: ProjectType::Mod,
        item_keys: items.iter().map(|&item| item.into()).collect(),
        group_id: id.map(Into::into),
    }
}

/// The groups the watch sends next, as `name: items`.
async fn next_groups(
    groups: &mut (
             impl futures::Stream<Item = Result<Vec<ContentGroup>, impl Debug>>
             + Unpin
         ),
) -> Vec<String> {
    let groups = groups.next().await.unwrap().unwrap();
    groups
        .iter()
        .map(|group| format!("{}: {}", group.name, group.item_keys.join(" ")))
        .collect()
}

#[tokio::test]
async fn the_content_groups_follow_each_change() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client, _) = modrinth_host(dir.path(), Side::Server).await;
    let mut groups = client.stream(watch_groups("mine"));
    assert!(next_groups(&mut groups).await.is_empty());

    let items = ["project:a", "file:b.jar", "project:a"];
    let speed = client.call(group("  Speed ", &items)).await.unwrap();
    assert_eq!(speed.item_keys, ["project:a", "file:b.jar"]);
    assert_eq!(
        next_groups(&mut groups).await,
        ["Speed: file:b.jar project:a"]
    );

    // A new group goes first and takes its items from the group they were in.
    let maps = client.call(group("Maps", &["project:a"])).await.unwrap();
    assert_eq!(
        next_groups(&mut groups).await,
        ["Maps: project:a", "Speed: file:b.jar"]
    );

    client.call(order(&[&speed.id, &maps.id])).await.unwrap();
    assert_eq!(
        next_groups(&mut groups).await,
        ["Speed: file:b.jar", "Maps: project:a"]
    );

    let both = ["project:a", "file:b.jar"];
    client.call(move_to(Some(&maps.id), &both)).await.unwrap();
    assert_eq!(
        next_groups(&mut groups).await,
        ["Speed: ", "Maps: file:b.jar project:a"]
    );
    client.call(move_to(None, &["project:a"])).await.unwrap();
    assert_eq!(
        next_groups(&mut groups).await,
        ["Speed: ", "Maps: file:b.jar"]
    );

    let rename = RenameContentGroup {
        instance_id: "mine".into(),
        group_id: speed.id,
        name: "Performance".into(),
    };
    client.call(rename).await.unwrap();
    assert_eq!(
        next_groups(&mut groups).await,
        ["Performance: ", "Maps: file:b.jar"]
    );
    let delete = DeleteContentGroup {
        instance_id: "mine".into(),
        group_id: maps.id,
    };
    client.call(delete).await.unwrap();
    assert_eq!(next_groups(&mut groups).await, ["Performance: "]);
}

#[tokio::test]
async fn a_content_group_call_that_makes_no_sense_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client, _) = modrinth_host(dir.path(), Side::Client).await;
    add_instance(&engine, "other", "other").await;
    let mine = client.call(group("Mine", &["project:a"])).await.unwrap();
    let theirs = CreateContentGroup {
        instance_id: "other".into(),
        ..group("Theirs", &["project:a"])
    };
    let theirs = client.call(theirs).await.unwrap().id;
    let shaders = CreateContentGroup {
        project_type: ProjectType::Shaderpack,
        ..group("Shaders", &[])
    };
    let shaders = client.call(shaders).await.unwrap().id;
    let rename = |id: &str, name: &str| {
        client.call(RenameContentGroup {
            instance_id: "mine".into(),
            group_id: id.into(),
            name: name.into(),
        })
    };

    let gone = "This group no longer exists";
    let refused = |error: serde_json::Value, reason: &str| {
        assert_eq!(error["_tag"], "ContentGroupRefused");
        assert_eq!(error["reason"], reason);
    };
    refused(failure(rename(&theirs, "Taken").await), gone);
    let delete = DeleteContentGroup {
        instance_id: "mine".into(),
        group_id: theirs.clone(),
    };
    refused(failure(client.call(delete).await), gone);
    for id in [&theirs, &shaders] {
        let moved = client.call(move_to(Some(id), &["project:a"])).await;
        refused(failure(moved), gone);
    }

    let each_once = "Content group order must list every group exactly once";
    let (own, other) = (mine.id.as_str(), theirs.as_str());
    for ids in [&[][..], &[own, own], &[own, other]] {
        refused(failure(client.call(order(ids)).await), each_once);
    }

    let empty = "Group name cannot be empty";
    refused(failure(client.call(group("  ", &[])).await), empty);
    refused(failure(rename(&mine.id, "").await), empty);
    refused(
        failure(client.call(group(&"é".repeat(257), &[])).await),
        "Group name cannot exceed 256 characters",
    );
    for key in ["", &"a".repeat(1025)] {
        refused(
            failure(client.call(group("Bad", &[key])).await),
            "Content group item key is invalid",
        );
    }

    let mut groups = client.stream(watch_groups("mine"));
    assert_eq!(
        next_groups(&mut groups).await,
        ["Mine: project:a", "Shaders: "]
    );
    let mut groups = client.stream(watch_groups("other"));
    assert_eq!(next_groups(&mut groups).await, ["Theirs: project:a"]);
}
