//! The engine's installs as Effect workflows (`contracts/src/engine/workflows.ts`), which rsfx
//! runs and stores in the host's database. A run the process's end stopped continues once the
//! engine opens again.

mod create_instance;
mod runs;

use std::sync::{Arc, Weak};

use futures::StreamExt;
use rsfx::sql_sqlite::SqliteClient;
use rsfx::workflow::WorkflowEngine;

pub(crate) use self::runs::{RunProgress, Runs};
use crate::Engine;

#[derive(Clone)]
pub(crate) struct Workflows {
    pub(crate) engine: WorkflowEngine,
    pub(crate) runs: Runs,
}

impl Workflows {
    pub(crate) async fn new(pool: &SqliteClient) -> crate::Result<Self> {
        Ok(Self {
            engine: WorkflowEngine::make(pool.clone()).await?,
            runs: Runs::default(),
        })
    }

    /// Registers every workflow, which replays the runs a stopped process left, then keeps
    /// `runs` in step with rsfx's.
    pub(crate) async fn start(engine: &Arc<Engine>) {
        create_instance::register(
            &engine.workflows.engine,
            Arc::downgrade(engine),
        )
        .await;
        let mut changes = engine.workflows.engine.runs().changes();
        let engine = Arc::downgrade(engine);
        tokio::spawn(async move {
            while let Some(live) = changes.next().await {
                let Some(engine) = Weak::upgrade(&engine) else {
                    return;
                };
                engine
                    .workflows
                    .runs
                    .follow(&engine.workflows.engine, &live)
                    .await;
            }
        });
    }
}
