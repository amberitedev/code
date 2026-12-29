//! How the backend's errors reach callers: a revoked member is not a new share, and deleting a
//! share that is already gone succeeds. A Core's key calls its own RPCs. Each test serves the
//! RPCs it calls from a local fake backend.
use std::{path::Path, sync::Arc};

use crate::backend::fake::FakeBackend;
use crate::backend::{Backend, BackendCallError};
use crate::push::{
    self, KeptConfigs, LocateConfig, OnCreating, PushError, PushFile, Target,
};
use crate::rules::ShareScope;
use crate::shares::{Caller, ShareBackend, Unavailable, delete_share};
use crate::versions::{SharedVersion, loader};
use futures::FutureExt;
use rsfx::import;
use rsfx::rpc::{RpcServer, rpc_group};
use serde_json::json;
use sharing_storage::client::StoreClient;

import!({
    BackendError, BackendRpcs, Conflict, ConflictReason, CoreRemoved, ExternalFile, Forbidden, ForbiddenReason,
    InstanceVersion, NoStorage, NotFound, NotFoundResource, NotMember, VersionContent,
    VersionManifest, VersionPreview
} from "@amberite/contracts/backend");

use backend_rpcs::*;

rpc_group!(struct AccountPush { GetShare, CreateVersion });
rpc_group!(struct CorePush { GetLatestShareVersion, CreateServerShareVersion });
rpc_group!(struct Users { GetUsers });
rpc_group!(struct AccountShares { DeleteSharedInstance });
rpc_group!(struct CoreShares { DeleteServerShare });

/// The share calls of `caller`, against a backend serving them from `fake`.
async fn serve(caller: Caller, fake: &FakeBackend) -> ShareBackend {
    let server = match caller {
        Caller::Account => fake
            .server::<AccountPush>()
            .handle(fake.handler::<GetShare>())
            .handle(fake.handler::<CreateVersion>())
            .build(),
        Caller::Core => fake
            .server::<CorePush>()
            .handle(fake.handler::<GetLatestShareVersion>())
            .handle(fake.handler::<CreateServerShareVersion>())
            .build(),
    };
    share_backend(caller, fake, server.unwrap()).await
}

async fn share_backend(
    caller: Caller,
    fake: &FakeBackend,
    server: RpcServer,
) -> ShareBackend {
    let url = fake.serve(server).await;
    ShareBackend {
        backend: Backend::new(&url, Some("token"), "test").unwrap(),
        caller,
    }
}

async fn push_against(
    caller: Caller,
    fake: &FakeBackend,
    files: Vec<PushFile>,
) -> Result<i32, PushError> {
    push_to(&serve(caller, fake).await, None, files).await
}

async fn push_to(
    backend: &ShareBackend,
    latest: Option<&SharedVersion>,
    files: Vec<PushFile>,
) -> Result<i32, PushError> {
    let scratch = tempfile::tempdir().unwrap();
    let on_creating: &OnCreating = &|_| Box::pin(async {});
    push_in(scratch.path(), backend, latest, files, on_creating).await
}

async fn push_in(
    scratch: &Path,
    backend: &ShareBackend,
    latest: Option<&SharedVersion>,
    files: Vec<PushFile>,
    on_creating: &OnCreating,
) -> Result<i32, PushError> {
    let locate: &LocateConfig = &|_| Box::pin(async { Ok(None) });
    let kept = KeptConfigs {
        scope: ShareScope::Server,
        removed: &[],
        locate,
    };
    let content = VersionContent {
        modrinth_ids: Vec::new(),
        modpack_id: None,
        removed_files: Vec::new(),
        game_version: "1.21.1".into(),
        loader: loader("fabric").unwrap(),
        loader_version: String::new(),
    };
    push::push(
        backend,
        &StoreClient::new("token"),
        Target {
            share_id: "share",
            name: "Friends",
            icon: None,
            latest,
            server_core: None,
        },
        &content,
        files,
        kept,
        scratch,
        on_creating,
        &mut |_| {},
    )
    .await
    .map(|pushed| pushed.version)
}

fn not_found() -> BackendError {
    BackendError::NotFound(NotFound {
        resource: NotFoundResource::Share,
        message: "x".into(),
    })
}

