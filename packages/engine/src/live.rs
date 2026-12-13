//! Lists the engine keeps live only while someone watches them.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::sync::{Arc, Mutex, Weak};

use futures::{FutureExt, Stream, StreamExt};
use rsfx::{Fiber, InterruptHandle, LiveMap, MapChange, Never};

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
    /// The rows of `key`: every row, then each change, for as long as the stream lives. A reader
    /// that opens the list reads it with `read`, then again after each item of `changed`, which
    /// must already be listening so no change between the two is missed.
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
        F: Future<Output = crate::Result<Vec<Row>>> + Send + 'static,
    {
        let open = match self.find(key) {
            Some(open) => open,
            None => {
                let rows = LiveMap::new(id_of);
                rows.set(read().await?);
                let follow =
                    Fiber::spawn(follow(rows.clone(), id_of, read, changed));
                let opened = Arc::new(Open {
                    rows,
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
        Ok(open.rows.changes().map(move |change| {
            let _ = &open;
            change
        }))
    }

    fn find(&self, key: &str) -> Option<Arc<Open<Id, Row>>> {
        self.lock().get(key).and_then(Weak::upgrade)
    }

    fn lock(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, Weak<Open<Id, Row>>>> {
        self.open
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }
}

/// Reads the rows again after each change, once for a burst of them.
async fn follow<Id, Row, R, F>(
    rows: LiveMap<Id, Row>,
    id_of: fn(&Row) -> Id,
    read: R,
    changed: impl Stream<Item = ()> + Send,
) -> Result<(), Never>
where
    Id: Ord + Clone,
    Row: Clone + PartialEq,
    R: Fn() -> F,
    F: Future<Output = crate::Result<Vec<Row>>>,
{
    let mut changed = std::pin::pin!(changed);
    while changed.next().await.is_some() {
        while let Some(Some(())) = changed.next().now_or_never() {}
        match read().await {
            Ok(next) => sync(&rows, id_of, next),
            Err(error) => {
                tracing::warn!("Could not read a live list again: {error:#}")
            }
        }
    }
    Ok(())
}

/// Makes `rows` hold `next`, publishing only the rows that changed.
fn sync<Id: Ord + Clone, Row: Clone + PartialEq>(
    rows: &LiveMap<Id, Row>,
    id_of: fn(&Row) -> Id,
    next: Vec<Row>,
) {
    let mut gone = rows.rows().iter().map(id_of).collect::<BTreeSet<_>>();
    for row in next {
        let id = id_of(&row);
        gone.remove(&id);
        if rows.get(&id).as_ref() != Some(&row) {
            rows.upsert(row);
        }
    }
    for id in gone {
        rows.remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures::channel::mpsc;

    use super::*;

    #[derive(Clone, Debug, PartialEq)]
    struct Row(&'static str, u8);

    fn id(row: &Row) -> &'static str {
        row.0
    }

    #[tokio::test]
    async fn a_change_publishes_only_the_rows_it_changed() {
        let rows = LiveMap::new(id);
        rows.set([Row("a", 1), Row("b", 1), Row("c", 1)]);
        let mut changes = rows.changes();
        changes.next().await;

        sync(&rows, id, vec![Row("a", 1), Row("b", 2), Row("d", 1)]);
        let published = changes.take(3).collect::<Vec<_>>().await;
        assert_eq!(
            published,
            [
                MapChange::Upsert { row: Row("b", 2) },
                MapChange::Upsert { row: Row("d", 1) },
                MapChange::Remove { id: "c" },
            ]
        );
    }

    #[tokio::test]
    async fn readers_share_one_list_until_the_last_leaves() {
        let watched = Watched::<&'static str, Row>::default();
        let reads = Arc::new(AtomicUsize::new(0));
        let read = || {
            let reads = Arc::clone(&reads);
            move || {
                reads.fetch_add(1, Ordering::SeqCst);
                async { Ok(vec![Row("a", 1)]) }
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
}
