mod copies;
mod game_option_model;
mod game_options;
mod preferences;

pub use self::copies::copy_instance_rows;
pub use self::game_option_model::{CanonicalValue, GameOptionKind};
pub(crate) use self::game_option_model::{StoredOption, StoredPreference};
pub use self::game_options::game_options_sync_is_enabled;
pub(crate) use self::game_options::*;
pub(crate) use self::preferences::set_instance_sync_preference;
pub use self::preferences::{
    SyncedInstance, all_instance_synced_options, get_instance,
    insert_default_instance_sync_preferences, is_server, list_instances,
    with_synced_options,
};

use std::ops::Deref;
use std::sync::{Arc, Weak};

use engine::Engine;
use sqlx::SqlitePool;
use tokio::sync::{Mutex, MutexGuard};

use crate::{GameLocaleIndexer, PackSyncWorker};

/// What syncing keeps in memory. A host makes one and keeps it as long as its engine.
pub struct State {
    /// Serializes canonical synced-option mutations and checkpoint updates.
    lock: Mutex<()>,
    pub(crate) locales: GameLocaleIndexer,
    pub(crate) packs: PackSyncWorker,
    pub(crate) host_settings: &'static str,
}

impl State {
    /// `host_settings` is the key the host's own settings are read under. It is told when a game
    /// changes one of them, such as fullscreen.
    pub fn new(host_settings: &'static str) -> Self {
        Self {
            lock: Mutex::default(),
            locales: GameLocaleIndexer::default(),
            packs: PackSyncWorker::default(),
            host_settings,
        }
    }

    pub async fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().await
    }
}

/// An engine with the [`State`] beside it. Clones share both. It derefs to the engine, so engine
/// calls take it as they are.
#[derive(Clone)]
pub struct SyncedOptions {
    engine: Arc<Engine>,
    pub(crate) own: Arc<State>,
}

impl SyncedOptions {
    pub fn new(engine: Arc<Engine>, own: Arc<State>) -> Self {
        Self { engine, own }
    }

    pub async fn lock(&self) -> MutexGuard<'_, ()> {
        self.own.lock().await
    }

    /// The host's database.
    pub(crate) fn db(&self) -> &SqlitePool {
        self.engine.pool().pool()
    }

    pub(crate) fn downgrade(&self) -> WeakSyncedOptions {
        WeakSyncedOptions {
            engine: Arc::downgrade(&self.engine),
            own: Arc::clone(&self.own),
        }
    }
}

impl Deref for SyncedOptions {
    type Target = Engine;

    fn deref(&self) -> &Engine {
        &self.engine
    }
}

/// A [`SyncedOptions`] that does not keep its engine alive, for background work that ends with it.
pub(crate) struct WeakSyncedOptions {
    engine: Weak<Engine>,
    own: Arc<State>,
}

impl WeakSyncedOptions {
    pub(crate) fn upgrade(&self) -> Option<SyncedOptions> {
        Some(SyncedOptions::new(
            self.engine.upgrade()?,
            Arc::clone(&self.own),
        ))
    }
}
