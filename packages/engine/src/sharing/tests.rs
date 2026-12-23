//! How the backend's errors reach callers: a revoked member is not a new share, and deleting a
//! share that is already gone succeeds. A Core's key calls its own RPCs. Each test serves the
//! RPCs it calls from a local fake backend.
use std::path::Path;

use crate::sharing::backend::fake::FakeBackend;
use crate::sharing::backend::{Backend, BackendCallError};
use crate::sharing::push::{
    self, KeptConfigs, LocateConfig, PushError, PushFile,
};
use crate::sharing::rules::ShareScope;
use crate::sharing::shares::{
    Caller, Icon, ShareBackend, Unavailable, delete_share, set_icon,
};
use crate::sharing::versions::loader;
rsfx::import!({ PUSH_BATCH_FILES } from "@amberite/contracts/limits");
use rsfx::import;
use rsfx::rpc::{RpcServer, rpc_group};
use serde_json::json;
use sharing_storage::client::StoreClient;

import!({
    BackendError, BackendRpcs, CoreRemoved, Forbidden, ForbiddenReason, NoStorage, NotFound,
    NotFoundResource, NotMember,
    VersionContent
} from "@amberite/contracts/backend");

use backend_rpcs::*;

rpc_group!(struct AccountPush { GetLatestVersion, GetVersion, AddVersionFiles, CreateVersion });
rpc_group!(struct CorePush {
    GetLatestShareVersion, GetShareVersion, AddServerShareVersionFiles, CreateServerShareVersion
});
rpc_group!(struct Users { GetUsers });
rpc_group!(struct AccountShares { DeleteSharedInstance, SetIcon, SetGeneratedIcon, RemoveIcon });
rpc_group!(struct CoreShares {
    DeleteServerShare, SetServerShareIcon, SetServerShareGeneratedIcon, RemoveServerShareIcon
});

/// The share calls of `caller`, against a backend serving them from `fake`.
async fn serve(caller: Caller, fake: &FakeBackend) -> ShareBackend {
    let server = match caller {
        Caller::Account => fake
            .server::<AccountPush>()
            .handle(fake.handler::<GetLatestVersion>())
            .handle(fake.handler::<GetVersion>())
            .handle(fake.handler::<AddVersionFiles>())
            .handle(fake.handler::<CreateVersion>())
            .build(),
        Caller::Core => fake
            .server::<CorePush>()
            .handle(fake.handler::<GetLatestShareVersion>())
            .handle(fake.handler::<GetShareVersion>())
            .handle(fake.handler::<AddServerShareVersionFiles>())
            .handle(fake.handler::<CreateServerShareVersion>())
            .build(),
    };
    share_backend(caller, server.unwrap()).await
}

async fn share_backend(caller: Caller, server: RpcServer) -> ShareBackend {
    let url = FakeBackend::serve(server).await;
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
    push_to(&serve(caller, fake).await, files).await
}

