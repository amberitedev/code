//! The sharing calls each fail with their own errors, and pass the backend's through.

use std::sync::Arc;

use futures::StreamExt;

use rsfx::rpc::RpcClient;
use sharing::backend::fake::FakeBackend;

use super::super::EngineRpcs;
use super::super::engine_rpcs::{
    DismissSharedInstanceRestoredNotice, EnsureSharedInstance,
    GetSharedInstancePublishPreview, GetSharedInstancePublishSupportDetails,
    GetSharedInstanceRelinkPreview, LeaveRemoteSharedInstance,
    RelinkSharedInstance, RemoveSharedInstanceUsers,
    RevokeSharedInstanceInvite, UnlinkSharedInstance,
    UnpublishRemoteSharedInstance, UnpublishSharedInstance,
    WatchSharedInstanceInvites, WatchSharedInstanceUsers,
};
use super::{Ended, client, config, failed, failure, serve};
use crate::Engine;
use crate::self_hosted::accounts::AccountEndpoints;
use crate::state::tests::{add_instance, engine};
use crate::state::{BackendSession, BackendSessionKind};
use ::instances::{
    ContentSetSyncStatus, SharedInstanceAttachmentInput, SharedInstanceRole,
};

rsfx::import!({
    BackendError, BackendRpcs, Conflict, ConflictReason, Forbidden as BackendForbidden, ForbiddenReason, NotFound as BackendNotFound,
    NotFoundResource, Unavailable, UnavailableReason
} from "@amberite/contracts/backend");
use backend_rpcs::{
    CreateVersion, DeleteSharedInstance, GetInvite, GetShare,
    InviteInstanceUsers, RemoveInstanceUsers, UpdateShare,
};
rsfx::rpc::rpc_group!(struct Reads { GetShare, GetInvite });

/// The instance `mine`, attached to the share `share` as `role`.
async fn attach(engine: &Engine, role: SharedInstanceRole) {
    ::instances::commands::attach_shared_instance(
        "mine",
        SharedInstanceAttachmentInput {
            id: "share".into(),
            role,
            restored_from_remote: false,
            manager_id: None,
            server_manager_name: None,
            server_manager_icon_url: None,
            linked_user_id: Some("me".into()),
            status: ContentSetSyncStatus::Unknown,
            applied_version: Some(1),
            applied_backtrack_version: None,
            latest_version: Some(1),
        },
        &engine.pool,
    )
    .await
    .unwrap();
}

/// A client of an App engine that lets its host in everywhere, with the instance `mine`, signed
/// in to the backend at `url` when there is one.
async fn host(
    dir: &std::path::Path,
    backend: Option<&str>,
    signed_in: bool,
) -> (Arc<Engine>, RpcClient<EngineRpcs>) {
    let mut config = config(dir.to_path_buf()).await;
    config.accounts = backend.map(|url| AccountEndpoints::new(url).unwrap());
    let engine = Engine::new(config).await.unwrap();
    add_instance(&engine, "mine", "mine").await;
    if let (Some(url), true) = (backend, signed_in) {
        engine.sessions.set_backend_session(Some(BackendSession {
            base_url: url.parse().unwrap(),
            bearer: "token".into(),
            kind: BackendSessionKind::User {
                user_id: "me".into(),
            },
        }));
    }
    let client = serve(Arc::clone(&engine), Arc::new(super::Host));
    (engine, client)
}

/// The URL of a backend that answers reads from `fake`.
async fn reads(fake: &FakeBackend) -> String {
    let server = fake
        .server::<Reads>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<GetInvite>())
        .build()
        .unwrap();
    fake.serve(server).await
}

/// A backend that refuses the share with `error`.
async fn refusing(error: BackendError) -> String {
    let fake = FakeBackend::default();
    fake.fail::<GetShare>(error);
    reads(&fake).await
}

fn users() -> WatchSharedInstanceUsers {
    WatchSharedInstanceUsers {
        instance_id: "mine".into(),
    }
}

