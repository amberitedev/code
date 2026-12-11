use crate::friends::state::FriendsSocket;
use crate::presence::Presence;
use crate::state::Desktop;
use contracts::rest::{UserFriend, UserStatus};

#[tracing::instrument(skip(state))]
pub async fn friends(state: &Desktop) -> engine::Result<Vec<UserFriend>> {
    let friends =
        FriendsSocket::friends(&state.api_semaphore, &state.sessions).await?;

    Ok(friends)
}

pub async fn friend_statuses(
    presence: &Presence,
) -> engine::Result<Vec<UserStatus>> {
    let statuses = presence.friends_socket.friend_statuses();

    Ok(statuses
        .into_iter()
        .map(|status| UserStatus {
            user_id: status.user_id,
            profile_name: status.profile_name,
            last_update: status.last_update,
        })
        .collect())
}

#[tracing::instrument(skip(state))]
pub async fn add_friend(state: &Desktop, user_id: &str) -> engine::Result<()> {
    FriendsSocket::add_friend(user_id, &state.api_semaphore, &state.sessions)
        .await?;

    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn remove_friend(
    state: &Desktop,
    user_id: &str,
) -> engine::Result<()> {
    FriendsSocket::remove_friend(
        user_id,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?;

    Ok(())
}
