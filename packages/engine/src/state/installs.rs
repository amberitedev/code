use rsfx::Semaphore;

const MAX_CONCURRENT_INSTALLS: usize = 3;

/// Limits how many installs run at once.
pub(crate) struct Installs {
    running: Semaphore,
}

impl Default for Installs {
    fn default() -> Self {
        Self {
            running: Semaphore::new(MAX_CONCURRENT_INSTALLS),
        }
    }
}

impl Installs {
    /// Runs `work` as one of the installs that may run at once. Boxed: it is often a whole install, too
    /// big to hold inline.
    pub(crate) fn run<F: Future>(
        &self,
        work: F,
    ) -> impl Future<Output = F::Output> {
        self.running.with_permit(Box::pin(work))
    }
}
