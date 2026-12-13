//! Lists the engine keeps live only while someone watches them.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, Weak};

use futures::{FutureExt, Stream, StreamExt};
use rsfx::{Fiber, InterruptHandle, LiveMap, MapChange, Never};
use tokio::sync::watch;

/// One live map per key, such as an instance's content. The first reader opens it, a fiber keeps
/// it current, and the last reader to leave stops that fiber.
pub(crate) struct Watched<Id, Row> {
    open: Arc<Mutex<HashMap<String, Weak<Open<Id, Row>>>>>,
}

impl<Id, Row> Default for Watched<Id, Row> {
    fn default() -> Self {
        Self {
            open: Arc::default(),
        }
    }
}

struct Open<Id, Row> {
    rows: LiveMap<Id, Row>,
    /// True once a read found the key gone, such as a deleted instance.
    gone: watch::Receiver<bool>,
    follow: InterruptHandle,
}

impl<Id, Row> Drop for Open<Id, Row> {
    fn drop(&mut self) {
        self.follow.interrupt();
    }
}

impl<Id, Row> Watched<Id, Row>
where
    Id: Ord + Clone + Send + 'static,
    Row: Clone + PartialEq + Send + 'static,
{
    /// The rows of `key`: every row, then each change. A reader that opens the list reads it with
    /// `read`, then again after `changed` signals, which must already be listening so no change
    /// between the two is missed. `read` answers `None` once `key` is gone, which ends the stream.
    pub(crate) async fn watch<R, F, C>(
        &self,
        key: &str,
        id_of: fn(&Row) -> Id,
        read: R,
        changed: C,
    ) -> crate::Result<
        impl Stream<Item = MapChange<Row, Id>> + Send + use<Id, Row, R, F, C>,
    >
    where
        C: Stream<Item = ()> + Send + 'static,
        R: Fn() -> F + Send + 'static,
        F: Future<Output = crate::Result<Option<Vec<Row>>>> + Send + 'static,
    {
        let open = match self.find(key) {
            Some(open) => open,
            None => {
                let rows = LiveMap::new(id_of);
                let (gone, ended) = watch::channel(false);
                match read().await? {
                    Some(read) => rows.set(read),
                    None => {
                        gone.send_replace(true);
                    }
                }
                let follow =
                    Fiber::spawn(follow(rows.clone(), gone, read, changed));
                let opened = Arc::new(Open {
                    rows,
                    gone: ended,
                    follow: follow.handle(),
                });
                let mut lists = self.lock();
                lists.retain(|_, list| list.strong_count() > 0);
                // Another reader may have opened it meanwhile; then `opened` drops and stops.
                match lists.get(key).and_then(Weak::upgrade) {
                    Some(open) => open,
                    None => {
                        lists.insert(key.to_owned(), Arc::downgrade(&opened));
                        opened
                    }
                }
            }
        };
        let mut gone = open.gone.clone();
        let ended = Box::pin(async move {
            let _ = gone.wait_for(|gone| *gone).await;
        });
        Ok(open.rows.changes().take_until(ended).map(move |change| {
            let _ = &open;
            change
        }))
    }

    /// The open list of `key`, unless its key is gone.
    fn find(&self, key: &str) -> Option<Arc<Open<Id, Row>>> {
        self.lock()
            .get(key)
            .and_then(Weak::upgrade)
            .filter(|open| !*open.gone.borrow())
    }

    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, Weak<Open<Id, Row>>>> {
        self.open
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }
}

/// Reads the rows again after `changed` signals, until the key is gone.
async fn follow<Id, Row, R, F>(
    rows: LiveMap<Id, Row>,
    gone: watch::Sender<bool>,
    read: R,
    changed: impl Stream<Item = ()> + Send,
) -> Result<(), Never>
where
    Id: Ord + Clone,
    Row: Clone + PartialEq,
    R: Fn() -> F,
    F: Future<Output = crate::Result<Option<Vec<Row>>>>,
{
    let mut changed = std::pin::pin!(changed);
    while !*gone.borrow() && changed.next().await.is_some() {
        // A burst is one read: the signals already queued when it starts are spent on it.
        while let Some(Some(())) = changed.next().now_or_never() {}
        match read().await {
            Ok(Some(next)) => rows.sync(next),
            Ok(None) => {
                gone.send_replace(true);
            }
            Err(error) => {
                tracing::warn!("Could not read a live list again: {error:#}")
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use futures::channel::mpsc;

    use super::*;

    #[derive(Clone, Debug, PartialEq)]
    struct Row(&'static str, u8);

    fn id(row: &Row) -> &'static str {
        row.0
    }

    #[tokio::test]
    async fn readers_share_one_list_until_the_last_leaves() {
        let watched = Watched::<&'static str, Row>::default();
        let reads = Arc::new(AtomicUsize::new(0));
        let read = || {
            let reads = Arc::clone(&reads);
            move || {
                reads.fetch_add(1, Ordering::SeqCst);
                async { Ok(Some(vec![Row("a", 1)])) }
            }
        };
        let (signal, changed) = mpsc::unbounded();
        let first = watched.watch("key", id, read(), changed).await.unwrap();
        let (_, unused) = mpsc::unbounded();
        let second = watched.watch("key", id, read(), unused).await.unwrap();
        assert_eq!(reads.load(Ordering::SeqCst), 1);

        drop((first, second));
        assert!(watched.find("key").is_none());
        // The list's fiber stopped with it, so its signals have no reader.
        tokio::task::yield_now().await;
        assert!(signal.is_closed());
    }

    #[tokio::test]
    async fn a_burst_of_signals_is_read_once_and_a_gone_key_ends_the_list() {
        let watched = Watched::<&'static str, Row>::default();
        let reads = Arc::new(AtomicUsize::new(0));
        let exists = Arc::new(AtomicBool::new(true));
        let read = {
            let (reads, exists) = (Arc::clone(&reads), Arc::clone(&exists));
            move || {
                let count = reads.fetch_add(1, Ordering::SeqCst) as u8;
                let rows = exists
                    .load(Ordering::SeqCst)
                    .then(|| vec![Row("a", count)]);
                async move { Ok(rows) }
            }
        };
        let (signal, changed) = mpsc::unbounded();
        let mut rows = watched.watch("key", id, read, changed).await.unwrap();
        rows.next().await;

        for _ in 0..3 {
            signal.unbounded_send(()).unwrap();
        }
        assert_eq!(
            rows.next().await,
            Some(MapChange::Upsert { row: Row("a", 1) })
        );
        assert_eq!(reads.load(Ordering::SeqCst), 2);

        exists.store(false, Ordering::SeqCst);
        signal.unbounded_send(()).unwrap();
        assert_eq!(rows.next().await, None);
        assert!(watched.find("key").is_none());
    }
}
