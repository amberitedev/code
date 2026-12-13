use tokio::sync::Semaphore;

const MAX_CONCURRENT_INSTALLS: usize = 3;

/// Limits how many installs run at once.
#[derive(Debug)]
pub(crate) struct Installs {
    pub(crate) semaphore: Semaphore,
    pub(crate) db_semaphore: Semaphore,
}

impl Default for Installs {
    fn default() -> Self {
        Self {
            semaphore: Semaphore::new(MAX_CONCURRENT_INSTALLS),
            db_semaphore: Semaphore::new(1),
        }
    }
}
