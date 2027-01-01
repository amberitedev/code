//! Instances, the store, uploads and the icon each fail with their own errors.

use std::sync::Arc;

use futures::StreamExt;
use rsfx::schema::Uint8Array;
use shared::Side;

use super::super::engine_rpcs::{
    AddInstanceUploadChunk, CancelInstanceUpload, CleanStore, EditInstance,
    FinalizeInstanceUpload, GetInstance, GetInstanceIcon, GetInstanceUpload,
    GetInstances, GetRecommendedJavaVersion, GetStoreUsage, OpenInstanceUpload,
    RemoveInstance, RemoveInstanceIcon, SetEditedInstanceIcon, SetInstanceIcon,
    SetStoreCacheLimit, StopInstance, WatchInstances,
};
use super::{Ended, client, failed, host, mine, serve};
use crate::state::tests::{engine, link_dir};

rsfx::import!({ IconConfig, InstanceUpdate, UploadScope } from "@amberite/contracts/engine");

fn update_link(server_id: &str) -> InstanceUpdate {
    serde_json::from_value(serde_json::json!({
        "link": {
            "_tag": "ModrinthHosting",
            "serverId": server_id,
            "instanceIds": [],
            "activeInstanceId": null,
        }
    }))
    .unwrap()
}

#[tokio::test]
async fn an_instance_call_fails_as_access_decides() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let id = || "theirs".to_owned();
    let image = || Uint8Array(b"x".to_vec());
    assert_eq!(
        failed(client.call(GetInstance { id: id() }).await),
        "Forbidden"
    );
    assert_eq!(
        failed(client.call(RemoveInstance { id: id() }).await),
        "Forbidden"
    );
    assert_eq!(
        failed(
            client
                .call(StopInstance {
                    id: id(),
                    force: true
                })
                .await
        ),
        "Forbidden"
    );
    assert_eq!(
        failed(client.call(GetRecommendedJavaVersion { id: id() }).await),
        "Forbidden"
    );
    let edit = EditInstance {
        id: id(),
        update: update_link("a"),
    };
    assert_eq!(failed(client.call(edit).await), "Forbidden");
    let upload = OpenInstanceUpload {
        instance_id: id(),
        scope: UploadScope::Files,
    };
    assert_eq!(failed(client.call(upload).await), "Forbidden");
    let icon = SetInstanceIcon {
        instance_id: id(),
        image: image(),
    };
    assert_eq!(failed(client.call(icon).await), "Forbidden");

    // Nothing but the host's own caller reaches the engine's settings.
    assert_eq!(failed(client.call(GetStoreUsage).await), "Forbidden");
    assert_eq!(failed(client.call(CleanStore).await), "Forbidden");
    let limit = SetStoreCacheLimit { bytes: 0 };
    assert_eq!(failed(client.call(limit).await), "Forbidden");
}

#[tokio::test]
async fn an_instance_that_is_not_there_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let id = || "ghost".to_owned();
    assert_eq!(
        failed(client.call(GetInstance { id: id() }).await),
        "InstanceNotFound"
    );
    let get_icon = GetInstanceIcon { instance_id: id() };
    assert_eq!(failed(client.call(get_icon).await), "InstanceNotFound");
    let remove = RemoveInstanceIcon { instance_id: id() };
    assert_eq!(failed(client.call(remove).await), "InstanceNotFound");
}

#[tokio::test]
async fn a_session_that_ended_fails_every_area() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    let ended = serve(engine, Arc::new(Ended));
    let mut instances = ended.stream(WatchInstances);
    assert_eq!(failed(instances.next().await.unwrap()), "SessionEnded");
    let many = GetInstances { ids: vec![] };
    assert_eq!(failed(ended.call(many).await), "SessionEnded");
    assert_eq!(failed(ended.call(CleanStore).await), "SessionEnded");
    let upload = CancelInstanceUpload {
        instance_id: "mine".into(),
        upload_id: "a".into(),
    };
    assert_eq!(failed(ended.call(upload).await), "SessionEnded");
}

#[tokio::test]
async fn an_edit_with_an_id_that_is_not_one_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let edit = EditInstance {
        id: "mine".into(),
        update: update_link("not an id"),
    };
    assert_eq!(failed(client.call(edit).await), "InvalidId");
}

#[tokio::test]
async fn an_instance_without_an_icon_has_none_to_read_or_remove() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let get = GetInstanceIcon {
        instance_id: "mine".into(),
    };
    assert_eq!(failed(client.call(get).await), "NoIcon");
    let remove = RemoveInstanceIcon {
        instance_id: "mine".into(),
    };
    assert_eq!(failed(client.call(remove).await), "NoIcon");
}

