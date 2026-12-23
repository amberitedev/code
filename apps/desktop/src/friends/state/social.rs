//! The friends list and unread notifications, kept whole for the windows to watch: fetched again
//! from the backend when the friends socket says they changed there, with each friend's presence
//! from the socket. A read that a newer read or a change of account overtook is dropped.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use engine::Sessions;
use engine::sharing::backend::Backend;
use rsfx::SubscriptionRef;

use crate::accounts::self_hosted::{backend, client};

rsfx::import!({ BackendRpcs, Notification, User, UserFriend, UserStatus } from "@amberite/contracts/backend");
rsfx::import!({ Friend, FriendPresence, Friends, FriendsConnection, Person } from "@amberite/contracts/desktop");

use backend_rpcs::{GetUsers, ListBlocks, ListFriends, ListUserNotifications};

/// The friends socket's view of the account, which `FriendsSocket` keeps.
#[derive(Clone)]
pub struct Social {
    known: Arc<Mutex<Known>>,
    /// `None` until the backend has been asked once, so a window waits instead of showing nobody.
    friends: SubscriptionRef<Option<Friends>>,
    notifications: SubscriptionRef<Vec<Notification>>,
}

/// What the backend last said, and who is online now.
struct Known {
    user_id: Option<String>,
    friends: Vec<Friend>,
    blocked: Vec<Person>,
    /// Each online friend's game, by their id.
    online: HashMap<String, Option<String>>,
    connection: FriendsConnection,
    /// Counts the reads of the friends and of the notifications begun, and each change of
    /// account. A read lands only if nothing was counted since it began.
    friend_reads: u64,
    notification_reads: u64,
}

impl Known {
    /// Nothing known of `user_id` yet. The counts go on, so a read begun before is dropped.
    fn reset(&mut self, user_id: Option<String>) {
        *self = Self {
            user_id,
            friends: Vec::new(),
            blocked: Vec::new(),
            online: HashMap::new(),
            connection: FriendsConnection::Offline,
            friend_reads: self.friend_reads + 1,
            notification_reads: self.notification_reads + 1,
        };
    }
}

impl Default for Social {
    fn default() -> Self {
        Self {
            known: Arc::new(Mutex::new(Known {
                user_id: None,
                friends: Vec::new(),
                blocked: Vec::new(),
                online: HashMap::new(),
                connection: FriendsConnection::Connecting,
                friend_reads: 0,
                notification_reads: 0,
            })),
            friends: SubscriptionRef::new(None),
            notifications: SubscriptionRef::new(Vec::new()),
        }
    }
}

impl Social {
    pub fn friends(&self) -> &SubscriptionRef<Option<Friends>> {
        &self.friends
    }

    pub fn notifications(&self) -> &SubscriptionRef<Vec<Notification>> {
        &self.notifications
    }

    /// Reads the friends and the blocked accounts again, or empties both while signed out.
    pub async fn refresh_friends(
        &self,
        sessions: &Sessions,
    ) -> engine::Result<()> {
        let Some(account) = account(sessions)? else {
            self.forget();
            return Ok(());
        };
        let read = {
            let mut known = self.lock();
            known.friend_reads += 1;
            known.friend_reads
        };
        let (rows, blocked) = tokio::try_join!(
            account.backend.call(ListFriends),
            account.backend.call(ListBlocks),
        )?;
        let others = rows
            .iter()
            .map(|row| other(row, &account.user_id).to_owned())
            .chain(blocked.iter().cloned())
            .collect::<HashSet<_>>();
        let users = if others.is_empty() {
            HashMap::new()
        } else {
            account
                .backend
                .call(GetUsers {
                    ids: others.into_iter().collect(),
                })
                .await?
                .into_iter()
                .map(|user| (user.id.clone(), user))
                .collect()
        };
        let friends = rows
            .iter()
            .filter_map(|row| {
                let user = users.get(other(row, &account.user_id))?;
                Some(Friend {
                    user_id: user.id.clone(),
                    username: user.username.clone(),
                    display_name: user.display_name.clone(),
                    avatar_url: user.avatar_url.clone(),
                    accepted: row.accepted,
                    incoming: incoming(row, &account.user_id),
                    created: row.created.clone(),
                    presence: None,
                })
            })
            .collect();
        let blocked = blocked
            .iter()
            .filter_map(|id| users.get(id).map(person))
            .collect();
        let mut known = self.lock();
        if known.friend_reads != read {
            return Ok(());
        }
        known.user_id = Some(account.user_id);
        known.friends = friends;
        known.blocked = blocked;
        self.publish(&known);
        Ok(())
    }

