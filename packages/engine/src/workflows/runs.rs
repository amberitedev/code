//! `WatchWorkflows`' list: rsfx's live runs, with what the download manager shows of each.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rsfx::schema::{Json, JsonCodec};
use rsfx::workflow::{
    RunStatus, Workflow, WorkflowEngine, WorkflowRun as LiveRun,
};
use rsfx::{Cause, LiveMap, MapChanges, Never, Reason};
use serde::Serialize;

use super::create_instance;
use crate::install::{
    InstallPhaseDetails as Details, InstallPhaseId as Phase,
    InstallProgress as Progress,
};

rsfx::import!({
    CreateInstance, EngineFailureKind, InstallFailed, InstallPhaseId, WorkflowRun,
    WorkflowStatus
} from "@amberite/contracts/engine");

/// How often a run's progress may publish within one phase.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub(crate) struct Runs {
    rows: LiveMap<String, WorkflowRun>,
}

impl Default for Runs {
    fn default() -> Self {
        Self {
            rows: LiveMap::new(|run: &WorkflowRun| run.execution_id.clone()),
        }
    }
}

impl Runs {
    pub(crate) fn changes(&self) -> MapChanges<String, WorkflowRun> {
        self.rows.changes()
    }

    pub(crate) fn contains(&self, execution_id: &str) -> bool {
        self.rows.get(&execution_id.to_owned()).is_some()
    }

    /// Lists a run as its body starts, unless it is listed.
    pub(super) fn begin(&self, row: WorkflowRun) {
        if !self.contains(&row.execution_id) {
            self.rows.upsert(row);
        }
    }

    pub(super) fn progress(&self, execution_id: &str) -> RunProgress {
        RunProgress {
            execution_id: execution_id.to_owned(),
            runs: self.clone(),
            published: Arc::default(),
        }
    }

    /// The step a run is at, for the error of a step that failed.
    pub(super) fn phase(&self, execution_id: &str) -> InstallPhaseId {
        self.rows
            .get(&execution_id.to_owned())
            .map_or(InstallPhaseId::PreparingInstance, |row| row.phase)
    }

    /// Matches the list to rsfx's runs: a finished run leaves, and one a restart found failed
    /// joins, from its payload.
    pub(super) async fn follow(
        &self,
        engine: &WorkflowEngine,
        live: &BTreeMap<String, LiveRun>,
    ) {
        for row in self.rows.rows() {
            if !live.contains_key(&row.execution_id) {
                self.rows.remove(&row.execution_id);
            }
        }
        for (id, run) in live {
            if !self.contains(id) {
                let Some(row) = describe(engine, run).await else {
                    continue;
                };
                self.begin(row);
            }
            self.rows.update(id, |row| {
                row.status = status(&run.status, row.phase.clone());
            });
        }
    }
}

async fn describe(
    engine: &WorkflowEngine,
    run: &LiveRun,
) -> Option<WorkflowRun> {
    let id = &run.execution_id;
    match run.workflow {
        CreateInstance::TAG => engine
            .payload::<CreateInstance>(id)
            .await
            .map(|payload| create_instance::row(id, &payload)),
        _ => None,
    }
}

fn status(status: &RunStatus, phase: InstallPhaseId) -> WorkflowStatus {
    match status {
        RunStatus::Suspended {
            failed: true,
            cause,
        } => WorkflowStatus::Failed {
            error: failure(cause.as_ref(), phase),
        },
        RunStatus::Running | RunStatus::Suspended { .. } => {
            WorkflowStatus::Running {}
        }
    }
}

/// The error a failed run suspended with. rsfx keeps a failure as a defect of the error's JSON;
/// a panic keeps its own.
fn failure(
    cause: Option<&Cause<Never>>,
    phase: InstallPhaseId,
) -> InstallFailed {
    let defect = match cause.cloned().map(Cause::squash) {
        Some(Reason::Die { defect }) => defect.0,
        _ => serde_json::Value::Null,
    };
    InstallFailed::from_json(defect.clone()).unwrap_or_else(|_| InstallFailed {
        phase,
        kind: EngineFailureKind::Internal,
        cause: Json(defect),
    })
}

/// A run's phase and progress, as an install reports them. Progress within a phase publishes at
/// most every [`PROGRESS_INTERVAL`].
#[derive(Clone)]
pub(crate) struct RunProgress {
    execution_id: String,
    runs: Runs,
    published: Arc<Mutex<Option<(Phase, Instant)>>>,
}

impl fmt::Debug for RunProgress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RunProgress")
            .field("execution_id", &self.execution_id)
            .finish_non_exhaustive()
    }
}

impl RunProgress {
    pub(crate) fn update(
        &self,
        phase: Phase,
        progress: Option<Progress>,
        details: Details,
    ) {
        let done = progress.as_ref().is_none_or(|p| p.current >= p.total);
        {
            let mut published = self
                .published
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            let due = published.is_none_or(|(last, at)| {
                last != phase || at.elapsed() >= PROGRESS_INTERVAL
            });
            if !due && !done {
                return;
            }
            *published = Some((phase, Instant::now()));
        }
        self.runs.rows.update(&self.execution_id, |row| {
            row.phase = wire(&phase);
            row.details = wire(&details);
            row.progress = progress.as_ref().map(wire);
        });
    }
}

/// The engine's install types and the contract's have one JSON shape.
pub(super) fn wire<T: Serialize, U: JsonCodec>(value: &T) -> U {
    serde_json::to_value(value)
        .map_err(|error| error.to_string())
        .and_then(|json| U::from_json(json).map_err(|error| error.to_string()))
        .unwrap_or_else(|error| {
            rsfx::die(format!(
                "an install type and its contract disagree: {error}"
            ))
        })
}
