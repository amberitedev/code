//! The engine's side of the backend's share RPCs: the host's backend credential, the API
//! semaphore, the App's errors, and the shapes its commands return. A Core's key calls the twins
//! it has.

use super::install::*;
use super::*;
use crate::ErrorKind;
use crate::state::{BackendSessionKind, Sessions};
use rsfx::http::Bytes;
use rsfx::rpc::{Member, Rpc, Unary};
use rsfx::schema::Uint8Array;
use sharing::backend::{Backend, BackendCallError};
use sharing::shares::{
    Age, Caller, ReadShare, ShareBackend, Unavailable, delete_share,
};
use std::sync::Arc;

rsfx::import!({
    BackendError, ForbiddenReason, InstanceUsers, Share, ShareIcon, VersionPreview
} from "@amberite/contracts/backend");

use backend_rpcs::{
    AcceptInvite, AcceptPendingInvite, CreateInvite, CreateServerShare,
    DeclinePendingInvite, DeleteInvite, GetInvite, InviteInstanceUsers,
    RemoveInstanceUsers,
};

/// The most an uploaded icon may weigh, as the contract's `ShareIcon` says.
const MAX_ICON_BYTES: usize = 256 * 1024;

/// How long a call may take, but for uploads and pushes, which take as long as they need.
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[derive(Debug)]
pub(super) enum SharedInstanceRemoteResponse<T> {
    Available(T),
    Unavailable(SharedInstanceUnavailableReason),
}

#[derive(Clone, Debug)]
pub(super) struct ExternalFileCandidate {
    pub(super) file_name: String,
    pub(super) file_type: String,
    pub(super) source: ExternalFileSource,
}

#[derive(Clone, Debug)]
pub(super) enum ExternalFileSource {
    InstanceFile(String),
    /// A config, by its path in the instance.
    SharedFile(String),
}

/// The loader an instance installs a version with. Servers without a client loader (vanilla,
/// Paper, Purpur) are installed as Fabric so players can add client-side mods on top.
pub(super) fn instance_loader(content: &VersionContent) -> (ModLoader, String) {
    let loader = sharing::versions::loader_name(content);
    match ModLoader::from_string(&loader) {
        ModLoader::Vanilla => (ModLoader::Fabric, String::new()),
        loader => (loader, content.loader_version.clone()),
    }
}

/// Refuses a version whose removed files the App would not apply.
pub(super) fn check_removed_files(
    content: &VersionContent,
) -> crate::Result<()> {
    sharing::versions::check_removed_files(content)
        .map_err(|error| ErrorKind::InputError(error.to_string()).into())
}

/// Whose shares the engine keeps: the account's, or a Core's own.
fn account(state: &Engine) -> String {
    match state.sessions.backend().map(|session| session.kind) {
        Some(BackendSessionKind::User { user_id }) => user_id,
        Some(BackendSessionKind::CoreKey) | None => String::new(),
    }
}

/// The backend as the host's credential: the signed-in account, or a Core's key. Uploads and
/// pushes take `long` to have no overall timeout.
fn backend_with(
    sessions: &Sessions,
    long: bool,
) -> crate::Result<ShareBackend> {
    if sessions.accounts.is_none() {
        return Err(anyhow::anyhow!(
            "Amberite shared clients service is not configured"
        )
        .context(ErrorKind::SharedInstancesApiError));
    }
    let session = sessions.backend().ok_or(ErrorKind::NotLoggedIn)?;
    let backend = Backend::new(
        session.base_url.as_str(),
        Some(&session.bearer),
        &crate::launcher_user_agent(),
    )
    .map_err(backend_error)?;
    Ok(ShareBackend {
        backend: if long {
            backend
        } else {
            backend.timeout(TIMEOUT)
        },
        caller: match session.kind {
            BackendSessionKind::User { .. } => Caller::Account,
            BackendSessionKind::CoreKey => Caller::Core,
        },
    })
}

/// The share RPCs as the host's backend credential.
pub(crate) fn share_backend(
    sessions: &Sessions,
) -> crate::Result<ShareBackend> {
    backend_with(sessions, false)
}

/// The share RPCs as the host's backend credential, without an overall timeout, for a push.
pub(super) fn push_backend(sessions: &Sessions) -> crate::Result<ShareBackend> {
    backend_with(sessions, true)
}

