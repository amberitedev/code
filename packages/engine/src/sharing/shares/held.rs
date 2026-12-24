//! The shares the engine read, kept so every page, check and push that needs one share costs one
//! call between them. The backend tells a connected App of each change someone else makes
//! ([`HeldShares::changed`]), and what the App changes itself comes back with that call's answer
//! ([`HeldShares::keep`]), so neither needs another read.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{ReadShare, ShareBackend, Unavailable};
use crate::sharing::backend::BackendCallError;

rsfx::import!({ SharedInstanceSummary } from "@amberite/contracts/backend");

/// How long a share is taken as current while the backend tells of its changes. Not forever: a
/// Core that starts or stops holding the files is not told.
const TOLD_AGE: Duration = Duration::from_secs(5 * 60);
/// The same without a connection to be told on: one action's reads share a call.
const UNTOLD_AGE: Duration = Duration::from_secs(10);

/// How current a read must be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Age {
    /// As last read, however long ago: the caller finds out by itself when it is not current.
    Any,
    /// Current as far as the backend told.
    Current,
    /// [`Age::Current`], and its version says where its files are.
    Download,
}

#[derive(Default)]
pub struct HeldShares {
    /// By account and share.
    shares: Mutex<HashMap<(String, String), Arc<Slot>>>,
    /// The version this engine pushed last to each share.
    pushed: Mutex<HashMap<String, i32>>,
    told: AtomicBool,
}

#[derive(Default)]
struct Slot {
    /// Held through a read, so callers at once wait for one answer.
    held: tokio::sync::Mutex<Option<Held>>,
    changes: AtomicU64,
}

struct Held {
    share: Arc<ReadShare>,
    read: Instant,
    /// [`Slot::changes`] when the read began.
    changes: u64,
}

impl HeldShares {
    fn slot(&self, account: &str, share_id: &str) -> Arc<Slot> {
        let key = (account.to_owned(), share_id.to_owned());
        let mut shares = self.shares.lock().expect("not poisoned");
        Arc::clone(shares.entry(key).or_default())
    }

    /// The share `share_id` as `account` reads it through `backend`.
    pub async fn read(
        &self,
        backend: &ShareBackend,
        account: &str,
        share_id: &str,
        age: Age,
    ) -> Result<Arc<ReadShare>, BackendCallError> {
        let slot = self.slot(account, share_id);
        let mut held = slot.held.lock().await;
        let max = if self.told.load(Ordering::Relaxed) {
            TOLD_AGE
        } else {
            UNTOLD_AGE
        };
        let changes = slot.changes.load(Ordering::Acquire);
        if let Some(held) = held.as_ref() {
            let current = held.changes == changes && held.read.elapsed() < max;
            let located = || {
                held.share.ready().is_some_and(|version| {
                    version.download.is_some()
                        || version.manifest.external_files.is_empty()
                })
            };
            if match age {
                Age::Any => true,
                Age::Current => current,
                Age::Download => current && located(),
            } {
                return Ok(Arc::clone(&held.share));
            }
        }
        // An unready version may be dropped and its number used again, for other files.
        let have = held.as_ref().and_then(|held| held.share.ready());
        let read = Instant::now();
        let share = match backend.read(share_id, have).await {
            Ok(share) => Arc::new(share),
            Err(error) => {
                if Unavailable::of(&error).is_some() {
                    *held = None;
                }
                return Err(error);
            }
        };
        *held = Some(Held {
            share: Arc::clone(&share),
            read,
            changes,
        });
        Ok(share)
    }

    /// The share as last read, without asking the backend.
    pub async fn peek(
        &self,
        account: &str,
        share_id: &str,
    ) -> Option<Arc<ReadShare>> {
        let slot = self.slot(account, share_id);
        let held = slot.held.lock().await;
        held.as_ref().map(|held| Arc::clone(&held.share))
    }

    /// Takes `share` as read just now, from the answer of another call.
    pub async fn put(&self, account: &str, share_id: &str, share: ReadShare) {
        let slot = self.slot(account, share_id);
        let mut held = slot.held.lock().await;
        *held = Some(Held {
            share: Arc::new(share),
            read: Instant::now(),
            changes: slot.changes.load(Ordering::Acquire),
        });
    }

    /// Changes the share as a call of this engine's just did, when it is held.
    pub async fn keep(
        &self,
        account: &str,
        share_id: &str,
        change: impl FnOnce(&mut ReadShare),
    ) {
        let slot = self.slot(account, share_id);
        if let Some(held) = slot.held.lock().await.as_mut() {
            change(Arc::make_mut(&mut held.share));
        }
    }

    /// This engine pushed `version`, which the backend will tell of too.
    pub fn pushed(&self, share_id: &str, version: i32) {
        let mut pushed = self.pushed.lock().expect("not poisoned");
        pushed.insert(share_id.to_owned(), version);
    }

    /// The share's latest version is now `version`. False when that is this engine's own push,
    /// which it knows of already.
    pub fn changed(&self, share_id: &str, version: i32) -> bool {
        let own = self
            .pushed
            .lock()
            .expect("not poisoned")
            .get(share_id)
            .copied();
        if own == Some(version) {
            return false;
        }
        self.forget(share_id);
        true
    }

    /// The share is called and pictured as `summary` says now, whoever changed it.
    pub async fn renamed(&self, summary: &SharedInstanceSummary) {
        for slot in self.slots(&summary.id) {
            if let Some(held) = slot.held.lock().await.as_mut()
                && let Some(share) = &mut Arc::make_mut(&mut held.share).share
            {
                share.name.clone_from(&summary.name);
                share.icon.clone_from(&summary.icon);
                share.icon_config.clone_from(&summary.icon_config);
            }
        }
    }

    fn slots(&self, share_id: &str) -> Vec<Arc<Slot>> {
        let shares = self.shares.lock().expect("not poisoned");
        shares
            .iter()
            .filter(|((_, id), _)| id == share_id)
            .map(|(_, slot)| Arc::clone(slot))
            .collect()
    }

    /// The next read of the share asks the backend.
    pub fn forget(&self, share_id: &str) {
        self.pushed.lock().expect("not poisoned").remove(share_id);
        for slot in self.slots(share_id) {
            slot.changes.fetch_add(1, Ordering::Release);
        }
    }

    /// The backend now tells of changes, or no longer does. Either way any may have been missed.
    pub fn told(&self, told: bool) {
        self.told.store(told, Ordering::Relaxed);
        for slot in self.shares.lock().expect("not poisoned").values() {
            slot.changes.fetch_add(1, Ordering::Release);
        }
    }
}