#[tokio::test]
async fn access_fails_as_each_call_declares() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;
    let theirs = WatchSharedInstanceUsers {
        instance_id: "theirs".into(),
    };
    assert_eq!(
        failed(client.stream(theirs).next().await.unwrap()),
        "Forbidden"
    );
    // Leaving a share belongs to the engine's owner, which this caller is not.
    let leave = LeaveRemoteSharedInstance {
        shared_instance_id: "share".into(),
    };
    assert_eq!(failed(client.call(leave).await), "Forbidden");

    let (_, host) = host(&dir.path().join("host"), None, false).await;
    let ghost = WatchSharedInstanceUsers {
        instance_id: "ghost".into(),
    };
    assert_eq!(
        failed(host.stream(ghost).next().await.unwrap()),
        "InstanceNotFound"
    );

    let ended = serve(engine(dir.path().join("ended")).await, Arc::new(Ended));
    assert_eq!(
        failed(ended.stream(users()).next().await.unwrap()),
        "SessionEnded"
    );
}

#[tokio::test]
async fn an_instance_that_is_not_shared_has_nothing_to_ask_the_backend() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), None, false).await;

    let users = client.stream(users()).next().await.unwrap().unwrap();
    assert!(users.users.is_empty());
    let invites = WatchSharedInstanceInvites {
        instance_id: "mine".into(),
    };
    assert!(
        client
            .stream(invites)
            .next()
            .await
            .unwrap()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn a_member_cannot_manage_the_share() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), None, false).await;
    attach(&engine, SharedInstanceRole::Member).await;

    let error = failure(
        client
            .stream(WatchSharedInstanceInvites {
                instance_id: "mine".into(),
            })
            .next()
            .await
            .unwrap(),
    );
    assert_eq!(error["_tag"], "NotShareOwner");
    assert_eq!(error["instanceId"], "mine");
    let remove = RemoveSharedInstanceUsers {
        instance_id: "mine".into(),
        user_ids: vec![],
        has_pending_recipients: false,
    };
    assert_eq!(failed(client.call(remove).await), "NotShareOwner");
    let revoke = RevokeSharedInstanceInvite {
        instance_id: "mine".into(),
        invite_id: "i".into(),
    };
    assert_eq!(failed(client.call(revoke).await), "NotShareOwner");
    let unpublish = UnpublishSharedInstance {
        instance_id: "mine".into(),
    };
    assert_eq!(failed(client.call(unpublish).await), "NotShareOwner");
}

#[tokio::test]
async fn an_owner_has_no_share_to_unlink_from() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), None, false).await;
    attach(&engine, SharedInstanceRole::Owner).await;

    let unlink = UnlinkSharedInstance {
        instance_id: "mine".into(),
    };
    let error = failure(client.call(unlink).await);
    assert_eq!(error["_tag"], "NotShareMember");
    assert_eq!(error["instanceId"], "mine");
}

#[tokio::test]
async fn a_host_without_the_backend_or_a_sign_in_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), None, false).await;
    attach(&engine, SharedInstanceRole::Member).await;
    assert_eq!(
        failed(client.stream(users()).next().await.unwrap()),
        "SharingUnavailable"
    );

    let (engine, client) = host(
        &dir.path().join("signed-out"),
        Some("http://127.0.0.1:1"),
        false,
    )
    .await;
    attach(&engine, SharedInstanceRole::Member).await;
    assert_eq!(
        failed(client.stream(users()).next().await.unwrap()),
        "NotSignedIn"
    );
    let leave = LeaveRemoteSharedInstance {
        shared_instance_id: "share".into(),
    };
    assert_eq!(failed(client.call(leave).await), "NotSignedIn");
}

#[tokio::test]
async fn a_backend_that_cannot_be_reached_is_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) =
        host(dir.path(), Some("http://127.0.0.1:1"), true).await;
    attach(&engine, SharedInstanceRole::Member).await;

    assert_eq!(
        failed(client.stream(users()).next().await.unwrap()),
        "SharingUnavailable"
    );
}