/// The App's error for a failed call. An unreachable or failing backend is
/// `SharedInstancesApiError`; a refusal keeps the backend's message.
pub(super) fn backend_error(error: BackendCallError) -> crate::Error {
    if let Some(reason) = Unavailable::of(&error) {
        return ErrorKind::SharedInstanceUnavailable(unavailable_reason(
            reason,
        ))
        .into();
    }
    let refused = error.refused().is_some();
    let error = anyhow::Error::new(error);
    if refused {
        error
    } else {
        error.context(ErrorKind::SharedInstancesApiError)
    }
}

pub(super) fn unavailable_reason(
    reason: Unavailable,
) -> SharedInstanceUnavailableReason {
    match reason {
        Unavailable::Deleted => SharedInstanceUnavailableReason::Deleted,
        Unavailable::AccessRevoked => {
            SharedInstanceUnavailableReason::AccessRevoked
        }
    }
}

/// One call while holding the API semaphore.
async fn send<R>(
    state: &Engine,
    backend: &Backend,
    payload: R,
) -> crate::Result<Result<R::Success, BackendCallError>>
where
    R: Rpc<Kind = Unary> + Member<BackendRpcs>,
{
    let _permit = state.api_semaphore.0.acquire().await?;
    Ok(backend.call(payload).await)
}

/// One call as the signed-in account.
async fn call<R>(state: &Engine, payload: R) -> crate::Result<R::Success>
where
    R: Rpc<Kind = Unary> + Member<BackendRpcs>,
{
    let backend = share_backend(&state.sessions)?;
    send(state, &backend.backend, payload)
        .await?
        .map_err(backend_error)
}

/// A call on a share, telling an unavailable share apart. A revoked member without a session
/// means the account signed out.
async fn call_share<T>(
    state: &Engine,
    result: Result<T, BackendCallError>,
) -> crate::Result<SharedInstanceRemoteResponse<T>> {
    match result {
        Ok(value) => Ok(SharedInstanceRemoteResponse::Available(value)),
        Err(error) => match Unavailable::of(&error) {
            Some(reason) => {
                if reason == Unavailable::AccessRevoked
                    && !active_amberite_session_is_configured(state).await?
                {
                    bail!(ErrorKind::NotLoggedIn);
                }
                Ok(SharedInstanceRemoteResponse::Unavailable(
                    unavailable_reason(reason),
                ))
            }
            None => Err(backend_error(error)),
        },
    }
}

/// The share as last read, which `age` says is current enough, or as the backend has it now. A
/// quarantined one is available too.
async fn read_any_share(
    shared_instance_id: &str,
    age: Age,
    state: &Engine,
) -> crate::Result<SharedInstanceRemoteResponse<Arc<ReadShare>>> {
    let shares = share_backend(&state.sessions)?;
    let result = {
        let _permit = state.api_semaphore.0.acquire().await?;
        state
            .shares
            .read(&shares, &account(state), shared_instance_id, age)
            .await
    };
    call_share(state, result).await
}

/// The share, quarantined or not, failing when the backend does not give it.
pub(super) async fn any_share(
    shared_instance_id: &str,
    age: Age,
    state: &Engine,
) -> crate::Result<Arc<ReadShare>> {
    match read_any_share(shared_instance_id, age, state).await? {
        SharedInstanceRemoteResponse::Available(read) => Ok(read),
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            Err(shared_instance_unavailable_error(reason))
        }
    }
}

/// The share, unavailable while it is quarantined, as current as `age` says.
pub(super) async fn read_share(
    shared_instance_id: &str,
    age: Age,
    state: &Engine,
) -> crate::Result<SharedInstanceRemoteResponse<Arc<ReadShare>>> {
    Ok(
        match read_any_share(shared_instance_id, age, state).await? {
            SharedInstanceRemoteResponse::Available(read)
                if read
                    .share
                    .as_ref()
                    .is_some_and(|share| share.quarantine) =>
            {
                SharedInstanceRemoteResponse::Unavailable(
                    SharedInstanceUnavailableReason::Quarantined,
                )
            }
            response => response,
        },
    )
}