    /// Reads the account's unread notifications again.
    pub async fn refresh_notifications(
        &self,
        sessions: &Sessions,
    ) -> engine::Result<()> {
        let Some(account) = account(sessions)? else {
            self.notifications.set(Vec::new());
            return Ok(());
        };
        let read = {
            let mut known = self.lock();
            known.notification_reads += 1;
            known.notification_reads
        };
        let all = account
            .backend
            .call(ListUserNotifications {
                id: account.user_id,
            })
            .await?;
        // Held while setting, so a change of account cannot land between the check and the set.
        let known = self.lock();
        if known.notification_reads == read {
            self.notifications
                .set(all.into_iter().filter(|each| !each.read).collect());
        }
        Ok(())
    }

    /// Who is online, whole, as the socket sends it on connecting.
    pub fn set_online(&self, statuses: Vec<UserStatus>) {
        let mut known = self.lock();
        known.online = statuses
            .into_iter()
            .map(|status| (status.user_id, status.profile_name))
            .collect();
        self.publish(&known);
    }

    pub fn set_status(&self, status: UserStatus) {
        let mut known = self.lock();
        known.online.insert(status.user_id, status.profile_name);
        self.publish(&known);
    }

    pub fn set_offline(&self, user_id: &str) {
        let mut known = self.lock();
        known.online.remove(user_id);
        self.publish(&known);
    }

    pub fn notified(&self, notification: Notification) {
        self.notifications.update(|unread| {
            unread.retain(|each| each.id != notification.id);
            unread.insert(0, notification);
        });
    }

    pub fn read(&self, id: &str) {
        self.notifications
            .update(|unread| unread.retain(|each| each.id != id));
    }

    /// Signed out: nothing to show.
    pub fn forget(&self) {
        let mut known = self.lock();
        known.reset(None);
        self.notifications.set(Vec::new());
        self.publish(&known);
    }

    /// The socket of `user_id` is opening. What is known of another account goes.
    pub fn connecting(&self, user_id: &str) {
        let mut known = self.lock();
        if known.user_id.as_deref() != Some(user_id) {
            known.reset(Some(user_id.to_owned()));
            self.notifications.set(Vec::new());
        }
        known.connection = FriendsConnection::Connecting;
        self.publish(&known);
    }

    /// The socket opened, or closed or failed to open. The account and its lists stay as known.
    pub fn connected(&self, open: bool) {
        let mut known = self.lock();
        known.connection = if open {
            FriendsConnection::Online
        } else {
            known.online.clear();
            FriendsConnection::Offline
        };
        self.publish(&known);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Known> {
        self.known
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn publish(&self, known: &Known) {
        self.friends.set(Some(Friends {
            user_id: known.user_id.clone(),
            friends: known
                .friends
                .iter()
                .map(|friend| Friend {
                    presence: known.online.get(&friend.user_id).map(
                        |playing| FriendPresence {
                            playing: playing.clone(),
                        },
                    ),
                    ..friend.clone()
                })
                .collect(),
            blocked: known.blocked.clone(),
            connection: known.connection.clone(),
        }));
    }
}

/// The signed-in account on our backend.
pub(crate) struct Account {
    pub backend: Backend,
    pub user_id: String,
}

/// The signed-in account, or `None` while signed out or without our backend.
pub(crate) fn account(sessions: &Sessions) -> engine::Result<Option<Account>> {
    let Some(session) = backend(sessions).ok().flatten() else {
        return Ok(None);
    };
    let engine::BackendSessionKind::User { user_id } = &session.kind else {
        return Ok(None);
    };
    Ok(Some(Account {
        backend: client(&session.base_url, &session.bearer)?,
        user_id: user_id.clone(),
    }))
}

/// Whether the other account sent the request. The backend gives the recipient as `id`, as
/// Labrinth does.
fn incoming(row: &UserFriend, me: &str) -> bool {
    row.id == me
}

/// The other account of a friendship.
fn other<'a>(row: &'a UserFriend, me: &str) -> &'a str {
    if row.id == me {
        &row.friend_id
    } else {
        &row.id
    }
}

fn person(user: &User) -> Person {
    Person {
        user_id: user.id.clone(),
        username: user.username.clone(),
        display_name: user.display_name.clone(),
        avatar_url: user.avatar_url.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_incoming_for_its_recipient_only() {
        let row = UserFriend {
            id: "bob".into(),
            friend_id: "alice".into(),
            accepted: false,
            created: String::new(),
        };
        assert!(incoming(&row, "bob"));
        assert_eq!(other(&row, "bob"), "alice");
        assert!(!incoming(&row, "alice"));
        assert_eq!(other(&row, "alice"), "bob");
    }
}
