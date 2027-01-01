use rsfx::rc_map::Options;
use rsfx::{Never, RcMap, Scope, Semaphore};
use std::future::Future;

type Locks = RcMap<String, Semaphore, Never>;

/// Serializes concurrent changes per instance. A key's lock lives while someone holds or waits
/// for it.
pub(crate) struct InstanceLocks {
    /// Keeps one install at a time on an instance.
    install: Locks,
    /// Serializes filesystem reconciliation and content mutations per instance.
    content: Locks,
    /// Serializes shared instance attachment and recipient mutations per instance.
    shared: Locks,
    /// Serializes relinking local instances to a shared instance, keyed by
    /// the shared instance's ID, so it never gets two owner instances.
    relink: Locks,
}

impl Default for InstanceLocks {
    fn default() -> Self {
        // The maps live as long as the engine, so their owner scope is never closed.
        let locks = || {
            RcMap::make(
                &Scope::new(),
                |_, _| async { Ok(Semaphore::new(1)) },
                Options::new(),
            )
        };
        Self {
            install: locks(),
            content: locks(),
            shared: locks(),
            relink: locks(),
        }
    }
}

// Each takes `work` boxed: it is often a whole change, too big to hold inline.
impl InstanceLocks {
    pub(crate) fn install<F: Future>(
        &self,
        instance_id: &str,
        work: F,
    ) -> impl Future<Output = F::Output> {
        with_lock(&self.install, instance_id, Box::pin(work))
    }

    pub(crate) fn content<F: Future>(
        &self,
        instance_id: &str,
        work: F,
    ) -> impl Future<Output = F::Output> {
        with_lock(&self.content, instance_id, Box::pin(work))
    }

    pub(crate) fn shared<F: Future>(
        &self,
        instance_id: &str,
        work: F,
    ) -> impl Future<Output = F::Output> {
        with_lock(&self.shared, instance_id, Box::pin(work))
    }

    pub(crate) fn relink<F: Future>(
        &self,
        shared_instance_id: &str,
        work: F,
    ) -> impl Future<Output = F::Output> {
        with_lock(&self.relink, shared_instance_id, Box::pin(work))
    }
}

async fn with_lock<F: Future>(locks: &Locks, key: &str, work: F) -> F::Output {
    rsfx::scoped(|scope| async move {
        let lock = locks
            .get(key.to_owned(), &scope)
            .await
            .expect("a lock map is never closed and has no capacity");
        lock.with_permit(work).await
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[tokio::test]
    async fn one_change_at_a_time_per_instance_and_none_kept_after() {
        let locks = Arc::new(InstanceLocks::default());
        let (entered, wait) = tokio::sync::oneshot::channel();
        let (release, held) = tokio::sync::oneshot::channel::<()>();
        let first = tokio::spawn({
            let locks = Arc::clone(&locks);
            async move {
                locks
                    .content("a", async {
                        entered.send(()).unwrap();
                        held.await.unwrap();
                    })
                    .await;
            }
        });
        wait.await.unwrap();

        locks.content("b", async {}).await;
        let second_ran = Arc::new(AtomicBool::new(false));
        let second = tokio::spawn({
            let locks = Arc::clone(&locks);
            let second_ran = Arc::clone(&second_ran);
            async move {
                locks
                    .content("a", async {
                        second_ran.store(true, Ordering::SeqCst);
                    })
                    .await;
            }
        });
        tokio::task::yield_now().await;
        assert!(!second_ran.load(Ordering::SeqCst), "waits for the first");

        release.send(()).unwrap();
        first.await.unwrap();
        second.await.unwrap();
        assert!(second_ran.load(Ordering::SeqCst));
        assert!(
            locks.content.keys().is_empty(),
            "no lock outlives its users"
        );
    }
}
