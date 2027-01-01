//! The signed-in account as the windows watch it: its profile, preferences, Cores, shares, friends
//! and unread notifications, with each friend's presence. The main socket sends all of it on
//! connecting and then each change, so nothing here asks the backend, but [`LiveAccount::refresh`]
//! when the socket does not open.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use engine::Sessions;
use engine::share_changes::ShareChange;
use rsfx::SubscriptionRef;
use sharing::backend::{Backend, BackendCallError};

use crate::accounts::self_hosted::{backend, client};

rsfx::import!({
    Account as WholeAccount, AccountChange, BackendRpcs, Friendship, Notification, SearchUser, ShareList, SharedInstanceSummary, UserStatus
} from "@amberite/contracts/backend");
rsfx::import!({
    AccountState, Friend, FriendPresence, Friends, FriendsConnection, Person
} from "@amberite/contracts/desktop");

use backend_rpcs::GetAccount;

/// The main socket's view of the account, which `MainSocket` keeps.
#[derive(Clone)]
pub struct LiveAccount {
    known: Arc<Mutex<Known>>,
    /// `None` until the backend was asked once, so a window waits instead of showing nobody.
    account: SubscriptionRef<Option<AccountState>>,
    friends: SubscriptionRef<Option<Friends>>,
    notifications: SubscriptionRef<Vec<Notification>>,
}

/// What the backend last said, and who is online now.
struct Known {
    user_id: Option<String>,
    account: Option<WholeAccount>,
    /// Each online friend's game, by their id.
    online: HashMap<String, Option<String>>,
    connection: FriendsConnection,
}

impl Default for LiveAccount {
    fn default() -> Self {
        Self {
            known: Arc::new(Mutex::new(Known {
                user_id: None,
                account: None,
                online: HashMap::new(),
                connection: FriendsConnection::Connecting,
            })),
            account: SubscriptionRef::new(None),
            friends: SubscriptionRef::new(None),
            notifications: SubscriptionRef::new(Vec::new()),
        }
    }
}

impl LiveAccount {
    pub fn account(&self) -> &SubscriptionRef<Option<AccountState>> {
        &self.account
    }

    pub fn friends(&self) -> &SubscriptionRef<Option<Friends>> {
        &self.friends
    }

    pub fn notifications(&self) -> &SubscriptionRef<Vec<Notification>> {
        &self.notifications
    }

    /// Asks the backend for the account, for when the socket does not open. Also answers how the
    /// backend failed, which can be that the session ended.
    pub async fn refresh(
        &self,
        sessions: &Sessions,
    ) -> engine::Result<Result<(), BackendCallError>> {
        let Some(account) = account(sessions)? else {
            return Ok(Ok(()));
        };
        let whole = match account.backend.call(GetAccount).await {
            Ok(whole) => whole,
            Err(error) => return Ok(Err(error)),
        };
        let mut known = self.lock();
        if known.user_id.as_ref() == Some(&account.user_id) {
            known.account = Some(whole);
            self.publish(&known);
        }
        Ok(Ok(()))
    }

    /// What changed of the account, all of it on connecting. Answers the shares it shows
    /// differently than before, for their pages: no message of their own may have come.
    pub fn changed(
        &self,
        changed: AccountChange,
    ) -> Vec<(String, ShareChange)> {
        let mut known = self.lock();
        let mut told = Vec::new();
        match &mut known.account {
            Some(account) => {
                for share in changed.shares.iter().flatten() {
                    let before =
                        account.shares.iter().find(|old| old.id == share.id);
                    if let Some(before) = before
                        && before != share
                    {
                        let list = if before.version == share.version {
                            ShareList::Users
                        } else {
                            ShareList::Versions
                        };
                        let change =
                            ShareChange::of(&list, Some(share.clone()));
                        told.push((share.id.clone(), change));
                    }
                }
                if let Some(shares) = &changed.shares {
                    let gone = account.shares.iter().filter(|old| {
                        !shares.iter().any(|share| share.id == old.id)
                    });
                    told.extend(
                        gone.map(|old| (old.id.clone(), ShareChange::Other)),
                    );
                }
                macro_rules! take {
                    ($($part:ident),+) => {
                        $(if let Some(part) = changed.$part {
                            account.$part = part;
                        })+
                    };
                }
                take!(
                    user,
                    minecraft_accounts,
                    preferences,
                    friends,
                    blocked,
                    notifications,
                    cores,
                    shares
                );
            }
            None => {
                let AccountChange {
                    user: Some(user),
                    minecraft_accounts: Some(minecraft_accounts),
                    preferences: Some(preferences),
                    friends: Some(friends),
                    blocked: Some(blocked),
                    notifications: Some(notifications),
                    cores: Some(cores),
                    shares: Some(shares),
                } = changed
                else {
                    tracing::warn!("A change to an account that is not known");
                    return told;
                };
                known.account = Some(WholeAccount {
                    user,
                    minecraft_accounts,
                    preferences,
                    friends,
                    blocked,
                    notifications,
                    cores,
                    shares,
                });
            }
        }
        self.publish(&known);
        told
    }