#[tokio::test]
async fn a_share_the_backend_no_longer_knows_is_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let url = refusing(BackendError::NotFound(BackendNotFound {
        resource: NotFoundResource::Share,
        message: "gone".into(),
    }))
    .await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    attach(&engine, SharedInstanceRole::Member).await;

    let error = failure(client.stream(users()).next().await.unwrap());
    assert_eq!(error["_tag"], "SharedInstanceUnavailable");
    assert_eq!(error["reason"], "deleted");
}

#[tokio::test]
async fn what_the_backend_refuses_is_passed_through() {
    let dir = tempfile::tempdir().unwrap();
    let url = refusing(BackendError::Forbidden(BackendForbidden {
        reason: ForbiddenReason::NotOwner,
        message: "Only the owner can change this shared instance".into(),
    }))
    .await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    attach(&engine, SharedInstanceRole::Member).await;

    let error = failure(client.stream(users()).next().await.unwrap());
    assert_eq!(error["_tag"], "BackendRefused");
    assert_eq!(error["error"]["_tag"], "Forbidden");
    assert_eq!(error["error"]["reason"], "notOwner");
}

/// Everything the pages show of a share is one read of it, made again only once it changed.
#[tokio::test]
async fn a_share_is_read_once_until_it_changes() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share::<GetShare>(1, "1.20.1", "fabric")
        .share::<GetShare>(1, "1.20.1", "fabric");
    let url = reads(&fake).await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    attach(&engine, SharedInstanceRole::Owner).await;
    crate::share_changes::shares(&engine);

    let mut users = client.stream(users());
    users.next().await.unwrap().unwrap();
    let mut invites = client.stream(WatchSharedInstanceInvites {
        instance_id: "mine".into(),
    });
    invites.next().await.unwrap().unwrap();
    crate::share_changes::share(&engine, "mine");
    users.next().await.unwrap().unwrap();
    assert_eq!(fake.tags(), ["GetShare"]);

    let joined = crate::share_changes::ShareChange::Other;
    crate::share_changes::shared(&engine, "share", joined)
        .await
        .unwrap();
    users.next().await.unwrap().unwrap();
    invites.next().await.unwrap().unwrap();
    assert_eq!(fake.tags(), ["GetShare", "GetShare"]);
}

#[tokio::test]
async fn a_pasted_link_is_checked_before_the_backend_is_asked() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), None, false).await;

    let preview = |input: &str| GetSharedInstanceRelinkPreview {
        instance_id: "mine".into(),
        input: input.into(),
    };
    let error = failure(client.call(preview("not a link!")).await);
    assert_eq!(error["_tag"], "InvalidShareLink");
    assert_eq!(error["input"], "not a link!");
}

#[tokio::test]
async fn a_link_that_leads_nowhere_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.fail::<GetInvite>(BackendError::NotFound(BackendNotFound {
        resource: NotFoundResource::Invite,
        message: "gone".into(),
    }));
    let url = reads(&fake).await;
    let (_, client) = host(dir.path(), Some(&url), true).await;

    let error = failure(
        client
            .call(GetSharedInstanceRelinkPreview {
                instance_id: "mine".into(),
                input: "abc123".into(),
            })
            .await,
    );
    assert_eq!(error["_tag"], "ShareNotFound");
    assert_eq!(error["input"], "abc123");
}

#[tokio::test]
async fn an_instance_that_is_shared_already_cannot_be_linked_again() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), None, false).await;
    attach(&engine, SharedInstanceRole::Owner).await;

    let relink = RelinkSharedInstance {
        instance_id: "mine".into(),
        shared_instance_id: "other".into(),
    };
    let error = failure(client.call(relink).await);
    assert_eq!(error["_tag"], "NotShareable");
    assert_eq!(error["reason"], "alreadyShared");
}