#[tokio::test]
async fn an_image_that_is_not_one_is_no_icon() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let set = SetInstanceIcon {
        instance_id: "mine".into(),
        image: Uint8Array(b"not an image".to_vec()),
    };
    assert_eq!(failed(client.call(set).await), "InvalidIcon");
    let config: IconConfig = serde_json::from_value(serde_json::json!({
        "background": { "type": "color", "value": "#000000" },
        "symbol": "star",
    }))
    .unwrap();
    let edited = SetEditedInstanceIcon {
        instance_id: "mine".into(),
        config,
        image: Uint8Array(b"not an image".to_vec()),
    };
    assert_eq!(failed(client.call(edited).await), "InvalidIcon");
}

fn open(scope: UploadScope) -> OpenInstanceUpload {
    OpenInstanceUpload {
        instance_id: "mine".into(),
        scope,
    }
}

fn chunk(upload_id: &str, path: &str, offset: u64) -> AddInstanceUploadChunk {
    AddInstanceUploadChunk {
        instance_id: "mine".into(),
        upload_id: upload_id.into(),
        path: path.into(),
        offset,
        bytes: Uint8Array(b"hi".to_vec()),
    }
}

fn finalize(upload_id: &str) -> FinalizeInstanceUpload {
    FinalizeInstanceUpload {
        instance_id: "mine".into(),
        upload_id: upload_id.into(),
    }
}

#[tokio::test]
async fn an_upload_that_is_gone_or_over_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    assert_eq!(
        failed(client.call(chunk("nope", "a.txt", 0)).await),
        "UploadNotFound"
    );
    let upload = client.call(open(UploadScope::Files)).await.unwrap();
    let id = upload.upload_id;
    client.call(chunk(&id, "a.txt", 0)).await.unwrap();
    assert_eq!(
        failed(client.call(chunk(&id, "a.txt", 100)).await),
        "WrongOffset"
    );
    client
        .call(CancelInstanceUpload {
            instance_id: "mine".into(),
            upload_id: id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(failed(client.call(finalize(&id)).await), "UploadOver");
}

#[tokio::test]
async fn a_file_that_cannot_go_where_it_says_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let id = client
        .call(open(UploadScope::Files))
        .await
        .unwrap()
        .upload_id;
    assert_eq!(
        failed(client.call(chunk(&id, "../up.txt", 0)).await),
        "InvalidPath"
    );

    client.call(chunk(&id, "mods/a.jar", 0)).await.unwrap();
    assert_eq!(failed(client.call(finalize(&id)).await), "ManagedByContent");

    let id = client
        .call(open(UploadScope::Files))
        .await
        .unwrap()
        .upload_id;
    let outside = dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let folder = mine(dir.path());
    std::fs::create_dir_all(&folder).unwrap();
    link_dir(&outside, &folder.join("linked"));
    client.call(chunk(&id, "linked/a.txt", 0)).await.unwrap();
    assert_eq!(failed(client.call(finalize(&id)).await), "LinkRefused");
}

#[tokio::test]
async fn an_upload_never_replaces_a_servers_own_file() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Server).await;
    let folder = mine(dir.path());
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("server.properties"), b"a=b").unwrap();
    let id = client
        .call(open(UploadScope::Files))
        .await
        .unwrap()
        .upload_id;
    client
        .call(chunk(&id, "server.properties", 0))
        .await
        .unwrap();
    assert_eq!(failed(client.call(finalize(&id)).await), "ServerOwnedFile");
}

#[tokio::test]
async fn content_that_is_not_content_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let id = client
        .call(open(UploadScope::Content))
        .await
        .unwrap()
        .upload_id;
    client.call(chunk(&id, "notes.txt", 0)).await.unwrap();
    assert_eq!(
        failed(client.call(finalize(&id)).await),
        "UnreadableContent"
    );
}

#[tokio::test]
async fn an_upload_for_an_instance_that_is_not_there_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), Side::Client).await;
    let open = OpenInstanceUpload {
        instance_id: "ghost".into(),
        scope: UploadScope::Files,
    };
    assert_eq!(failed(client.call(open).await), "InstanceNotFound");
    let get = GetInstanceUpload {
        instance_id: "ghost".into(),
        scope: UploadScope::Files,
    };
    assert_eq!(failed(client.call(get).await), "InstanceNotFound");
}