#[tokio::test]
async fn a_revoked_member_reads_no_share() {
    let not_member = BackendError::NotMember(NotMember {
        message: "x".into(),
    });
    let fake = FakeBackend::default();
    fake.fail::<GetShare>(not_member.clone())
        // A Core learns its owner lost access the same way, so it stops following the share.
        .fail::<GetLatestShareVersion>(not_member);
    for caller in [Caller::Account, Caller::Core] {
        let backend = serve(caller, &fake).await;
        let error = backend.read("share", None).await.unwrap_err();
        assert!(
            matches!(Unavailable::of(&error), Some(Unavailable::AccessRevoked)),
            "{error:?}"
        );
    }
}

/// `count` mods in `folder`, each with bytes of its own.
fn mods(folder: &Path, count: usize) -> Vec<PushFile> {
    (0..count)
        .map(|i| {
            let path = folder.join(format!("{i}.jar"));
            std::fs::write(&path, i.to_string()).unwrap();
            PushFile {
                file_name: format!("{i}.jar"),
                file_type: "mod".into(),
                path,
            }
        })
        .collect()
}

#[tokio::test]
async fn a_push_is_one_call_with_everything_beside_it() {
    let folder = tempfile::tempdir().unwrap();
    let created = json!({ "version": 1, "ready": true });
    for caller in [Caller::Account, Caller::Core] {
        let fake = FakeBackend::default();
        fake.succeed::<CreateVersion>(created.clone())
            .succeed::<CreateServerShareVersion>(created.clone());
        // Two files of the same bytes that are not secret are one object.
        let mut files = mods(folder.path(), 300);
        files.push(PushFile {
            file_name: "again.jar".into(),
            file_type: "mod".into(),
            path: files[0].path.clone(),
        });
        let version = push_against(caller, &fake, files).await.unwrap();
        assert_eq!(version, 1);

        let calls = fake.calls();
        let [call] = calls.as_slice() else {
            panic!("{:?}", fake.tags());
        };
        assert_eq!(call.authorization.as_deref(), Some("Bearer token"));
        assert_eq!(call.payload["base"], 0);
        let objects = call.payload["objects"].as_u64().unwrap() as usize;
        let preview = call.payload["preview"].as_u64().unwrap() as usize;
        let attachment = call.attachment.as_deref().unwrap();
        let (hashes, rest) = attachment.split_at(objects * 32);
        let (sizes, rest) = rest.split_at(objects * 4);
        let (preview, manifest) = rest.split_at(preview);
        let preview: VersionPreview = serde_json::from_slice(preview).unwrap();
        let manifest: VersionManifest =
            serde_json::from_slice(manifest).unwrap();

        let mut listed = manifest
            .external_files
            .iter()
            .map(|file| {
                let object = hex::decode(&file.object.0).unwrap();
                (object, file.object_size as u32)
            })
            .collect::<Vec<_>>();
        listed.sort();
        listed.dedup();
        let sent = hashes
            .chunks(32)
            .zip(sizes.chunks(4))
            .map(|(hash, size)| {
                let size = u32::from_le_bytes(size.try_into().unwrap());
                (hash.to_vec(), size)
            })
            .collect::<Vec<_>>();
        assert_eq!(sent, listed);
        assert_eq!(objects, 300);
        assert_eq!(preview.files.len(), 301);
        assert_eq!(
            call.payload["versionHash"],
            manifest.version_hash.0.as_str()
        );
    }
}

#[tokio::test]
async fn a_cancelled_push_leaves_no_encrypted_files() {
    let folder = tempfile::tempdir().unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let left = |scratch: &Path| {
        std::fs::read_dir(scratch)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>()
    };
    let backend = serve(Caller::Account, &FakeBackend::default()).await;
    let encrypted = Arc::new(tokio::sync::Notify::new());
    let on_creating = {
        let scratch = scratch.path().to_owned();
        let encrypted = Arc::clone(&encrypted);
        move |_: &[ExternalFile]| {
            assert_eq!(
                left(&scratch).len(),
                2,
                "the encrypted files are there"
            );
            encrypted.notify_one();
            std::future::pending().boxed()
        }
    };
    let files = mods(folder.path(), 3);
    tokio::select! {
        _ = push_in(scratch.path(), &backend, None, files, &on_creating) => {
            unreachable!("the push waits for `on_creating`")
        }
        () = encrypted.notified() => {}
    }
    // What the next push goes on from.
    assert_eq!(left(scratch.path()), ["share.json"]);
}