#[tokio::test]
async fn an_imported_modpack_cannot_be_shared() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, client) = host(dir.path(), None, false).await;
    let link = ::instances::EditInstance {
        link: Some(::instances::InstanceLink::ImportedModpack {
            project_id: None,
            version_id: None,
            name: Some("Pack".into()),
            version_number: None,
            filename: None,
        }),
        ..Default::default()
    };
    engine.instances.edit("mine", link).await.unwrap();

    let ensure = EnsureSharedInstance {
        instance_id: "mine".into(),
    };
    let error = failure(client.call(ensure).await);
    assert_eq!(error["_tag"], "NotShareable");
    assert_eq!(error["reason"], "importedModpack");
}

#[tokio::test]
async fn the_calls_that_only_read_the_engine_answer() {
    let dir = tempfile::tempdir().unwrap();
    let (_, client) = host(dir.path(), None, false).await;

    let details = GetSharedInstancePublishSupportDetails {
        instance_id: "mine".into(),
    };
    assert_eq!(client.call(details).await.unwrap(), None);
    let dismiss = DismissSharedInstanceRestoredNotice {
        instance_id: "mine".into(),
    };
    client.call(dismiss).await.unwrap();
}

rsfx::rpc::rpc_group!(struct Latest { GetShare });

/// The bug this guards: a publish's version reaches the backend before the engine records it as
/// the owner's, and a preview in that gap marked the owner behind their own publish.
#[tokio::test]
async fn a_preview_during_a_publish_never_finds_the_owner_behind() {
    let dir = tempfile::tempdir().unwrap();
    let (asked, backend_asked) = tokio::sync::oneshot::channel::<()>();
    let asked = std::sync::Mutex::new(Some(asked));
    let fake = FakeBackend::default();
    fake.share::<GetShare>(2, "1.20.1", "vanilla");
    let answer = fake.handler::<GetShare>();
    let server = fake
        .server::<Latest>()
        .handle(move |get: GetShare, context| {
            if let Some(asked) = asked.lock().unwrap().take() {
                asked.send(()).unwrap();
            }
            answer(get, context)
        })
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    std::fs::create_dir_all(super::mine(dir.path())).unwrap();
    attach(&engine, SharedInstanceRole::Owner).await;

    // The publish: version 2 is on the backend, and the engine records it once the preview has
    // read it.
    let (entered, publishing) = tokio::sync::oneshot::channel();
    let publish = tokio::spawn({
        let engine = Arc::clone(&engine);
        async move {
            engine
                .instance_locks
                .shared("mine", async {
                    entered.send(()).unwrap();
                    backend_asked.await.unwrap();
                    ::instances::commands::set_shared_instance_sync_status(
                        "mine",
                        ContentSetSyncStatus::UpToDate,
                        Some(2),
                        Some(2),
                        &engine.pool,
                    )
                    .await
                    .unwrap();
                })
                .await;
        }
    });
    publishing.await.unwrap();

    let preview = client
        .call(GetSharedInstancePublishPreview {
            instance_id: "mine".into(),
        })
        .await
        .unwrap()
        .unwrap();
    publish.await.unwrap();

    assert_eq!(preview.latest_version, 2);
    let attachment = ::instances::get_instance("mine", &engine.pool)
        .await
        .unwrap()
        .unwrap()
        .shared_instance
        .unwrap();
    assert_eq!(attachment.applied_version, Some(2));
    assert_ne!(attachment.status, ContentSetSyncStatus::UpdateAvailable);
}

rsfx::rpc::rpc_group!(struct Left { GetShare, RemoveInstanceUsers });