/// [`read_share`] for an instance of someone in the share: a new invite to it is not access.
pub(super) async fn read_joined_share(
    shared_instance_id: &str,
    age: Age,
    state: &Engine,
) -> crate::Result<SharedInstanceRemoteResponse<Arc<ReadShare>>> {
    Ok(match read_share(shared_instance_id, age, state).await? {
        SharedInstanceRemoteResponse::Available(read)
            if read.share.as_ref().is_some_and(|share| !share.joined) =>
        {
            SharedInstanceRemoteResponse::Unavailable(
                SharedInstanceUnavailableReason::AccessRevoked,
            )
        }
        response => response,
    })
}

/// [`read_share`], failing when the share is unavailable.
pub(super) async fn available_share(
    shared_instance_id: &str,
    age: Age,
    state: &Engine,
) -> crate::Result<Arc<ReadShare>> {
    match read_share(shared_instance_id, age, state).await? {
        SharedInstanceRemoteResponse::Available(read) => Ok(read),
        SharedInstanceRemoteResponse::Unavailable(reason) => {
            Err(shared_instance_unavailable_error(reason))
        }
    }
}

/// The share's latest version. A share without one is as good as deleted.
pub(super) fn latest_version(
    read: &ReadShare,
) -> crate::Result<&SharedVersion> {
    read.version.as_ref().ok_or_else(|| {
        shared_instance_unavailable_error(
            SharedInstanceUnavailableReason::Deleted,
        )
    })
}

/// The share as last read, for what need not be current.
pub(super) async fn held_share(
    shared_instance_id: &str,
    state: &Engine,
) -> Option<Arc<ReadShare>> {
    state.shares.peek(&account(state), shared_instance_id).await
}

/// The id of a new share of instance `instance_id`. The account's is made by its first push; a
/// Core's key asks for its owner's share of server `instance_id`, which players may be invited to
/// before it has a version.
pub(super) async fn new_share_id(
    name: String,
    instance_id: &str,
    state: &Engine,
) -> crate::Result<String> {
    let shares = share_backend(&state.sessions)?;
    match shares.caller {
        Caller::Account => Ok(uuid::Uuid::new_v4().to_string()),
        Caller::Core => {
            let server_id = instance_id.to_owned();
            let create = CreateServerShare { name, server_id };
            Ok(send(state, &shares.backend, create)
                .await?
                .map_err(backend_error)?
                .id)
        }
    }
}

pub(super) async fn delete_remote_instance(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let shares = share_backend(&state.sessions)?;
    let _permit = state.api_semaphore.0.acquire().await?;
    delete_share(&shares, shared_instance_id)
        .await
        .map_err(backend_error)?;
    state.shares.forget(shared_instance_id);
    Ok(())
}

/// An instance's icon as its share has it. An icon editor icon goes up as its settings alone,
/// which members draw themselves. `None` for an image no share takes.
pub(super) async fn share_icon(
    icon_path: Option<&str>,
    icon_config: Option<&IconConfig>,
) -> crate::Result<Option<ShareIcon>> {
    Ok(match (icon_config, icon_path) {
        (Some(config), _) => Some(ShareIcon::Generated {
            config: config.clone(),
        }),
        (None, Some(icon_path)) => {
            let image = crate::util::io::read(icon_path).await?;
            if image.len() > MAX_ICON_BYTES {
                tracing::warn!(icon_path, "The icon is too big to share");
                return Ok(None);
            }
            Some(ShareIcon::Image {
                image: Uint8Array(image),
            })
        }
        (None, None) => Some(ShareIcon::None {}),
    })
}

/// Records what the backend now has of the share's name and icon. An image's URL is the
/// backend's to say, so it stays empty until the next read.
pub(super) fn set_details(
    share: &mut Share,
    name: Option<&str>,
    icon: Option<&ShareIcon>,
) {
    if let Some(name) = name {
        name.clone_into(&mut share.name);
    }
    if let Some(icon) = icon {
        (share.icon, share.icon_config) = match icon {
            ShareIcon::Image { .. } => (Some(String::new()), None),
            ShareIcon::Generated { config } => (None, Some(config.clone())),
            ShareIcon::None {} => (None, None),
        };
    }
}

