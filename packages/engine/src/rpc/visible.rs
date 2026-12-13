//! Live lists of rows that belong to instances, as each caller may see them.

use std::collections::HashSet;
use std::sync::Arc;

use futures::{Stream, StreamExt, stream};
use rsfx::MapChange;
use rsfx::rpc::{Failure, RpcContext};

use super::{Forbidden, Handlers, SessionEnded, defect};
use crate::Engine;
use crate::access::Caller;

impl Handlers {
    /// The list `open` watches, as the caller may see it: a row of an instance it may not view
    /// never arrives, and leaves if it was shown.
    pub(super) fn visible_changes<Row, E, O, F, S>(
        &self,
        call: RpcContext,
        open: O,
        id_of: fn(&Row) -> String,
        instance_of: fn(&Row) -> &str,
    ) -> impl Stream<Item = Result<MapChange<Row, String>, Failure<E>>>
    + Send
    + use<Row, E, O, F, S>
    where
        Row: Send + Sync + 'static,
        E: From<SessionEnded> + From<Forbidden> + Send + 'static,
        O: FnOnce(Arc<Engine>) -> F + Send + 'static,
        F: Future<Output = crate::Result<S>> + Send + 'static,
        S: Stream<Item = MapChange<Row, String>> + Send + 'static,
    {
        let rpc = self.clone();
        stream::once(async move {
            let caller = rpc.on_caller(&call).await?;
            let changes =
                open(Arc::clone(&rpc.engine)).await.map_err(defect)?;
            let seen = Seen {
                rpc,
                caller,
                shown: HashSet::new(),
                id_of,
                instance_of,
            };
            Ok(stream::unfold(
                (Box::pin(changes), seen),
                |(mut changes, mut seen)| async move {
                    loop {
                        let change = changes.next().await?;
                        if let Some(change) = seen.change(change).await {
                            return Some((Ok(change), (changes, seen)));
                        }
                    }
                },
            ))
        })
        .flat_map(|opened| match opened {
            Ok(changes) => changes.left_stream(),
            Err(error) => stream::iter([Err(error)]).right_stream(),
        })
    }

    pub(super) async fn may_view(
        &self,
        caller: &Caller,
        instance_id: &str,
    ) -> bool {
        self.access.require(caller, Some(instance_id)).await.is_ok()
    }
}

/// One caller's view of a list, and the rows it was shown.
struct Seen<Row> {
    rpc: Handlers,
    caller: Caller,
    shown: HashSet<String>,
    id_of: fn(&Row) -> String,
    instance_of: fn(&Row) -> &str,
}

impl<Row> Seen<Row> {
    /// `change` as the caller may see it; `None` sends nothing.
    async fn change(
        &mut self,
        change: MapChange<Row, String>,
    ) -> Option<MapChange<Row, String>> {
        match change {
            MapChange::Snapshot { rows } => {
                self.shown.clear();
                let mut visible = Vec::with_capacity(rows.len());
                for row in rows {
                    if self.may_view(&row).await {
                        self.shown.insert((self.id_of)(&row));
                        visible.push(row);
                    }
                }
                Some(MapChange::Snapshot { rows: visible })
            }
            MapChange::Upsert { row } => {
                let id = (self.id_of)(&row);
                if self.may_view(&row).await {
                    self.shown.insert(id);
                    Some(MapChange::Upsert { row })
                } else {
                    self.shown.remove(&id).then_some(MapChange::Remove { id })
                }
            }
            MapChange::Remove { id } => {
                self.shown.remove(&id).then_some(MapChange::Remove { id })
            }
        }
    }

    async fn may_view(&self, row: &Row) -> bool {
        self.rpc
            .may_view(&self.caller, (self.instance_of)(row))
            .await
    }
}