async fn push_to(
    backend: &ShareBackend,
    files: Vec<PushFile>,
) -> Result<i32, PushError> {
    let locate: &LocateConfig = &|_| Box::pin(async { Ok(None) });
    let kept = KeptConfigs {
        scope: ShareScope::Server,
        removed: &[],
        locate,
    };
    let scratch = tempfile::tempdir().unwrap();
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
        "share",
        &content,
        None,
        files,
        kept,
        scratch.path(),
        &|_, _| Box::pin(async {}),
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
async fn a_revoked_member_fails_the_push() {
    let not_member = BackendError::NotMember(NotMember {
        message: "x".into(),
    });
    let fake = FakeBackend::default();
    fake.fail::<GetLatestVersion>(not_member.clone());
    let result = push_against(Caller::Account, &fake, Vec::new()).await;
    assert!(
        matches!(
            result,
            Err(PushError::Unavailable(Unavailable::AccessRevoked))
        ),
        "{result:?}"
    );
    assert_eq!(fake.tags(), ["GetLatestVersion"], "no version is created");

    // A Core learns its owner lost access the same way, so it stops following the share.
    let fake = FakeBackend::default();
    fake.fail::<GetLatestShareVersion>(not_member);
    let result = push_against(Caller::Core, &fake, Vec::new()).await;
    assert!(
        matches!(
            result,
            Err(PushError::Unavailable(Unavailable::AccessRevoked))
        ),
        "{result:?}"
    );
    assert_eq!(fake.tags(), ["GetLatestShareVersion"]);
}

#[tokio::test]
async fn share_without_versions_gets_its_first() {
    let created = json!({ "version": 1, "ready": true });
    let fake = FakeBackend::default();
    fake.fail::<GetLatestVersion>(not_found())
        .succeed::<CreateVersion>(created.clone());
    assert_eq!(
        push_against(Caller::Account, &fake, Vec::new())
            .await
            .unwrap(),
        1
    );
    assert_eq!(fake.tags(), ["GetLatestVersion", "CreateVersion"]);
    assert_eq!(
        fake.calls()[0].authorization.as_deref(),
        Some("Bearer token")
    );

    let fake = FakeBackend::default();
    fake.fail::<GetLatestShareVersion>(not_found())
        .succeed::<CreateServerShareVersion>(created);
    assert_eq!(
        push_against(Caller::Core, &fake, Vec::new()).await.unwrap(),
        1
    );
    assert_eq!(
        fake.tags(),
        ["GetLatestShareVersion", "CreateServerShareVersion"]
    );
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
async fn a_push_sends_its_files_in_batches_sorted_by_object() {
    let folder = tempfile::tempdir().unwrap();
    let created = json!({ "version": 1, "ready": true });
    for caller in [Caller::Account, Caller::Core] {
        let fake = FakeBackend::default();
        fake.fail::<GetLatestVersion>(not_found())
            .fail::<GetLatestShareVersion>(not_found())
            .succeed::<CreateVersion>(created.clone())
            .succeed::<CreateServerShareVersion>(created.clone());
        let files = mods(folder.path(), PUSH_BATCH_FILES as usize * 2 + 1);
        push_against(caller, &fake, files).await.unwrap();

        let calls = fake.calls();
        let [_, batches @ .., version] = calls.as_slice() else {
            panic!("{:?}", fake.tags());
        };
        let files = |call: &crate::sharing::backend::fake::Call| {
            call.payload["files"].as_array().unwrap().clone()
        };
        let sent = batches
            .iter()
            .map(|call| (call.payload["batch"].as_u64(), files(call).len()))
            .collect::<Vec<_>>();
        let full = PUSH_BATCH_FILES as usize;
        assert_eq!(sent, [(Some(0), full), (Some(1), full), (Some(2), 1)]);
        assert_eq!(version.payload["batches"], 3);
        assert!(batches.iter().all(|batch| batch.payload["versionHash"]
            == version.payload["versionHash"]));
        assert!(
            batches
                .iter()
                .flat_map(files)
                .map(|file| file["object"].as_str().unwrap().to_owned())
                .is_sorted()
        );
    }
}

#[tokio::test]
async fn the_pool_refuses_a_version_by_its_error() {
    let fake = FakeBackend::default();
    fake.fail::<GetLatestVersion>(not_found())
        .fail::<CreateVersion>(BackendError::NoStorage(NoStorage {
            message: "x".into(),
        }));
    let result = push_against(Caller::Account, &fake, Vec::new()).await;
    assert!(matches!(result, Err(PushError::NoStorage)), "{result:?}");
}

/// The backend restarts while the push waits for its version.
#[tokio::test]
async fn a_failed_status_check_does_not_fail_the_push() {
    let fake = FakeBackend::default();
    fake.fail::<GetLatestVersion>(not_found())
        .succeed::<CreateVersion>(json!({ "version": 1, "ready": false }));
    let checks = std::sync::atomic::AtomicU32::new(0);
    let server = fake
        .server::<AccountPush>()
        .handle(fake.handler::<GetLatestVersion>())
        .handle(move |_: GetVersion, _| {
            let first =
                checks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0;
            std::future::ready(if first {
                Err(rsfx::rpc::Failure::die("the backend is restarting"))
            } else {
                Ok(serde_json::from_value(json!({
                    "manifest": {
                        "content": {
                            "modrinthIds": [],
                            "modpackId": null,
                            "removedFiles": [],
                            "gameVersion": "1.21.1",
                            "loader": "fabric",
                            "loaderVersion": "",
                        },
                        "versionHash": "0".repeat(64),
                        "externalFiles": [],
                    },
                    "version": 1,
                    "ready": true,
                }))
                .unwrap())
            })
        })
        .handle(fake.handler::<AddVersionFiles>())
        .handle(fake.handler::<CreateVersion>())
        .build();
    let backend = share_backend(Caller::Account, server.unwrap()).await;
    assert_eq!(push_to(&backend, Vec::new()).await.unwrap(), 1);
}

async fn shares(caller: Caller, fake: &FakeBackend) -> ShareBackend {
    let server = match caller {
        Caller::Account => fake
            .server::<AccountShares>()
            .handle(fake.handler::<DeleteSharedInstance>())
            .handle(fake.handler::<SetIcon>())
            .handle(fake.handler::<SetGeneratedIcon>())
            .handle(fake.handler::<RemoveIcon>())
            .build(),
        Caller::Core => fake
            .server::<CoreShares>()
            .handle(fake.handler::<DeleteServerShare>())
            .handle(fake.handler::<SetServerShareIcon>())
            .handle(fake.handler::<SetServerShareGeneratedIcon>())
            .handle(fake.handler::<RemoveServerShareIcon>())
            .build(),
    };
    share_backend(caller, server.unwrap()).await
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
async fn a_cores_key_sets_the_icon_with_its_own_rpcs() {
    let config: modrinth_content_management::icons::IconConfig = serde_json::from_str(
        r##"{"background":{"type":"color","value":"#c78aff"},"symbol":"dusk_block"}"##,
    )
    .unwrap();
    for (caller, tags) in [
        (
            Caller::Account,
            ["SetIcon", "SetGeneratedIcon", "RemoveIcon"],
        ),
        (
            Caller::Core,
            [
                "SetServerShareIcon",
                "SetServerShareGeneratedIcon",
                "RemoveServerShareIcon",
            ],
        ),
    ] {
        let fake = FakeBackend::default();
        let backend = shares(caller, &fake).await;
        for icon in [
            Icon::Image(b"png".to_vec()),
            Icon::Generated(config.clone()),
            Icon::None,
        ] {
            set_icon(&backend, "share", icon).await.unwrap();
        }
        assert_eq!(fake.tags(), tags);
        assert_eq!(
            fake.calls()[1].payload["icon"],
            json!({
                "background": { "type": "color", "value": "#c78aff" },
                "symbol": "dusk_block",
            })
        );
    }
}

#[tokio::test]
async fn a_call_that_breaks_the_contract_is_never_sent() {
    let fake = FakeBackend::default();
    let server = fake
        .server::<Users>()
        .handle(fake.handler::<GetUsers>())
        .build()
        .unwrap();
    let backend = share_backend(Caller::Account, server).await.backend;
    let ids = (0..101).map(|id| id.to_string()).collect();
    let error = backend.call(GetUsers { ids }).await.unwrap_err();
    assert!(matches!(error, BackendCallError::Invalid(_)), "{error:?}");
    assert!(fake.tags().is_empty(), "nothing reached the backend");
}
