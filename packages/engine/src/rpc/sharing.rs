use std::future::Future;
use std::sync::Arc;

use crate::sharing::backend::BackendCallError;
use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    CreateSharedInstanceInviteLink, CreateSharedInstanceInviteLinkError,
    DismissSharedInstanceRestoredNotice,
    DismissSharedInstanceRestoredNoticeError, EnsureSharedInstance,
    EnsureSharedInstanceError, GetSharedInstancePublishPreview,
    GetSharedInstancePublishPreviewError,
    GetSharedInstancePublishSupportDetails,
    GetSharedInstancePublishSupportDetailsError,
    GetSharedInstanceRelinkPreview, GetSharedInstanceRelinkPreviewError,
    InviteSharedInstanceUsers, InviteSharedInstanceUsersError,
    LeaveRemoteSharedInstance, LeaveRemoteSharedInstanceError,
    PublishSharedInstance, PublishSharedInstanceError, RelinkSharedInstance,
    RelinkSharedInstanceError, RemoveSharedInstanceUsers,
    RemoveSharedInstanceUsersError, RevokeSharedInstanceInvite,
    RevokeSharedInstanceInviteError, UnlinkSharedInstance,
    UnlinkSharedInstanceError, UnpublishRemoteSharedInstance,
    UnpublishRemoteSharedInstanceError, UnpublishSharedInstance,
    UnpublishSharedInstanceError, WatchSharedInstanceInvites,
    WatchSharedInstanceInvitesError, WatchSharedInstanceUsers,
    WatchSharedInstanceUsersError,
};
use super::instances::shared_instance;
use super::shared::{cause, die, fail, modrinth, problem, to_wire};
use super::{EngineRpcs, Handlers, streams, unary};
use crate::changes::keys;
use crate::state::SharingProblem;
use crate::{Engine, ErrorKind, instance};

