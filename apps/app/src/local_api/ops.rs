//! Long operations, which start and return: a route registers the caller's op id, runs the work in
//! the background and answers 202. `DELETE /app/ops/{id}` cancels it. No request stays open for its
//! length, and an op reports nothing: its work leaves its result where it saves it.

use std::{future::Future, sync::Arc};

use axum::{Router, extract::State, http::StatusCode};
use contracts::{
    ApiError, Empty, ErrorCode, Json,
    server::{Mount, Req},
};
use dashmap::{DashMap, mapref::entry::Entry};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::desktop::internal;

use super::{
    AppState,
    endpoints::ops::{CancelOp, ListOps},
};

#[derive(Default)]
pub struct Ops {
    running: DashMap<String, CancellationToken>,
}

impl Ops {
    /// Runs `work` in the background as `op` and answers 202 once it is registered. `conflict`
    /// when an op with that id is running.
    pub fn start<F>(
        self: &Arc<Self>,
        op: String,
        work: impl FnOnce(Op) -> F,
    ) -> Result<StatusCode, ApiError>
    where
        F: Future<Output = Result<(), ApiError>> + Send + 'static,
    {
        self.spawn(op, work).map(|_| StatusCode::ACCEPTED)
    }

    /// The task that frees `op`'s id once its work ends.
    fn spawn<F>(
        self: &Arc<Self>,
        op: String,
        work: impl FnOnce(Op) -> F,
    ) -> Result<JoinHandle<()>, ApiError>
    where
        F: Future<Output = Result<(), ApiError>> + Send + 'static,
    {
        let cancel = CancellationToken::new();
        match self.running.entry(op.clone()) {
            Entry::Occupied(_) => {
                return Err(ApiError::new(
                    ErrorCode::Conflict,
                    "An operation with this id is already running",
                ));
            }
            Entry::Vacant(entry) => {
                entry.insert(cancel.clone());
            }
        }
        let ops = Arc::clone(self);
        // Its own task, so a panic in the work still ends the op.
        let work = tokio::spawn(work(Op { cancel }));
        Ok(tokio::spawn(async move {
            let error = match work.await {
                Ok(Ok(())) => None,
                Ok(Err(error)) => Some(error),
                Err(error) => Some(internal(error)),
            };
            ops.running.remove(&op);
            if let Some(error) = error
                && error.error != ErrorCode::Cancelled
            {
                tracing::warn!(op, ?error, "An operation failed");
            }
        }))
    }

    fn running(&self) -> Vec<String> {
        self.running.iter().map(|op| op.key().clone()).collect()
    }

    fn cancel(&self, op: &str) -> Result<Empty, ApiError> {
        let cancel = self.running.get(op).ok_or_else(|| {
            ApiError::new(
                ErrorCode::NotFound,
                "No operation with this id is running",
            )
        })?;
        cancel.cancel();
        Ok(Empty)
    }
}

/// A running op, as its work sees it.
#[derive(Clone)]
pub struct Op {
    cancel: CancellationToken,
}

impl Op {
    /// Cancelled when the op is: for work that stops itself, such as blocking work.
    pub fn cancel_token(&self) -> CancellationToken {
        self.cancel.clone()
    }

    /// `work`, or `cancelled` once the op is cancelled, dropping `work`.
    pub async fn until_cancelled<T>(
        &self,
        work: impl Future<Output = Result<T, ApiError>>,
    ) -> Result<T, ApiError> {
        self.cancel
            .run_until_cancelled(work)
            .await
            .unwrap_or_else(|| Err(cancelled()))
    }
}

pub fn cancelled() -> ApiError {
    ApiError::new(ErrorCode::Cancelled, "Cancelled")
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .endpoint::<ListOps, _, _>(list_ops)
        .endpoint::<CancelOp, _, _>(cancel_op)
}

async fn list_ops(
    State(ops): State<Arc<Ops>>,
    _: Req<ListOps>,
) -> Json<Vec<String>> {
    Json(ops.running())
}

async fn cancel_op(
    State(ops): State<Arc<Ops>>,
    Req { params, .. }: Req<CancelOp>,
) -> Result<Empty, ApiError> {
    ops.cancel(&params.id)
}

#[cfg(test)]
mod tests {
    use tokio::sync::oneshot;

    use super::*;

    #[tokio::test]
    async fn a_running_op_holds_its_id_until_its_work_ends() {
        let ops = Arc::new(Ops::default());
        let (finish, finished) = oneshot::channel::<()>();

        let ended = ops
            .spawn("export".into(), |_| async move {
                let _ = finished.await;
                Ok(())
            })
            .unwrap();

        assert_eq!(ops.running(), ["export"]);
        assert_eq!(
            ops.start("export".into(), |_| async { Ok(()) })
                .unwrap_err()
                .error,
            ErrorCode::Conflict
        );
        finish.send(()).unwrap();
        ended.await.unwrap();
        assert!(ops.running().is_empty());
        assert_eq!(
            ops.cancel("export").unwrap_err().error,
            ErrorCode::NotFound
        );
    }

    #[tokio::test]
    async fn a_panicking_op_frees_its_id() {
        let ops = Arc::new(Ops::default());
        let ended = ops
            .spawn("export".into(), |_| async { panic!("work failed") })
            .unwrap();

        ended.await.unwrap();
        assert!(ops.start("export".into(), |_| async { Ok(()) }).is_ok());
    }

    #[tokio::test]
    async fn cancelling_stops_the_work() {
        let ops = Arc::new(Ops::default());
        let (stopped, was_stopped) = oneshot::channel();
        let ended = ops
            .spawn("upload".into(), |op| async move {
                let result = op
                    .until_cancelled(std::future::pending::<Result<(), _>>())
                    .await;
                let _ = stopped.send(result);
                Ok(())
            })
            .unwrap();

        ops.cancel("upload").unwrap();

        ended.await.unwrap();
        assert_eq!(
            was_stopped.await.unwrap().unwrap_err().error,
            ErrorCode::Cancelled
        );
    }
}
