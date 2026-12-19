//! `DesktopRpcs`' friends and notifications, over the backend as the signed-in account.

use std::sync::Arc;

use engine::Sessions;
use engine::sharing::backend::BackendCallError;
use futures::StreamExt as _;
use rsfx::rpc::{Failure, RpcServerBuilder};
use rsfx::schema::{self, Json};

use crate::engine_handle::EngineHandle;
use crate::presence::Presence;

use super::state::account;

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
rsfx::import!({ DesktopRpcs } from "@amberite/contracts/desktop");
rsfx::import!({ BackendRefused, NotSignedIn, SharingUnavailable } from "@amberite/contracts/engine");

use desktop_rpcs::{
    AddFriend, BlockUser, DeclineShareInvite, ReadNotification, RemoveFriend,
    UnblockUser, WatchFriends, WatchNotifications,
};

pub fn handlers(
    builder: RpcServerBuilder<DesktopRpcs>,
    startup: EngineHandle,
    presence: Arc<Presence>,
) -> RpcServerBuilder<DesktopRpcs> {
    let sessions = move || startup.clone();
    let social = {
        let presence = Arc::clone(&presence);
        move || presence.friends_socket.social().clone()
    };
    builder
        .handle_stream({
            let social = social.clone();
            move |_: WatchFriends, _| {
                social()
                    .friends()
                    .changes()
                    .filter_map(|friends| std::future::ready(friends.map(Ok)))
            }
        })
        .handle_stream({
            let social = social.clone();
            move |_: WatchNotifications, _| {
                social().notifications().changes().map(Ok)
            }
        })
        .handle({
            let (sessions, presence) =
                (sessions.clone(), Arc::clone(&presence));
            move |AddFriend { user }, _| {
                let (sessions, presence) = (sessions(), Arc::clone(&presence));
                async move {
                    let sessions = ready(sessions).await?;
                    call(&sessions, backend_rpcs::AddFriend { id: user })
                        .await?;
                    changed(&presence, &sessions).await
                }
            }
        })
        .handle({
            let (sessions, presence) =
                (sessions.clone(), Arc::clone(&presence));
            move |RemoveFriend { user_id }, _| {
                let (sessions, presence) = (sessions(), Arc::clone(&presence));
                async move {
                    let sessions = ready(sessions).await?;
                    call(&sessions, backend_rpcs::RemoveFriend { id: user_id })
                        .await?;
                    changed(&presence, &sessions).await
                }
            }
        })
        .handle({
            let (sessions, presence) =
                (sessions.clone(), Arc::clone(&presence));
            move |BlockUser { user_id }, _| {
                let (sessions, presence) = (sessions(), Arc::clone(&presence));
                async move {
                    let sessions = ready(sessions).await?;
                    call(&sessions, backend_rpcs::BlockUser { id: user_id })
                        .await?;
                    changed(&presence, &sessions).await
                }
            }
        })
        .handle({
            let (sessions, presence) =
                (sessions.clone(), Arc::clone(&presence));
            move |UnblockUser { user_id }, _| {
                let (sessions, presence) = (sessions(), Arc::clone(&presence));
                async move {
                    let sessions = ready(sessions).await?;
                    call(&sessions, backend_rpcs::UnblockUser { id: user_id })
                        .await?;
                    changed(&presence, &sessions).await
                }
            }
        })
        .handle({
            let (sessions, social) = (sessions.clone(), social.clone());
            move |DeclineShareInvite { shared_instance_id }, _| {
                let (sessions, social) = (sessions(), social());
                async move {
                    let sessions = ready(sessions).await?;
                    call(
                        &sessions,
                        backend_rpcs::DeclinePendingInvite {
                            id: shared_instance_id,
                        },
                    )
                    .await?;
                    if let Err(error) =
                        social.refresh_notifications(&sessions).await
                    {
                        tracing::warn!(
                            "Could not read the notifications: {error:#}"
                        );
                    }
                    Ok(())
                }
            }
        })
        .handle(move |ReadNotification { id }, _| {
            let (sessions, social) = (sessions(), social());
            async move {
                let sessions = ready(sessions).await?;
                call(
                    &sessions,
                    backend_rpcs::ReadNotification { id: id.clone() },
                )
                .await?;
                social.read(&id);
                Ok(())
            }
        })
}

/// The signed-in sessions, once the engine has started.
async fn ready<E>(startup: EngineHandle) -> Result<Sessions, Failure<E>> {
    startup
        .ready()
        .await
        .map(|desktop| desktop.sessions.clone())
        .map_err(|error| Failure::die(error.description))
}

/// What every call here fails with.
trait SocialError:
    From<NotSignedIn> + From<SharingUnavailable> + From<BackendRefused>
{
}

impl<E> SocialError for E where
    E: From<NotSignedIn> + From<SharingUnavailable> + From<BackendRefused>
{
}

/// One call to the backend as the signed-in account.
async fn call<R, E: SocialError>(
    sessions: &Sessions,
    payload: R,
) -> Result<R::Success, Failure<E>>
where
    R: rsfx::rpc::Rpc<Kind = rsfx::rpc::Unary> + rsfx::rpc::Member<BackendRpcs>,
{
    let Some(account) = account(sessions).map_err(unavailable)? else {
        return Err(Failure::Fail(NotSignedIn {}.into()));
    };
    account
        .backend
        .call(payload)
        .await
        .map_err(|error| match error {
            BackendCallError::Refused(refused) => {
                match schema::encode(&refused).and_then(schema::decode) {
                    Ok(error) => Failure::Fail(BackendRefused { error }.into()),
                    Err(problem) => Failure::die(problem.to_string()),
                }
            }
            other => unavailable(other),
        })
}

/// After a change this App made to its friends: the backend's `FriendsChanged` on the socket
/// reads them again, so only a closed socket reads them here.
async fn changed<E: SocialError>(
    presence: &Presence,
    sessions: &Sessions,
) -> Result<(), Failure<E>> {
    if presence.friends_socket.is_connected().await {
        return Ok(());
    }
    let social = presence.friends_socket.social();
    social.refresh_friends(sessions).await.map_err(unavailable)
}

fn unavailable<E: SocialError>(error: impl std::fmt::Display) -> Failure<E> {
    Failure::Fail(
        SharingUnavailable {
            cause: Json(format!("{error:#}").into()),
        }
        .into(),
    )
}