import!({
    BackendRefused, InvalidInviteSettings, InvalidShareLink, InviteSettingsProblem, NotShareMember,
    NotShareOwner, NotShareable, NotShareableReason, NotSignedIn, PublishFailed, PublishFailureKind,
    ShareNotFound, SharedInstanceAttachment, SharedInstanceUnavailable,
    SharedInstanceUnavailableReason, SharingUnavailable,
    SharedInstanceInviteLink, SharedInstanceInvite, SharedInstancePublishPreview,
    SharedInstanceRelinkPreview, SharedInstanceUsers,
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(
        builder,
        rpc,
        [watch_shared_instance_users, watch_shared_instance_invites]
    );
    unary!(
        builder,
        rpc,
        [
            invite_shared_instance_users,
            remove_shared_instance_users,
            create_shared_instance_invite_link,
            revoke_shared_instance_invite,
            get_shared_instance_publish_preview,
            get_shared_instance_publish_support_details,
            ensure_shared_instance,
            publish_shared_instance,
            unpublish_shared_instance,
            unlink_shared_instance,
            get_shared_instance_relink_preview,
            relink_shared_instance,
            dismiss_shared_instance_restored_notice,
            unpublish_remote_shared_instance,
            leave_remote_shared_instance,
        ]
    )
}

impl Handlers {
    fn watch_shared_instance_users(
        &self,
        WatchSharedInstanceUsers { instance_id }: WatchSharedInstanceUsers,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<
            SharedInstanceUsers,
            Failure<WatchSharedInstanceUsersError>,
        >,
    > + Send
    + use<> {
        let rpc = self.clone();
        let id = instance_id.clone();
        watch_share(
            Arc::clone(&self.engine),
            instance_id,
            async move { rpc.on_existing_instance(&call, &id).await.map(drop) },
            |engine, instance_id| async move {
                let users =
                    instance::get_shared_instance_users(&engine, &instance_id)
                        .await
                        .map_err(|error| remote_failure(&error))?;
                wire(&users)
            },
        )
    }

    async fn invite_shared_instance_users(
        &self,
        InviteSharedInstanceUsers {
            instance_id,
            user_ids,
        }: InviteSharedInstanceUsers,
        call: RpcContext,
    ) -> Result<SharedInstanceUsers, Failure<InviteSharedInstanceUsersError>>
    {
        self.on_existing_instance(&call, &instance_id).await?;
        let users = instance::invite_shared_instance_users(
            &self.engine,
            &instance_id,
            user_ids,
        )
        .await
        .map_err(|error| {
            owner_failure(&error, &instance_id)
                .or_else(|| publish_failure(&error))
                .unwrap_or_else(|| remote_failure(&error))
        })?;
        wire(&users)
    }

    async fn remove_shared_instance_users(
        &self,
        RemoveSharedInstanceUsers {
            instance_id,
            user_ids,
            has_pending_recipients,
        }: RemoveSharedInstanceUsers,
        call: RpcContext,
    ) -> Result<SharedInstanceUsers, Failure<RemoveSharedInstanceUsersError>>
    {
        self.on_existing_instance(&call, &instance_id).await?;
        let users = instance::remove_shared_instance_users(
            &self.engine,
            &instance_id,
            user_ids,
            has_pending_recipients,
        )
        .await
        .map_err(|error| {
            owner_failure(&error, &instance_id)
                .unwrap_or_else(|| remote_failure(&error))
        })?;
        wire(&users)
    }

    fn watch_shared_instance_invites(
        &self,
        WatchSharedInstanceInvites { instance_id }: WatchSharedInstanceInvites,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<
            Vec<SharedInstanceInvite>,
            Failure<WatchSharedInstanceInvitesError>,
        >,
    > + Send
    + use<> {
        let rpc = self.clone();
        let id = instance_id.clone();
        watch_share(
            Arc::clone(&self.engine),
            instance_id,
            async move { rpc.on_existing_instance(&call, &id).await.map(drop) },
            |engine, instance_id| async move {
                let invites = instance::get_shared_instance_invites(
                    &engine,
                    &instance_id,
                )
                .await
                .map_err(|error| {
                    owner_failure(&error, &instance_id)
                        .unwrap_or_else(|| remote_failure(&error))
                })?;
                wire(&invites)
            },
        )
    }

    async fn create_shared_instance_invite_link(
        &self,
        CreateSharedInstanceInviteLink {
            instance_id,
            max_age_seconds,
            max_uses,
            replace_invite_id,
        }: CreateSharedInstanceInviteLink,
        call: RpcContext,
    ) -> Result<
        SharedInstanceInviteLink,
        Failure<CreateSharedInstanceInviteLinkError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let link = instance::create_shared_instance_invite_link(
            &self.engine,
            &instance_id,
            max_age_seconds,
            max_uses,
            replace_invite_id,
        )
        .await
        .map_err(|error| {
            let settings = invite_settings_problem(&error);
            settings
                .map(|problem| fail(InvalidInviteSettings { problem }))
                .or_else(|| owner_failure(&error, &instance_id))
                .or_else(|| publish_failure(&error))
                .unwrap_or_else(|| remote_failure(&error))
        })?;
        wire(&link)
    }

    async fn revoke_shared_instance_invite(
        &self,
        RevokeSharedInstanceInvite {
            instance_id,
            invite_id,
        }: RevokeSharedInstanceInvite,
        call: RpcContext,
    ) -> Result<(), Failure<RevokeSharedInstanceInviteError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::revoke_shared_instance_invite(
            &self.engine,
            &instance_id,
            invite_id,
        )
        .await
        .map_err(|error| {
            owner_failure(&error, &instance_id)
                .unwrap_or_else(|| remote_failure(&error))
        })
    }

    async fn get_shared_instance_publish_preview(
        &self,
        GetSharedInstancePublishPreview { instance_id }: GetSharedInstancePublishPreview,
        call: RpcContext,
    ) -> Result<
        Option<SharedInstancePublishPreview>,
        Failure<GetSharedInstancePublishPreviewError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let preview = instance::get_shared_instance_publish_preview(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(|error| remote_failure(&error))?;
        wire(&preview)
    }

    async fn get_shared_instance_publish_support_details(
        &self,
        GetSharedInstancePublishSupportDetails { instance_id }: GetSharedInstancePublishSupportDetails,
        call: RpcContext,
    ) -> Result<
        Option<String>,
        Failure<GetSharedInstancePublishSupportDetailsError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::get_shared_instance_publish_support_details(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(|error| other(&error))
    }

    async fn ensure_shared_instance(
        &self,
        EnsureSharedInstance { instance_id }: EnsureSharedInstance,
        call: RpcContext,
    ) -> Result<SharedInstanceAttachment, Failure<EnsureSharedInstanceError>>
    {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::ensure_shared_instance(&self.engine, &instance_id)
            .await
            .map(shared_instance)
            .map_err(|error| {
                not_shareable(&error)
                    .or_else(|| publish_failure(&error))
                    .unwrap_or_else(|| remote_failure(&error))
            })
    }

    async fn publish_shared_instance(
        &self,
        PublishSharedInstance {
            instance_id,
            file_paths,
            removed_paths,
            server_core_id,
        }: PublishSharedInstance,
        call: RpcContext,
    ) -> Result<SharedInstanceAttachment, Failure<PublishSharedInstanceError>>
    {
        self.on_existing_instance(&call, &instance_id).await?;
        let engine = std::sync::Arc::clone(&self.engine);
        let id = instance_id.clone();
        // Detached, so a caller that goes does not stop it with the share half made.
        tokio::spawn(async move {
            let name = crate::state::get_instance(&id, &engine.pool)
                .await?
                .map(|metadata| metadata.instance.name)
                .unwrap_or_default();
            let bar = crate::feeds::init_loading(
                &engine.feeds,
                crate::feeds::LoadingBarType::SharedInstancePublish {
                    instance_id: id.clone(),
                    instance_name: name,
                },
                1.0,
                "Publishing shared instance",
            )
            .await?;
            let sent = std::sync::Mutex::new(0.0);
            instance::publish_shared_instance(
                &engine,
                &id,
                file_paths,
                removed_paths,
                server_core_id,
                &|uploaded, total| {
                    let done = if total == 0 {
                        1.0
                    } else {
                        uploaded as f64 / total as f64
                    };
                    let mut sent = sent
                        .lock()
                        .unwrap_or_else(|poison| poison.into_inner());
                    let _ =
                        crate::feeds::emit_loading(&bar, done - *sent, None);
                    *sent = done;
                },
            )
            .await
        })
        .await
        .map_err(die)?
        .map(shared_instance)
        .map_err(|error| {
            owner_failure(&error, &instance_id)
                .or_else(|| publish_failure(&error))
                .unwrap_or_else(|| remote_failure(&error))
        })
    }

    async fn unpublish_shared_instance(
        &self,
        UnpublishSharedInstance { instance_id }: UnpublishSharedInstance,
        call: RpcContext,
    ) -> Result<(), Failure<UnpublishSharedInstanceError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::unpublish_shared_instance(&self.engine, &instance_id)
            .await
            .map_err(|error| {
                owner_failure(&error, &instance_id)
                    .unwrap_or_else(|| remote_failure(&error))
            })
    }

    async fn unlink_shared_instance(
        &self,
        UnlinkSharedInstance { instance_id }: UnlinkSharedInstance,
        call: RpcContext,
    ) -> Result<(), Failure<UnlinkSharedInstanceError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::unlink_shared_instance(&self.engine, &instance_id)
            .await
            .map_err(|error| match problem::<SharingProblem>(&error) {
                Some(SharingProblem::NotMember) => fail(NotShareMember {
                    instance_id: instance_id.clone(),
                }),
                _ => other(&error),
            })
    }

    async fn get_shared_instance_relink_preview(
        &self,
        GetSharedInstanceRelinkPreview { instance_id, input }: GetSharedInstanceRelinkPreview,
        call: RpcContext,
    ) -> Result<
        SharedInstanceRelinkPreview,
        Failure<GetSharedInstanceRelinkPreviewError>,
    > {
        self.on_existing_instance(&call, &instance_id).await?;
        let preview = instance::get_shared_instance_relink_preview(
            &self.engine,
            &instance_id,
            &input,
        )
        .await
        .map_err(|error| match problem::<SharingProblem>(&error) {
            Some(SharingProblem::BadLink) => fail(InvalidShareLink {
                input: input.clone(),
            }),
            Some(SharingProblem::LinkNotFound) => fail(ShareNotFound {
                input: input.clone(),
            }),
            _ => {
                not_shareable(&error).unwrap_or_else(|| remote_failure(&error))
            }
        })?;
        wire(&preview)
    }

    async fn relink_shared_instance(
        &self,
        RelinkSharedInstance {
            instance_id,
            shared_instance_id,
        }: RelinkSharedInstance,
        call: RpcContext,
    ) -> Result<(), Failure<RelinkSharedInstanceError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::relink_shared_instance(
            &self.engine,
            &instance_id,
            &shared_instance_id,
        )
        .await
        .map_err(|error| {
            not_shareable(&error).unwrap_or_else(|| remote_failure(&error))
        })
    }

    async fn dismiss_shared_instance_restored_notice(
        &self,
        DismissSharedInstanceRestoredNotice { instance_id }: DismissSharedInstanceRestoredNotice,
        call: RpcContext,
    ) -> Result<(), Failure<DismissSharedInstanceRestoredNoticeError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::dismiss_shared_instance_restored_notice(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(|error| other(&error))
    }

    async fn unpublish_remote_shared_instance(
        &self,
        UnpublishRemoteSharedInstance { shared_instance_id }: UnpublishRemoteSharedInstance,
        call: RpcContext,
    ) -> Result<(), Failure<UnpublishRemoteSharedInstanceError>> {
        self.on_host(&call).await?;
        instance::unpublish_remote_shared_instance(
            &self.engine,
            &shared_instance_id,
        )
        .await
        .map_err(|error| remote_failure(&error))
    }

    async fn leave_remote_shared_instance(
        &self,
        LeaveRemoteSharedInstance { shared_instance_id }: LeaveRemoteSharedInstance,
        call: RpcContext,
    ) -> Result<(), Failure<LeaveRemoteSharedInstanceError>> {
        self.on_host(&call).await?;
        instance::leave_remote_shared_instance(
            &self.engine,
            &shared_instance_id,
        )
        .await
        .map_err(|error| remote_failure(&error))
    }
}