    /// How the account's list of shares shows `share_id` now, `None` once it left the list.
    pub fn share_changed(
        &self,
        share_id: &str,
        summary: Option<SharedInstanceSummary>,
    ) {
        let mut known = self.lock();
        let Some(account) = &mut known.account else {
            return;
        };
        let at = account.shares.iter().position(|share| share.id == share_id);
        match (at, summary) {
            (Some(at), Some(summary)) => account.shares[at] = summary,
            (Some(at), None) => {
                account.shares.remove(at);
            }
            (None, Some(summary)) => account.shares.push(summary),
            (None, None) => return,
        }
        self.publish(&known);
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
        self.notifications_with(|unread| {
            unread.retain(|each| each.id != notification.id);
            unread.insert(0, notification);
        });
    }

    pub fn read(&self, id: &str) {
        self.notifications_with(|unread| unread.retain(|each| each.id != id));
    }

    /// The owner's invite to this share was answered.
    pub fn answered(&self, shared_instance_id: &str) {
        self.notifications_with(|unread| {
            unread.retain(|each| {
                each.body
                    .rest
                    .get("shared_instance_id")
                    .and_then(|id| id.as_str())
                    != Some(shared_instance_id)
            });
        });
    }

    fn notifications_with(&self, change: impl FnOnce(&mut Vec<Notification>)) {
        let mut known = self.lock();
        if let Some(account) = &mut known.account {
            change(&mut account.notifications);
            self.publish(&known);
        }
    }

    /// Signed out: nothing to show.
    pub fn forget(&self) {
        let mut known = self.lock();
        known.user_id = None;
        known.account = None;
        known.online.clear();
        known.connection = FriendsConnection::Offline;
        self.publish(&known);
    }

    /// The socket of `user_id` is opening. What is known of another account goes.
    pub fn connecting(&self, user_id: &str) {
        let mut known = self.lock();
        if known.user_id.as_deref() != Some(user_id) {
            known.user_id = Some(user_id.to_owned());
            known.account = None;
            known.online.clear();
        }
        known.connection = FriendsConnection::Connecting;
        self.publish(&known);
    }

    /// The socket was lost and opens again within seconds. Who is online stays as known until then.
    pub fn lost(&self) {
        let mut known = self.lock();
        known.connection = FriendsConnection::Connecting;
        self.publish(&known);
    }

    /// The socket opened, or closed or failed to open. The account stays as known.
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

    /// Shows the windows what is known. Called with it held, so two changes land in order.
    fn publish(&self, known: &Known) {
        let account = known.account.as_ref();
        let state = match (&known.user_id, account) {
            (None, _) => Some(AccountState::SignedOut {}),
            (Some(_), Some(account)) => Some(AccountState::Known {
                user: account.user.clone(),
                minecraft_accounts: account.minecraft_accounts.clone(),
                preferences: account.preferences.clone(),
                cores: account.cores.clone(),
                shares: account.shares.clone(),
            }),
            // Still waiting for its first answer.
            (Some(_), None)
                if known.connection != FriendsConnection::Offline =>
            {
                None
            }
            (Some(user_id), None) => Some(AccountState::Unreachable {
                user_id: user_id.clone(),
            }),
        };
        if self.account.get() != state {
            self.account.set(state);
        }
        let notifications = account
            .map(|account| account.notifications.clone())
            .unwrap_or_default();
        if self.notifications.get() != notifications {
            self.notifications.set(notifications);
        }
        let friends = Some(Friends {
            user_id: known.user_id.clone(),
            friends: account.map_or_else(Vec::new, |account| {
                account
                    .friends
                    .iter()
                    .map(|friendship| friend(friendship, &known.online))
                    .collect()
            }),
            blocked: account.map_or_else(Vec::new, |account| {
                account.blocked.iter().map(person).collect()
            }),
            connection: known.connection.clone(),
        });
        if self.friends.get() != friends {
            self.friends.set(friends);
        }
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

fn friend(
    friendship: &Friendship,
    online: &HashMap<String, Option<String>>,
) -> Friend {
    let user = &friendship.user;
    Friend {
        user_id: user.id.clone(),
        username: user.username.clone(),
        display_name: user.display_name.clone(),
        avatar_url: user.avatar_url.clone(),
        accepted: friendship.accepted,
        incoming: !friendship.sent,
        created: friendship.created.clone(),
        presence: online.get(&user.id).map(|playing| FriendPresence {
            playing: playing.clone(),
        }),
    }
}

fn person(user: &SearchUser) -> Person {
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
    fn a_share_update_that_was_lost_is_found_when_the_account_comes_again() {
        let account = |others: &str, version: i32| -> AccountChange {
            let share = |id: &str, version: i32| {
                serde_json::json!({
                    "id": id, "name": id, "icon": null, "iconConfig": null,
                    "ownerId": "owner", "version": version,
                    "gameVersion": "1.21.1", "loader": "fabric",
                })
            };
            serde_json::from_value(serde_json::json!({
                "user": {
                    "id": "me", "username": "me", "displayName": null,
                    "avatarUrl": null, "bio": null,
                    "created": "2026-01-01T00:00:00.000Z", "role": "developer",
                },
                "minecraftAccounts": [], "preferences": {}, "friends": [],
                "blocked": [], "notifications": [], "cores": [],
                "shares": [share("same", 1), share(others, 1), share("pushed", version)],
            }))
            .unwrap()
        };
        let live = LiveAccount::default();
        assert!(live.changed(account("deleted", 1)).is_empty());
        let told = live.changed(account("joined", 2));
        assert!(matches!(
            told.as_slice(),
            [(pushed, ShareChange::Version(2)), (deleted, ShareChange::Other)]
                if pushed == "pushed" && deleted == "deleted"
        ));
    }
}
