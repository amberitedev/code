use contracts::{ApiError, ErrorCode};
use engine::access::BoxFuture;
use futures::{Stream, stream};
use std::sync::{Arc, OnceLock};
use tokio::sync::watch;

use crate::state::Desktop;

rsfx::import!({ Startup, StartupFailure } from "@amberite/contracts/desktop");

/// The engine App setup starts, which the local server's routes wait for.
#[derive(Clone)]
pub struct EngineHandle {
    startup: watch::Sender<State>,
    start: Arc<OnceLock<Start>>,
}

type Start =
    Box<dyn Fn() -> BoxFuture<'static, anyhow::Result<Desktop>> + Send + Sync>;

enum State {
    Starting,
    Ready(Desktop),
    Failed(ApiError),
}

impl Default for EngineHandle {
    fn default() -> Self {
        Self {
            startup: watch::Sender::new(State::Starting),
            start: Arc::default(),
        }
    }
}

impl EngineHandle {
    /// Runs `start` now, and again whenever [`Self::retry`] follows a failure.
    pub fn start<F>(&self, start: impl Fn() -> F + Send + Sync + 'static)
    where
        F: Future<Output = anyhow::Result<Desktop>> + Send + 'static,
    {
        if self.start.set(Box::new(move || Box::pin(start()))).is_ok() {
            self.run();
        }
    }

    /// Starts again after a failed start. Does nothing while starting or once ready.
    pub fn retry(&self) {
        if self.start.get().is_none() {
            return;
        }
        let failed = self.startup.send_if_modified(|startup| {
            let failed = matches!(startup, State::Failed(_));
            if failed {
                *startup = State::Starting;
            }
            failed
        });
        if failed {
            self.run();
        }
    }

    fn run(&self) {
        let Some(start) = self.start.get() else {
            return;
        };
        let started = start();
        let handle = self.clone();
        tauri::async_runtime::spawn(async move { handle.set(started.await) });
    }

    pub fn set(&self, started: anyhow::Result<Desktop>) {
        self.startup.send_replace(match started {
            Ok(engine) => State::Ready(engine),
            Err(error) => State::Failed(startup_error(error)),
        });
    }

    /// Never returns after a failed start; the page shows that failure from `WatchStartup` instead.
    pub async fn get(&self) -> Desktop {
        let mut startup = self.startup.subscribe();
        let startup = startup
            .wait_for(|startup| matches!(startup, State::Ready(_)))
            .await
            .expect("the handle owns its sender");
        match &*startup {
            State::Ready(engine) => engine.clone(),
            _ => unreachable!("wait_for returns only a ready engine"),
        }
    }

    /// Waits for startup to end, and answers why it failed.
    pub async fn ready(&self) -> Result<Desktop, ApiError> {
        let mut startup = self.startup.subscribe();
        let startup = startup
            .wait_for(|startup| !matches!(startup, State::Starting))
            .await
            .expect("the handle owns its sender");
        match &*startup {
            State::Ready(engine) => Ok(engine.clone()),
            State::Failed(error) => Err(error.clone()),
            State::Starting => {
                unreachable!("wait_for returns a settled startup")
            }
        }
    }

    /// The startup now, then each change, as the desktop contract has it.
    pub fn watch(&self) -> impl Stream<Item = Startup> + Send + use<> {
        let mut startup = self.startup.subscribe();
        startup.mark_changed();
        stream::unfold(startup, |mut startup| async move {
            startup.changed().await.ok()?;
            let status = match &*startup.borrow_and_update() {
                State::Starting => Startup::Starting {},
                State::Ready(_) => Startup::Ready {},
                State::Failed(error) => Startup::Failed {
                    reason: failure(error),
                },
            };
            Some((status, startup))
        })
    }

    /// The engine if startup has set it, without waiting.
    pub fn try_get(&self) -> Option<Desktop> {
        match &*self.startup.borrow() {
            State::Ready(engine) => Some(engine.clone()),
            _ => None,
        }
    }
}

/// A failed directory move keeps its code, so the page can offer to retry or cancel it.
fn startup_error(error: anyhow::Error) -> ApiError {
    let error = crate::local_api::api_error(error);
    match error.error {
        ErrorCode::DirectoryMoveNoSpace
        | ErrorCode::DirectoryMovePermissionDenied
        | ErrorCode::DirectoryMoveFailed => error,
        _ => ApiError::new(ErrorCode::EngineUnavailable, error.description),
    }
}

fn failure(error: &ApiError) -> StartupFailure {
    match error.error {
        ErrorCode::DirectoryMoveNoSpace => {
            StartupFailure::DirectoryMoveNoSpace {}
        }
        ErrorCode::DirectoryMovePermissionDenied => {
            StartupFailure::DirectoryMovePermissionDenied {}
        }
        ErrorCode::DirectoryMoveFailed => {
            StartupFailure::DirectoryMoveFailed {}
        }
        _ => StartupFailure::Unknown {
            detail: error.description.clone(),
        },
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures::StreamExt as _;

    use super::*;

    /// What the splash shows: the start, its failure, and a retry that starts the engine.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_startup_stream_follows_a_failed_start_and_its_retry() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let dir = Arc::new(tempfile::tempdir().unwrap());
        let handle = EngineHandle::default();
        let mut startup = Box::pin(handle.watch());
        assert!(matches!(startup.next().await, Some(Startup::Starting {})));

        handle.start({
            let attempts = Arc::clone(&attempts);
            move || {
                let attempt = attempts.fetch_add(1, Ordering::SeqCst);
                let dir = Arc::clone(&dir);
                async move {
                    if attempt == 0 {
                        let full =
                            engine::ErrorKind::NotEnoughSpace { required: 1 };
                        let error = anyhow::Error::new(full);
                        return Err(error
                            .context(engine::ErrorKind::DirectoryMoveFailed));
                    }
                    crate::data_dir::tests::open(dir.path(), None).await
                }
            }
        });
        assert!(matches!(
            startup.next().await,
            Some(Startup::Failed {
                reason: StartupFailure::DirectoryMoveNoSpace {}
            })
        ));

        handle.retry();
        loop {
            match startup.next().await {
                Some(Startup::Starting {}) => {}
                Some(Startup::Ready {}) => break,
                _ => panic!("the retry did not start the engine"),
            }
        }
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_failure_the_app_cannot_name_keeps_its_message() {
        let error = startup_error(anyhow::anyhow!("the data folder is in use"));
        assert!(matches!(
            failure(&error),
            StartupFailure::Unknown { detail } if detail == "the data folder is in use"
        ));
    }
}