/// `read` of the instance's share once `check` passes, and again each time the share changes
/// ([`crate::changes::share`]) or every share might have ([`crate::changes::shares`]). Else
/// `check`'s error alone.
pub(super) fn watch_share<A, E, Fut>(
    engine: Arc<Engine>,
    instance_id: String,
    check: impl Future<Output = Result<(), E>> + Send + 'static,
    read: impl Fn(Arc<Engine>, String) -> Fut + Send + 'static,
) -> impl Stream<Item = Result<A, E>> + Send + 'static
where
    Fut: Future<Output = Result<A, E>> + Send + 'static,
    A: Send + 'static,
    E: Send + 'static,
{
    let keys = [keys::SHARES.to_owned(), keys::share(&instance_id)];
    let reader = Arc::clone(&engine);
    let reads = engine
        .pool
        .reactive(keys, move || read(Arc::clone(&reader), instance_id.clone()));
    stream::once(async move { check.await.map(|()| reads) }).flat_map(|made| {
        match made {
            Ok(reads) => reads.left_stream(),
            Err(error) => stream::iter([Err(error)]).right_stream(),
        }
    })
}

/// What the engine failed with that nobody can act on.
fn other<E>(error: &crate::Error) -> Failure<E> {
    die(format!("{error:#}"))
}