#[tokio::test]
async fn the_backend_refuses_a_version_by_its_error() {
    let fake = FakeBackend::default();
    fake.fail::<CreateVersion>(BackendError::NoStorage(NoStorage {
        message: "x".into(),
    }))
    .fail::<CreateVersion>(BackendError::Conflict(Conflict {
        reason: ConflictReason::NewerVersion,
        message: "x".into(),
    }));
    let backend = serve(Caller::Account, &fake).await;
    let result = push_to(&backend, None, Vec::new()).await;
    assert!(matches!(result, Err(PushError::NoStorage)), "{result:?}");

    let manifest = json!({
        "content": {
            "modrinthIds": [],
            "modpackId": null,
            "removedFiles": [],
            "gameVersion": "1.20.1",
            "loader": "fabric",
            "loaderVersion": "",
        },
        "versionHash": shared::Hash::version_root([]).to_string(),
        "externalFiles": [],
    });
    let latest = InstanceVersion {
        version: 4,
        ready: true,
        download: None,
        reports: None,
    };
    let latest =
        SharedVersion::read(latest, manifest.to_string().as_bytes()).unwrap();
    let result = push_to(&backend, Some(&latest), Vec::new()).await;
    assert!(matches!(result, Err(PushError::Behind)), "{result:?}");
    assert_eq!(fake.calls()[1].payload["base"], 4);
}

/// The backend restarts while the push waits for its version.
#[tokio::test]
async fn a_failed_status_check_does_not_fail_the_push() {
    let fake = FakeBackend::default();
    fake.succeed::<CreateVersion>(json!({ "version": 1, "ready": false }))
        .share::<GetShare>(1, "1.21.1", "fabric");
    let checks = std::sync::atomic::AtomicU32::new(0);
    let answer = fake.handler::<GetShare>();
    let server = fake
        .server::<AccountPush>()
        .handle(move |get: GetShare, context| {
            let first =
                checks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0;
            if first {
                return std::future::ready(Err(rsfx::rpc::Failure::die(
                    "the backend is restarting",
                )));
            }
            answer(get, context)
        })
        .handle(fake.handler::<CreateVersion>())
        .build();
    let backend = share_backend(Caller::Account, &fake, server.unwrap()).await;
    assert_eq!(push_to(&backend, None, Vec::new()).await.unwrap(), 1);
}

async fn shares(caller: Caller, fake: &FakeBackend) -> ShareBackend {
    let server = match caller {
        Caller::Account => fake
            .server::<AccountShares>()
            .handle(fake.handler::<DeleteSharedInstance>())
            .build(),
        Caller::Core => fake
            .server::<CoreShares>()
            .handle(fake.handler::<DeleteServerShare>())
            .build(),
    };
    share_backend(caller, fake, server.unwrap()).await
}

#[tokio::test]
async fn deleting_a_gone_share_succeeds() {
    let fake = FakeBackend::default();
    fake.fail::<DeleteSharedInstance>(not_found());
    delete_share(&shares(Caller::Account, &fake).await, "share")
        .await
        .unwrap();

    let fake = FakeBackend::default();
    fake.fail::<DeleteServerShare>(BackendError::CoreRemoved(CoreRemoved {
        message: "x".into(),
    }));
    delete_share(&shares(Caller::Core, &fake).await, "share")
        .await
        .unwrap();
    assert_eq!(fake.tags(), ["DeleteServerShare"]);

    let fake = FakeBackend::default();
    let forbidden = BackendError::Forbidden(Forbidden {
        reason: ForbiddenReason::NotOwner,
        message: "n".into(),
    });
    fake.fail::<DeleteSharedInstance>(forbidden.clone());
    let error = delete_share(&shares(Caller::Account, &fake).await, "share")
        .await
        .unwrap_err();
    assert_eq!(error, BackendCallError::Refused(forbidden));
}

#[tokio::test]
async fn a_call_that_breaks_the_contract_is_never_sent() {
    let fake = FakeBackend::default();
    let server = fake
        .server::<Users>()
        .handle(fake.handler::<GetUsers>())
        .build()
        .unwrap();
    let backend = share_backend(Caller::Account, &fake, server).await.backend;
    let ids = (0..101).map(|id| id.to_string()).collect();
    let error = backend.call(GetUsers { ids }).await.unwrap_err();
    assert!(matches!(error, BackendCallError::Invalid(_)), "{error:?}");
    assert!(fake.tags().is_empty(), "nothing reached the backend");
}