/// Renames the share and changes its icon, as far as each is given.
pub(super) async fn update_remote_instance(
    shared_instance_id: &str,
    name: Option<String>,
    icon: Option<ShareIcon>,
    state: &Engine,
) -> crate::Result<()> {
    if name.is_none() && icon.is_none() {
        return Ok(());
    }
    let shares = backend_with(
        &state.sessions,
        matches!(icon, Some(ShareIcon::Image { .. })),
    )?;
    {
        let _permit = state.api_semaphore.0.acquire().await?;
        shares
            .update(shared_instance_id, name.clone(), icon.clone())
            .await
            .map_err(backend_error)?;
    }
    keep(shared_instance_id, state, |read| {
        if let Some(share) = &mut read.share {
            set_details(share, name.as_deref(), icon.as_ref());
        }
    })
    .await;
    Ok(())
}

/// Changes the share the engine holds as a call that just succeeded did.
pub(super) async fn keep(
    shared_instance_id: &str,
    state: &Engine,
    change: impl FnOnce(&mut ReadShare),
) {
    state
        .shares
        .keep(&account(state), shared_instance_id, change)
        .await;
}

async fn keep_users(
    shared_instance_id: &str,
    users: InstanceUsers,
    state: &Engine,
) {
    keep(shared_instance_id, state, |read| {
        if let Some(share) = &mut read.share {
            share.users = Some(users);
        }
    })
    .await;
}

/// Takes `read` as the share, which the engine made or joined just now.
pub(super) async fn hold(
    shared_instance_id: &str,
    read: ReadShare,
    state: &Engine,
) {
    state
        .shares
        .put(&account(state), shared_instance_id, read)
        .await;
}

pub(super) async fn invite_remote_users(
    shared_instance_id: &str,
    user_ids: Vec<String>,
    state: &Engine,
) -> crate::Result<InstanceUsers> {
    let id = shared_instance_id.to_owned();
    let invited = call(state, InviteInstanceUsers { id, user_ids }).await?;
    keep_users(shared_instance_id, invited.users.clone(), state).await;
    if !invited.failed.is_empty() {
        bail!(ErrorKind::InputError(format!(
            "{} of the invited accounts do not allow sharing invitations in their privacy settings",
            invited.failed.len()
        )));
    }
    Ok(invited.users)
}

/// Removes `user_ids`, and answers who is left.
pub(super) async fn remove_remote_users(
    shared_instance_id: &str,
    user_ids: Vec<String>,
    state: &Engine,
) -> crate::Result<InstanceUsers> {
    let id = shared_instance_id.to_owned();
    let left = call(state, RemoveInstanceUsers { id, user_ids })
        .await?
        .context("the backend did not say who is left in the share")?;
    keep_users(shared_instance_id, left.clone(), state).await;
    Ok(left)
}

/// Takes `user_id`, the caller, off the share. A share that is gone, or that they were removed
/// from, is left already.
pub(super) async fn leave_remote_share(
    shared_instance_id: &str,
    user_id: String,
    state: &Engine,
) -> crate::Result<()> {
    let shares = share_backend(&state.sessions)?;
    let leave = RemoveInstanceUsers {
        id: shared_instance_id.to_owned(),
        user_ids: vec![user_id],
    };
    let left = send(state, &shares.backend, leave).await?;
    state.shares.forget(shared_instance_id);
    match left {
        Err(error)
            if Unavailable::of(&error).is_none()
                && !matches!(
                    error.refused(),
                    Some(BackendError::Forbidden(forbidden))
                        if forbidden.reason == ForbiddenReason::AccessRevoked
                ) =>
        {
            Err(backend_error(error))
        }
        _ => Ok(()),
    }
}

/// Joins a share with `accept`, which answers the share and its latest version, so installing it
/// reads nothing more. Joining a share one already has is done.
async fn join<R>(
    shared_instance_id: &str,
    accept: R,
    state: &Engine,
) -> crate::Result<()>
where
    R: Rpc<Kind = Unary, Success = Share> + Member<BackendRpcs>,
{
    let shares = share_backend(&state.sessions)?;
    let answer = {
        let _permit = state.api_semaphore.0.acquire().await?;
        shares.backend.exchange(accept, None).await
    };
    let read = answer
        .and_then(|(share, manifest)| {
            ReadShare::of(share, manifest.as_ref(), None)
        })
        .map_err(backend_error)?;
    if read.share.as_ref().is_some_and(|share| share.quarantine) {
        return Err(shared_instance_unavailable_error(
            SharedInstanceUnavailableReason::Quarantined,
        ));
    }
    hold(shared_instance_id, read, state).await;
    Ok(())
}