/// A value of the engine's in the contract's shape, which only fails if the two disagree.
fn wire<T: serde::Serialize, U: rsfx::schema::JsonCodec, E>(
    value: &T,
) -> Result<U, Failure<E>> {
    to_wire(value).map_err(|error| die(format!("{error:?}")))
}

/// Which of an invite link's settings the engine refused.
fn invite_settings_problem(
    error: &crate::Error,
) -> Option<InviteSettingsProblem> {
    match problem::<SharingProblem>(error)? {
        SharingProblem::InviteExpiry => Some(InviteSettingsProblem::Expiry),
        SharingProblem::InviteUses => Some(InviteSettingsProblem::Uses),
        _ => None,
    }
}

/// The instance is a member of the share, so it cannot manage it.
fn owner_failure<E: From<NotShareOwner>>(
    error: &crate::Error,
    instance_id: &str,
) -> Option<Failure<E>> {
    matches!(
        problem::<SharingProblem>(error),
        Some(SharingProblem::NotOwner)
    )
    .then(|| {
        fail(NotShareOwner {
            instance_id: instance_id.to_owned(),
        })
    })
}

/// Why the instance cannot be shared, or linked to a share.
fn not_shareable<E: From<NotShareable>>(
    error: &crate::Error,
) -> Option<Failure<E>> {
    let reason = match problem::<SharingProblem>(error)? {
        SharingProblem::ImportedModpack => NotShareableReason::ImportedModpack,
        SharingProblem::ServerProject => NotShareableReason::ServerProject,
        SharingProblem::Quarantined => NotShareableReason::Quarantined,
        SharingProblem::NotInstalled => NotShareableReason::NotInstalled,
        SharingProblem::AlreadyShared => NotShareableReason::AlreadyShared,
        SharingProblem::Blocked => NotShareableReason::Blocked,
        _ => return None,
    };
    Some(fail(NotShareable { reason }))
}

