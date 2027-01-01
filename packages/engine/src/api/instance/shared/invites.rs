const SHARED_INSTANCE_INVITE_MAX_AGE_SECONDS: i32 = 604800;
const SHARED_INSTANCE_INVITE_MAX_USES: i32 = 10;

use super::client::*;
use super::install::*;
use super::publish::*;
use super::types::*;
use super::*;
use sharing::shares::{Age, ReadShare};

rsfx::import!({ InstanceUsers } from "@amberite/contracts/backend");

#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_users(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<SharedInstanceUsers> {
    let Some(attachment) = shared_attachment(instance_id, state).await? else {
        return Ok(SharedInstanceUsers::empty());
    };

    let users = share_users(&attachment, state).await?;
    SharedInstanceUsers::of(users.as_ref())
}

/// Who the share is shared with, as far as the caller may know.
async fn share_users(
    attachment: &SharedInstanceAttachment,
    state: &Engine,
) -> crate::Result<Option<InstanceUsers>> {
    if is_unpublished(attachment) {
        return Ok(None);
    }
    let users = |read: std::sync::Arc<ReadShare>| {
        read.share.as_ref().and_then(|share| share.users.clone())
    };
    let known = users(any_share(&attachment.id, Age::Current, state).await?);
    if known.is_some() || attachment.role != SharedInstanceRole::Owner {
        return Ok(known);
    }
    // Its first push made it here, which did not say who its owner is.
    state.shares.forget(&attachment.id);
    Ok(users(any_share(&attachment.id, Age::Current, state).await?))
}

#[tracing::instrument(skip(state))]
pub async fn invite_shared_instance_users(
    state: &Engine,
    instance_id: &str,
    user_ids: Vec<String>,
) -> crate::Result<SharedInstanceUsers> {
    state
        .instance_locks
        .shared(instance_id, async {
            let attachment =
                shared_instance_for_invites(instance_id, state).await?;
            let users = if user_ids.is_empty() {
                share_users(&attachment, state).await?
            } else {
                tracing::info!(
                    instance_id,
                    shared_instance_id = %attachment.id,
                    user_count = user_ids.len(),
                    "Adding users to shared instance"
                );
                Some(
                    invite_remote_users(&attachment.id, user_ids, state)
                        .await?,
                )
            };
            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);

            SharedInstanceUsers::of(users.as_ref())
        })
        .await
}

#[tracing::instrument(skip(state, replace_invite_id))]
pub async fn create_shared_instance_invite_link(
    state: &Engine,
    instance_id: &str,
    max_age_seconds: Option<i32>,
    max_uses: Option<i32>,
    replace_invite_id: Option<String>,
) -> crate::Result<SharedInstanceInviteLink> {
    let max_age_seconds =
        max_age_seconds.unwrap_or(SHARED_INSTANCE_INVITE_MAX_AGE_SECONDS);
    let max_uses = max_uses.unwrap_or(SHARED_INSTANCE_INVITE_MAX_USES);
    if max_age_seconds <= 0
        || max_age_seconds > SHARED_INSTANCE_INVITE_MAX_AGE_SECONDS
    {
        bail!(crate::state::SharingProblem::InviteExpiry);
    }
    if max_uses <= 0 {
        bail!(crate::state::SharingProblem::InviteUses);
    }

    state
        .instance_locks
        .shared(instance_id, async {
            let attachment =
                shared_instance_for_invites(instance_id, state).await?;
            let created_at = Utc::now();
            let invite_id = create_remote_invite(
                &attachment.id,
                max_age_seconds,
                max_uses,
                replace_invite_id,
                state,
            )
            .await?;

            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);

            Ok(SharedInstanceInviteLink {
                invite_id,
                expires_at: created_at
                    + chrono::Duration::seconds(i64::from(max_age_seconds)),
                max_uses,
            })
        })
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_shared_instance_invites(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<SharedInstanceInvite>> {
    let Some(attachment) = shared_attachment(instance_id, state).await? else {
        return Ok(Vec::new());
    };
    ensure_owner(&attachment)?;

    let users = share_users(&attachment, state).await?;
    users
        .and_then(|users| users.links)
        .unwrap_or_default()
        .iter()
        .map(SharedInstanceInvite::of)
        .collect()
}

#[tracing::instrument(skip(state, invite_id))]
pub async fn revoke_shared_instance_invite(
    state: &Engine,
    instance_id: &str,
    invite_id: String,
) -> crate::Result<()> {
    state
        .instance_locks
        .shared(instance_id, async {
            let Some(attachment) =
                shared_attachment(instance_id, state).await?
            else {
                return Ok(());
            };
            ensure_owner(&attachment)?;

            delete_remote_invite(&attachment.id, &invite_id, state).await?;
            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);
            Ok(())
        })
        .await
}

#[tracing::instrument(skip(state))]
pub async fn remove_shared_instance_users(
    state: &Engine,
    instance_id: &str,
    user_ids: Vec<String>,
    has_pending_recipients: bool,
) -> crate::Result<SharedInstanceUsers> {
    state
        .instance_locks
        .shared(instance_id, async {
            let Some(attachment) =
                shared_attachment(instance_id, state).await?
            else {
                return Ok(SharedInstanceUsers::empty());
            };
            ensure_owner(&attachment)?;

            let users = share_users(&attachment, state).await?;
            let mut remaining = SharedInstanceUsers::of(users.as_ref())?;
            remaining.user_ids.retain(|id| !user_ids.contains(id));
            if !has_shared_instance_recipients(
                &remaining,
                &attachment,
                has_pending_recipients,
                state,
            )
            .await?
            {
                delete_remote_instance(&attachment.id, state).await?;
                ::instances::commands::clear_shared_instance(
                    instance_id,
                    &state.pool,
                )
                .await?;
                ::instances::changes::instance(&state.pool, instance_id);
                crate::share_changes::share(state, instance_id);
                super::history::forget_share_history(&attachment.id, state)
                    .await?;

                return Ok(SharedInstanceUsers::empty());
            }

            let users = if user_ids.is_empty() {
                users
            } else {
                Some(
                    remove_remote_users(&attachment.id, user_ids, state)
                        .await?,
                )
            };
            ::instances::changes::instance(&state.pool, instance_id);
            crate::share_changes::share(state, instance_id);

            SharedInstanceUsers::of(users.as_ref())
        })
        .await
}

#[tracing::instrument(skip(state))]
pub async fn accept_pending_shared_instance_invite(
    state: &Engine,
    shared_instance_id: &str,
) -> crate::Result<()> {
    accept_pending_remote_invite(shared_instance_id, state).await
}

#[tracing::instrument(skip(state))]
pub async fn decline_pending_shared_instance_invite(
    state: &Engine,
    shared_instance_id: &str,
) -> crate::Result<()> {
    decline_pending_remote_invite(shared_instance_id, state).await
}