/// A share the owner stopped sharing answers `NotFound`, and one the member was removed from
/// `Forbidden`.
#[tokio::test]
async fn a_member_plays_and_leaves_a_share_that_is_gone() {
    let dir = tempfile::tempdir().unwrap();
    let gone = BackendError::NotFound(BackendNotFound {
        resource: NotFoundResource::Share,
        message: "gone".into(),
    });
    let fake = FakeBackend::default();
    fake.fail::<GetShare>(gone.clone())
        .fail::<RemoveInstanceUsers>(gone)
        .fail::<RemoveInstanceUsers>(BackendError::Forbidden(
            BackendForbidden {
                reason: ForbiddenReason::AccessRevoked,
                message: "revoked".into(),
            },
        ))
        .fail::<RemoveInstanceUsers>(BackendError::Forbidden(
            BackendForbidden {
                reason: ForbiddenReason::OwnerCannotLeave,
                message: "owner".into(),
            },
        ));
    let server = fake
        .server::<Left>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<RemoveInstanceUsers>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    attach(&engine, SharedInstanceRole::Member).await;

    crate::api::instance::check_shared_instance_availability_before_launch(
        "mine", &engine,
    )
    .await
    .unwrap();
    let leave = || LeaveRemoteSharedInstance {
        shared_instance_id: "share".into(),
    };
    client.call(leave()).await.unwrap();
    client.call(leave()).await.unwrap();
    assert_eq!(failed(client.call(leave()).await), "BackendRefused");
}

/// What `mine` is attached to.
async fn shared(
    engine: &Engine,
) -> Option<::instances::SharedInstanceAttachment> {
    ::instances::get_instance("mine", &engine.pool)
        .await
        .unwrap()
        .unwrap()
        .shared_instance
}

rsfx::rpc::rpc_group!(struct Publish { GetShare, CreateVersion });

rsfx::rpc::rpc_group!(struct Invite { GetShare, CreateVersion, UpdateShare, InviteInstanceUsers });

/// A friend invited to it hears nothing, and nobody can install it.
#[tokio::test]
async fn inviting_after_a_failed_first_upload_uploads_again() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share_of::<GetShare>(
        false,
        1,
        super::workflows::modrinth_content(&[]),
    )
    .fail::<CreateVersion>(BackendError::Forbidden(BackendForbidden {
        reason: ForbiddenReason::SharingBlocked,
        message: "blocked".into(),
    }));
    let server = fake
        .server::<Invite>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<CreateVersion>())
        .handle(fake.handler::<UpdateShare>())
        .handle(fake.handler::<InviteInstanceUsers>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, _) = host(dir.path(), Some(&url), true).await;
    std::fs::create_dir_all(super::mine(dir.path())).unwrap();
    attach(&engine, SharedInstanceRole::Owner).await;

    let invited = crate::api::instance::invite_shared_instance_users(
        &engine,
        "mine",
        vec!["friend".into()],
    )
    .await;
    assert!(invited.is_err(), "the upload was refused");
    assert_eq!(fake.tags(), ["GetShare", "CreateVersion"]);
}

#[tokio::test]
async fn inviting_after_a_first_upload_whose_answer_was_lost_records_it() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share::<GetShare>(1, "1.21.1", "fabric")
        .fail::<CreateVersion>(BackendError::Conflict(Conflict {
            reason: ConflictReason::NewerVersion,
            message: "newer".into(),
        }))
        .share::<GetShare>(1, "1.21.1", "fabric")
        .succeed::<UpdateShare>(serde_json::Value::Null)
        .succeed::<InviteInstanceUsers>(serde_json::json!({
            "failed": [],
            "users": { "users": [], "tokens": 0, "links": [] },
        }));
    let server = fake
        .server::<Invite>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<CreateVersion>())
        .handle(fake.handler::<UpdateShare>())
        .handle(fake.handler::<InviteInstanceUsers>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, _) = host(dir.path(), Some(&url), true).await;
    std::fs::create_dir_all(super::mine(dir.path())).unwrap();
    attach(&engine, SharedInstanceRole::Owner).await;
    ::instances::commands::set_shared_instance_sync_status(
        "mine",
        ContentSetSyncStatus::Unknown,
        None,
        None,
        &engine.pool,
    )
    .await
    .unwrap();

    crate::api::instance::invite_shared_instance_users(
        &engine,
        "mine",
        vec!["friend".into()],
    )
    .await
    .unwrap();
    assert_eq!(shared(&engine).await.unwrap().applied_version, Some(1));
}