/// Why making a version of the share failed, when it did for a reason the caller can act on.
fn publish_failure<E: From<PublishFailed>>(
    error: &crate::Error,
) -> Option<Failure<E>> {
    let kind = match crate::error_code(error) {
        "shared_instance_owner_behind" => PublishFailureKind::OwnerBehind,
        "shared_instance_limit_reached" => PublishFailureKind::LimitReached,
        "shared_instance_file_not_allowed" => {
            PublishFailureKind::FileNotAllowed
        }
        "pool_too_large" => PublishFailureKind::TooLarge,
        "pool_no_storage" => PublishFailureKind::NoStorage,
        "pool_push_in_flight" => PublishFailureKind::PushInFlight,
        "pool_push_unchanged" => PublishFailureKind::Unchanged,
        "pool_push_unconfirmed" => PublishFailureKind::PushUnconfirmed,
        "pool_disk_full" | "directory_move_no_space" => {
            PublishFailureKind::DiskFull
        }
        "pool_egress_spent" => PublishFailureKind::EgressSpent,
        "pool_files_broken" => PublishFailureKind::FilesBroken,
        "pool_files_unavailable" => PublishFailureKind::FilesUnavailable,
        _ => return None,
    };
    Some(fail(PublishFailed {
        kind,
        message: format!("{error:#}"),
    }))
}

/// What a call that asks the backend about a share fails with: the backend refused, the share is
/// gone for the caller, the host is not signed in, or the backend cannot be reached.
fn remote_failure<
    E: From<NotSignedIn>
        + From<SharingUnavailable>
        + From<SharedInstanceUnavailable>
        + From<BackendRefused>,
