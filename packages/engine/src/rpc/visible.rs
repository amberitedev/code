//! Lists of rows that belong to instances, as each caller may see them.

use std::sync::Arc;

use futures::{Stream, StreamExt, TryStreamExt, stream};
use rsfx::rpc::{Failure, RpcContext};

use super::{Forbidden, Handlers, SessionEnded};
use crate::Engine;
use crate::access::Caller;

impl Handlers {
    /// The whole list `open` streams, each time as the caller may see it: a row of an instance it
    /// may not view never arrives.
    pub(super) fn visible_list<Row, E, O, S>(
        &self,
        call: RpcContext,
        open: O,
        instance_of: fn(&Row) -> &str,
    ) -> impl Stream<Item = Result<Vec<Row>, Failure<E>>> + Send + use<Row, E, O, S>
    where
        O: FnOnce(&Arc<Engine>) -> S + Send + 'static,
        Row: Send + 'static,
        E: From<SessionEnded> + From<Forbidden> + Send + 'static,
        S: Stream<Item = Result<Vec<Row>, Failure<E>>> + Send + 'static,
    {
        let rpc = self.clone();
        stream::once(async move {
            let caller = rpc.on_caller(&call).await?;
            let lists = open(&rpc.engine);
            Ok::<_, Failure<E>>(lists.then(move |rows| {
                let (rpc, caller) = (rpc.clone(), caller.clone());
                async move {
                    let mut visible = Vec::new();
                    for row in rows? {
                        if rpc.may_view(&caller, instance_of(&row)).await {
                            visible.push(row);
                        }
                    }
                    Ok(visible)
                }
            }))
        })
        .try_flatten()
    }

    pub(super) async fn may_view(
        &self,
        caller: &Caller,
        instance_id: &str,
    ) -> bool {
        self.access.require(caller, Some(instance_id)).await.is_ok()
    }
}