rsfx::rpc::rpc_group!(struct Delete { DeleteSharedInstance });

#[tokio::test]
async fn a_share_deleted_from_the_library_leaves_no_history() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    let server = fake
        .server::<Delete>()
        .handle(fake.handler::<DeleteSharedInstance>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    keep_a_version(&engine).await;

    client
        .call(UnpublishRemoteSharedInstance {
            shared_instance_id: "share".into(),
        })
        .await
        .unwrap();
    assert_eq!(kept_versions(&engine).await, 0);
}

rsfx::rpc::rpc_group!(struct Members { GetShare, DeleteSharedInstance });

#[tokio::test]
async fn a_share_that_ends_with_its_last_friend_leaves_no_history() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share::<GetShare>(1, "1.21.1", "fabric");
    let server = fake
        .server::<Members>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<DeleteSharedInstance>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, client) = host(dir.path(), Some(&url), true).await;
    attach(&engine, SharedInstanceRole::Owner).await;
    keep_a_version(&engine).await;

    client
        .call(RemoveSharedInstanceUsers {
            instance_id: "mine".into(),
            user_ids: vec!["ana".into()],
            has_pending_recipients: false,
        })
        .await
        .unwrap();
    assert_eq!(fake.tags(), ["GetShare", "DeleteSharedInstance"]);
    assert_eq!(kept_versions(&engine).await, 0);
}

/// Version 1 of `share` in its history.
async fn keep_a_version(engine: &Engine) {
    let entry = serde_json::json!({
        "version": 1,
        "created": 0,
        "content": super::workflows::modrinth_content(&[]),
        "files": [],
        "diffs": [],
    });
    sqlx::query(
        "INSERT INTO share_history (share_id, version, entry)
         VALUES ('share', 1, ?)",
    )
    .bind(entry.to_string())
    .execute(&engine.pool)
    .await
    .unwrap();
}

async fn kept_versions(engine: &Engine) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM share_history")
        .fetch_one(&engine.pool)
        .await
        .unwrap()
}