>(
    error: &crate::Error,
) -> Failure<E> {
    if crate::error_code(error) == "not_logged_in" {
        return fail(NotSignedIn {});
    }
    let unavailable = crate::error_kinds(error).find_map(|kind| match kind {
        ErrorKind::SharedInstanceUnavailable(reason) => Some(*reason),
        _ => None,
    });
    if let Some(reason) = unavailable {
        use crate::SharedInstanceUnavailableReason as Reason;
        return fail(SharedInstanceUnavailable {
            reason: match reason {
                Reason::Deleted => SharedInstanceUnavailableReason::Deleted,
                Reason::AccessRevoked => {
                    SharedInstanceUnavailableReason::AccessRevoked
                }
                Reason::Quarantined => {
                    SharedInstanceUnavailableReason::Quarantined
                }
            },
            message: format!("{error:#}"),
        });
    }
    let refused = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<BackendCallError>())
        .and_then(BackendCallError::refused);
    if let Some(refused) = refused {
        return fail(BackendRefused {
            error: modrinth(refused),
        });
    }
    if crate::error_kinds(error)
        .any(|kind| matches!(kind, ErrorKind::SharedInstancesApiError))
    {
        return fail(SharingUnavailable {
            cause: cause(error),
        });
    }
    other(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tag and the named field of the typed error a call failed with.
    fn tag<E: serde::Serialize>(failure: Failure<E>, field: &str) -> String {
        let Failure::Fail(error) = failure else {
            panic!("expected a typed error");
        };
        let error = serde_json::to_value(error).unwrap();
        format!("{}:{}", error["_tag"], error[field])
    }

    fn kind(kind: ErrorKind) -> crate::Error {
        kind.into()
    }

    #[test]
    fn invite_settings_name_the_one_refused() {
        let settings =
            |problem: SharingProblem| invite_settings_problem(&problem.into());
        assert!(matches!(
            settings(SharingProblem::InviteExpiry),
            Some(InviteSettingsProblem::Expiry)
        ));
        assert!(matches!(
            settings(SharingProblem::InviteUses),
            Some(InviteSettingsProblem::Uses)
        ));
        assert!(settings(SharingProblem::NotOwner).is_none());
    }

    #[test]
    fn a_publish_that_failed_says_how() {
        let kind_of = |error: ErrorKind| {
            publish_failure::<EnsureSharedInstanceError>(&kind(error))
                .map(|failure| tag(failure, "kind"))
        };
        assert_eq!(
            kind_of(ErrorKind::PoolDiskFull).as_deref(),
            Some("\"PublishFailed\":\"diskFull\"")
        );
        assert_eq!(
            kind_of(ErrorKind::PoolNoStorage).as_deref(),
            Some("\"PublishFailed\":\"noStorage\"")
        );
        assert_eq!(
            kind_of(ErrorKind::SharedInstanceOwnerBehind).as_deref(),
            Some("\"PublishFailed\":\"ownerBehind\"")
        );
        assert!(kind_of(ErrorKind::NotLoggedIn).is_none());
    }

    #[test]
    fn a_share_the_instance_cannot_join_says_why() {
        let reason_of = |problem: SharingProblem| {
            not_shareable::<RelinkSharedInstanceError>(&problem.into())
                .map(|failure| tag(failure, "reason"))
        };
        assert_eq!(
            reason_of(SharingProblem::Quarantined).as_deref(),
            Some("\"NotShareable\":\"quarantined\"")
        );
        assert_eq!(
            reason_of(SharingProblem::Blocked).as_deref(),
            Some("\"NotShareable\":\"blocked\"")
        );
        assert!(reason_of(SharingProblem::NotOwner).is_none());
    }

    #[test]
    fn anything_else_is_a_defect() {
        let failure = remote_failure::<WatchSharedInstanceUsersError>(
            &anyhow::anyhow!("disk exploded"),
        );
        assert!(matches!(failure, Failure::Die(_)));
    }
}
