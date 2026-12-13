use std::collections::HashMap;
use std::sync::{Mutex as SyncMutex, Weak};
use tokio::sync::{Mutex, Semaphore};

const MAX_CONCURRENT_INSTALLS: usize = 3;

/// Limits how many installs run at once, and keeps one install at a time on an instance.
#[derive(Debug)]
pub(crate) struct Installs {
    pub(crate) semaphore: Semaphore,
    pub(crate) db_semaphore: Semaphore,
    pub(crate) targets: SyncMutex<HashMap<String, Weak<Mutex<()>>>>,
}

impl Default for Installs {
    fn default() -> Self {
        Self {
            semaphore: Semaphore::new(MAX_CONCURRENT_INSTALLS),
            db_semaphore: Semaphore::new(1),
            targets: SyncMutex::default(),
        }
    }
}