/// The bug this guards: a push that stopped waiting for its version left the owner behind it once
/// the Core confirmed it, and every later push was refused.
#[tokio::test]
async fn a_version_confirmed_after_its_push_failed_is_the_owners() {
    let dir = tempfile::tempdir().unwrap();
    let behind = || {
        BackendError::Conflict(Conflict {
            reason: ConflictReason::NewerVersion,
            message: "newer".into(),
        })
    };
    let fake = FakeBackend::default();
    // The first push: over version 1, and its wait for version 2 is refused.
    fake.share::<GetShare>(1, "1.19", "fabric")
        .succeed::<CreateVersion>(
            serde_json::json!({ "version": 2, "ready": false }),
        )
        .fail::<GetShare>(BackendError::Forbidden(BackendForbidden {
            reason: ForbiddenReason::SharingBlocked,
            message: "blocked".into(),
        }));
    // The push over version 1 is refused: the owner's other computer resumed version 2 with other
    // content.
    fake.fail::<CreateVersion>(behind())
        .share::<GetShare>(2, "1.19", "fabric");
    // Or this computer's version 2 is confirmed, and nothing changed since.
    fake.share::<GetShare>(2, "1.21.1", "fabric");
    // Last, version 3 comes from the owner's other computer: the push over version 2 is refused.
    fake.fail::<CreateVersion>(behind())
        .share::<GetShare>(3, "1.21.1", "fabric");
    let server = fake
        .server::<Publish>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<CreateVersion>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, _) = host(dir.path(), Some(&url), true).await;
    std::fs::create_dir_all(super::mine(dir.path())).unwrap();
    attach(&engine, SharedInstanceRole::Owner).await;
    let publish = async || {
        crate::api::instance::publish_shared_instance(
            &engine,
            "mine",
            vec![],
            vec![],
            None,
            &|_, _| {},
        )
        .await
        .unwrap_err()
        .to_string()
    };

    let refused = publish().await;
    assert!(refused.contains("blocked"), "{refused}");
    assert_eq!(shared(&engine).await.unwrap().applied_version, Some(1));

    let resumed = publish().await;
    assert!(resumed.contains("a newer version"), "{resumed}");

    let play_on = async |game_version: &str| {
        let changed = ::instances::EditInstance {
            content_set_patch: Some(::instances::AppliedContentSetPatch {
                game_version: Some(game_version.into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        engine.instances.edit("mine", changed).await.unwrap();
    };
    // It is not offered back to the owner, who changed something since.
    engine.shares.forget("share");
    play_on("1.21.4").await;
    let preview = crate::api::instance::get_shared_instance_update_preview(
        &engine, "mine",
    )
    .await
    .unwrap()
    .unwrap();
    assert!(!preview.diffs.is_empty());
    assert!(!preview.update_available);
    play_on("1.21.1").await;

    // The Push dialog reads the same.
    crate::api::instance::get_shared_instance_publish_preview(&engine, "mine")
        .await
        .unwrap();
    let unchanged = publish().await;
    assert!(unchanged.contains("Nothing changed"), "{unchanged}");
    assert_eq!(shared(&engine).await.unwrap().applied_version, Some(2));
    let files = crate::api::instance::all_applied_files("mine", &engine.pool);
    assert_eq!(files.await.unwrap().map(|(version, _)| version), Some(2));

    play_on("1.21.4").await;
    let behind = publish().await;
    assert!(behind.contains("a newer version"), "{behind}");
}

/// They cannot push before they have it, so it is offered with nothing to show too.
#[tokio::test]
async fn an_owner_is_offered_every_version_from_their_other_computer() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share::<GetShare>(2, "1.21.1", "fabric");
    let (engine, _) = host(dir.path(), Some(&reads(&fake).await), true).await;
    attach(&engine, SharedInstanceRole::Owner).await;
    let preview = crate::api::instance::get_shared_instance_update_preview(
        &engine, "mine",
    )
    .await
    .unwrap()
    .unwrap();
    assert!(preview.diffs.is_empty());
    assert!(preview.update_available);
}

/// The bug this guards: a push whose answer was lost left the owner behind the version it made.
#[tokio::test]
async fn a_version_whose_answer_was_lost_is_the_owners() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeBackend::default();
    fake.share::<GetShare>(1, "1.19", "fabric")
        .fail::<CreateVersion>(BackendError::Unavailable(Unavailable {
            reason: UnavailableReason::CoreOffline,
            message: "lost".into(),
        }))
        // The backend made version 2 of it.
        .fail::<CreateVersion>(BackendError::Conflict(Conflict {
            reason: ConflictReason::NewerVersion,
            message: "newer".into(),
        }))
        .share::<GetShare>(2, "1.21.1", "fabric");
    let server = fake
        .server::<Publish>()
        .handle(fake.handler::<GetShare>())
        .handle(fake.handler::<CreateVersion>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;
    let (engine, _) = host(dir.path(), Some(&url), true).await;
    std::fs::create_dir_all(super::mine(dir.path())).unwrap();
    attach(&engine, SharedInstanceRole::Owner).await;
    let publish = async || {
        crate::api::instance::publish_shared_instance(
            &engine,
            "mine",
            vec![],
            vec![],
            None,
            &|_, _| {},
        )
        .await
    };

    publish().await.unwrap_err();
    assert_eq!(shared(&engine).await.unwrap().applied_version, Some(1));
    publish().await.unwrap();
    assert_eq!(shared(&engine).await.unwrap().applied_version, Some(2));
}
