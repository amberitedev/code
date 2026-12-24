//! `DesktopRpcs`' friends and notifications, over the backend as the signed-in account.

use std::sync::Arc;

use engine::Sessions;
use engine::sharing::backend::BackendCallError;
use futures::StreamExt as _;
use rsfx::rpc::{Failure, RpcServerBuilder};
use rsfx::schema::{self, Json};

use crate::engine_handle::EngineHandle;
use crate::presence::Presence;
use crate::state::Desktop;

use super::state::account;

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
rsfx::import!({ BackendRefused, NotSignedIn, SharingUnavailable } from "@amberite/contracts/engine");

use crate::DesktopRpcs;
use crate::desktop_rpcs::{
    AddFriend, BlockUser, DeclineShareInvite, ReadNotification, RefreshAccount,
    RemoveFriend, UnblockUser, WatchAccount, WatchFriends, WatchNotifications,
};

pub fn handlers(
    builder: RpcServerBuilder<DesktopRpcs>,
    startup: EngineHandle,
    presence: Arc<Presence>,
) -> RpcServerBuilder<DesktopRpcs> {
    let startup = move || startup.clone();
    let social = {
        let presence = Arc::clone(&presence);
        move || presence.friends_socket.social().clone()
    };
    builder
        .handle_stream({
            let social = social.clone();
            move |_: WatchAccount, _| {
                social()
                    .account()
                    .changes()
                    .filter_map(|account| std::future::ready(account.map(Ok)))
            }
        })
        .handle({
            let (startup, presence) = (startup.clone(), Arc::clone(&presence));
            move |_: RefreshAccount, _| {
                let (startup, presence) = (startup(), Arc::clone(&presence));
                async move {
                    let desktop = ready(startup).await?;
                    changed(&presence, &desktop).await
                }
            }
        })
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
            let (startup, presence) = (startup.clone(), Arc::clone(&presence));
            move |AddFriend { user }, _| {
                let (startup, presence) = (startup(), Arc::clone(&presence));
                async move {
                    let desktop = ready(startup).await?;
                    call(
                        &desktop.sessions,
                        backend_rpcs::AddFriend { id: user },
                    )
                    .await?;
                    changed(&presence, &desktop).await
                }
            }
        })
        .handle({
            let (startup, presence) = (startup.clone(), Arc::clone(&presence));
            move |RemoveFriend { user_id }, _| {
                let (startup, presence) = (startup(), Arc::clone(&presence));
                async move {
                    let desktop = ready(startup).await?;
                    call(
                        &desktop.sessions,
                        backend_rpcs::RemoveFriend { id: user_id },
                    )
                    .await?;
                    changed(&presence, &desktop).await
                }
            }
        })
        .handle({
            let (startup, presence) = (startup.clone(), Arc::clone(&presence));
            move |BlockUser { user_id }, _| {
                let (startup, presence) = (startup(), Arc::clone(&presence));
                async move {
                    let desktop = ready(startup).await?;
                    call(
                        &desktop.sessions,
                        backend_rpcs::BlockUser { id: user_id },
                    )
                    .await?;
                    changed(&presence, &desktop).await
                }
            }
        })
        .handle({
            let (startup, presence) = (startup.clone(), Arc::clone(&presence));
            move |UnblockUser { user_id }, _| {
                let (startup, presence) = (startup(), Arc::clone(&presence));
                async move {
                    let desktop = ready(startup).await?;
                    call(
                        &desktop.sessions,
                        backend_rpcs::UnblockUser { id: user_id },
                    )
                    .await?;
                    changed(&presence, &desktop).await
                }
            }
        })
        .handle({
            let (startup, social) = (startup.clone(), social.clone());
            move |DeclineShareInvite { shared_instance_id }, _| {
                let (startup, social) = (startup(), social());
                async move {
                    let desktop = ready(startup).await?;
                    let answered = shared_instance_id.clone();
                    call(
                        &desktop.sessions,
                        backend_rpcs::DeclinePendingInvite {
                            id: shared_instance_id,
                        },
                    )
                    .await?;
                    social.answered(&answered);
                    Ok(())
                }
            }
        })
        .handle(move |ReadNotification { id }, _| {
            let (startup, social) = (startup(), social());
            async move {
                let desktop = ready(startup).await?;
                call(
                    &desktop.sessions,
                    backend_rpcs::ReadNotification { id: id.clone() },
                )
                .await?;
                social.read(&id);
                Ok(())
            }
        })
}

/// The App's engine, once it has started.
async fn ready<E>(startup: EngineHandle) -> Result<Desktop, Failure<E>> {
    startup
        .ready()
        .await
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

/// After a change this App made to its account: the backend sends it on the socket, so only a
/// closed socket has anything to do, which is to open.
async fn changed<E: SocialError>(
    presence: &Presence,
    desktop: &Desktop,
) -> Result<(), Failure<E>> {
    let socket = &presence.friends_socket;
    socket.connect(desktop).await.map_err(unavailable)
}

fn unavailable<E: SocialError>(error: impl std::fmt::Display) -> Failure<E> {
    Failure::Fail(
        SharingUnavailable {
            cause: Json(format!("{error:#}").into()),
        }
        .into(),
    )
}