/// Accepts the caller's pending invite.
pub(super) async fn accept_pending_remote_invite(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let id = shared_instance_id.to_owned();
    join(shared_instance_id, AcceptPendingInvite { id }, state).await
}

/// Joins the share through an invite link.
pub(super) async fn accept_shared_instance_invite(
    shared_instance_id: &str,
    invite: &str,
    state: &Engine,
) -> crate::Result<()> {
    let accept = AcceptInvite {
        id: shared_instance_id.to_owned(),
        invite_id: invite.to_owned(),
    };
    join(shared_instance_id, accept, state).await
}

/// Makes an invite link, in place of `replaces` when given, and answers its id.
pub(super) async fn create_remote_invite(
    shared_instance_id: &str,
    max_age_seconds: i32,
    max_uses: i32,
    replaces: Option<String>,
    state: &Engine,
) -> crate::Result<String> {
    let invite = CreateInvite {
        id: shared_instance_id.to_owned(),
        max_age: Some(max_age_seconds.max(0) as u32),
        max_uses: Some(max_uses.max(0) as u32),
        replaces,
    };
    let created = call(state, invite).await?;
    keep_users(shared_instance_id, created.users, state).await;
    Ok(created.id)
}

pub(super) async fn delete_remote_invite(
    shared_instance_id: &str,
    invite: &str,
    state: &Engine,
) -> crate::Result<()> {
    let delete = DeleteInvite {
        id: shared_instance_id.to_owned(),
        invite_id: invite.to_owned(),
    };
    let users = call(state, delete).await?;
    keep_users(shared_instance_id, users, state).await;
    Ok(())
}

/// An invite, with what its share's latest version holds.
pub(super) struct PreviewedInvite {
    pub(super) invite: Invite,
    pub(super) preview: Option<VersionPreview>,
}

/// An invite's preview, which anyone may read, signed in or not.
pub(super) async fn get_shared_instance_invite_info(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<PreviewedInvite> {
    let (invite, preview) = invite_preview(invite_id, state)
        .await?
        .map_err(backend_error)?;
    let preview = preview
        .map(|preview| {
            let preview = serde_json::from_slice(&preview)?;
            rsfx::schema::decode::<VersionPreview>(preview)
                .map_err(|error| anyhow::anyhow!("{error}"))
        })
        .transpose()
        .context("the shared version is broken")?;
    Ok(PreviewedInvite { invite, preview })
}

/// An invite's preview, or `None` when no usable invite has this ID.
pub(super) async fn find_shared_instance_invite_info(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<Option<Invite>> {
    match invite_preview(invite_id, state).await? {
        Ok((invite, _)) => Ok(Some(invite)),
        Err(error) if Unavailable::of(&error) == Some(Unavailable::Deleted) => {
            Ok(None)
        }
        Err(error) => Err(backend_error(error)),
    }
}

async fn invite_preview(
    invite_id: &str,
    state: &Engine,
) -> crate::Result<Result<(Invite, Option<Bytes>), BackendCallError>> {
    let base_url = state
        .sessions
        .accounts
        .as_ref()
        .map(|accounts| &accounts.api)
        .context("Amberite shared clients service is not configured")?;
    let backend =
        Backend::new(base_url.as_str(), None, &crate::launcher_user_agent())
            .map_err(backend_error)?
            .timeout(TIMEOUT);
    let preview = GetInvite {
        id: invite_id.to_owned(),
    };
    let _permit = state.api_semaphore.0.acquire().await?;
    Ok(backend.exchange(preview, None).await)
}

pub(super) async fn decline_pending_remote_invite(
    shared_instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let id = shared_instance_id.to_owned();
    call(state, DeclinePendingInvite { id }).await
}

pub(super) async fn active_amberite_session_is_configured(
    state: &Engine,
) -> crate::Result<bool> {
    Ok(state.sessions.backend().is_some())
}
