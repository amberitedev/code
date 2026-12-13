use rsfx::Semaphore;

const MAX_CONCURRENT_INSTALLS: usize = 3;

/// Limits how many installs run at once.
pub(crate) struct Installs {
    running: Semaphore,
    db_writes: Semaphore,
}

impl Default for Installs {
    fn default() -> Self {
        Self {
            running: Semaphore::new(MAX_CONCURRENT_INSTALLS),
            db_writes: Semaphore::new(1),
        }
    }
}

// Each takes `work` boxed: it is often a whole install, too big to hold inline.
impl Installs {
    /// Runs `work` as one of the installs that may run at once.
    pub(crate) fn run<F: Future>(
        &self,
        work: F,
    ) -> impl Future<Output = F::Output> {
        self.running.with_permit(Box::pin(work))
    }

    /// Runs `work` as the one install writing to the database.
    pub(crate) fn write_db<F: Future>(
        &self,
        work: F,
    ) -> impl Future<Output = F::Output> {
        self.db_writes.with_permit(Box::pin(work))
    }
}
