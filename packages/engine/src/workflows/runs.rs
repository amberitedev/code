//! `WatchWorkflows`' list: rsfx's live runs, with what the download manager shows of each.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::StreamExt;
use futures::future::BoxFuture;
use rsfx::schema::{Json, JsonCodec};
use rsfx::workflow::{RunStatus, WorkflowEngine, WorkflowRun as LiveRun};
use rsfx::{Cause, Never, Reason, SubscriptionRef};

use super::Kind;
use crate::install::{
    InstallJavaStep as JavaStep, InstallPhaseDetails as Details,
    InstallPhaseId as Phase, InstallProgress as Progress,
};

rsfx::import!({
    EngineFailureKind, ImportLauncherType, InstallFailed, InstallJavaStep,
    InstallPhaseDetails, InstallPhaseId, InstallProgress,
    InstallProgressSecondary, WorkflowName, WorkflowRun, WorkflowStatus
} from "@amberite/contracts/engine");

/// How often a run's progress may publish within one phase.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// Reads a run's payload back into its row, after a restart: none once it has finished.
type Describe = Arc<
    dyn Fn(WorkflowEngine, String) -> BoxFuture<'static, Option<WorkflowRun>>
        + Send
        + Sync,
>;

#[derive(Clone)]
pub(crate) struct Runs {
    rows: SubscriptionRef<BTreeMap<String, WorkflowRun>>,
    /// The servers whose pack is repaired now, which is no run.
    repairs: SubscriptionRef<BTreeSet<String>>,
    describers: Arc<Mutex<BTreeMap<&'static str, Describe>>>,
}

/// A repair of a server's pack, until dropped.
pub(crate) struct Repairing {
    repairs: SubscriptionRef<BTreeSet<String>>,
    instance_id: String,
}

impl Drop for Repairing {
    fn drop(&mut self) {
        self.repairs
            .update(|repairs| repairs.remove(&self.instance_id));
    }
}

impl Default for Runs {
    fn default() -> Self {
        Self {
            rows: SubscriptionRef::new(BTreeMap::new()),
            repairs: SubscriptionRef::new(BTreeSet::new()),
            describers: Arc::default(),
        }
    }
}

impl Runs {
    /// The list now, then the whole list after each change.
    pub(crate) fn changes(
        &self,
    ) -> impl futures::Stream<Item = Vec<WorkflowRun>> + Send + use<> {
        self.rows.changes().map(|rows| rows.into_values().collect())
    }

    fn row(&self, execution_id: &str) -> Option<WorkflowRun> {
        self.rows.get().get(execution_id).cloned()
    }

    /// Lists a run, unless it is listed.
    pub(crate) fn begin(&self, row: WorkflowRun) {
        if self.row(&row.execution_id).is_none() {
            self.rows.update(|rows| {
                rows.entry(row.execution_id.clone()).or_insert(row);
            });
        }
    }

    /// Whether a run on the instance failed and waits for a resume or a cancel, which leaves the
    /// instance mid-change until then.
    pub(crate) fn paused(&self, instance_id: &str) -> bool {
        self.rows.get().values().any(|row| {
            row.instance_id.as_deref() == Some(instance_id)
                && matches!(row.status, WorkflowStatus::Failed { .. })
        })
    }

    /// Lists a repair of the instance's pack. For a caller that holds its install lock.
    pub(crate) fn repairing(&self, instance_id: &str) -> Repairing {
        self.repairs
            .update(|repairs| repairs.insert(instance_id.to_owned()));
        Repairing {
            repairs: self.repairs.clone(),
            instance_id: instance_id.to_owned(),
        }
    }

    pub(super) fn is_repairing(&self, instance_id: &str) -> bool {
        self.repairs.get().contains(instance_id)
    }

    /// Waits until no repair works on the instance.
    pub(super) async fn repaired(&self, instance_id: &str) {
        let mut changes = self.repairs.changes();
        while let Some(repairs) = changes.next().await {
            if !repairs.contains(instance_id) {
                return;
            }
        }
    }

    pub(super) fn status(&self, execution_id: &str) -> Option<WorkflowStatus> {
        self.row(execution_id).map(|row| row.status)
    }

    /// Waits until `done` answers, asking again after each change to the list.
    pub(super) async fn until<T>(
        &self,
        mut done: impl FnMut(&Self) -> Option<T>,
    ) -> T {
        let mut changes = self.rows.changes();
        loop {
            if let Some(answer) = done(self) {
                return answer;
            }
            if changes.next().await.is_none() {
                std::future::pending::<()>().await;
            }
        }
    }

    pub(crate) fn for_instance(&self, instance_id: &str) -> Vec<String> {
        self.rows
            .get()
            .into_values()
            .filter(|row| row.instance_id.as_deref() == Some(instance_id))
            .map(|row| row.execution_id)
            .collect()
    }

    /// The run of `workflow` on the instance.
    pub(super) fn find(
        &self,
        instance_id: &str,
        workflow: WorkflowName,
    ) -> Option<String> {
        self.rows
            .get()
            .into_values()
            .find(|row| {
                row.workflow == workflow
                    && row.instance_id.as_deref() == Some(instance_id)
            })
            .map(|row| row.execution_id)
    }

    pub(super) fn describe<K: Kind>(&self) {
        let describe: Describe = Arc::new(|engine, execution_id| {
            Box::pin(async move {
                match engine.payload::<K>(&execution_id).await {
                    Ok(payload) => {
                        payload.map(|payload| payload.row(&execution_id))
                    }
                    Err(error) => {
                        tracing::error!(
                            execution_id,
                            "Could not read an install's payload: {error}"
                        );
                        Some(unreadable(K::NAME, execution_id, error))
                    }
                }
            })
        });
        self.describers
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(K::TAG, describe);
    }

    pub(crate) fn progress(&self, execution_id: &str) -> RunProgress {
        RunProgress {
            execution_id: execution_id.to_owned(),
            runs: self.clone(),
            published: Arc::default(),
        }
    }

    /// The step a run is at, for the error of a step that failed.
    pub(super) fn phase(&self, execution_id: &str) -> InstallPhaseId {
        self.row(execution_id)
            .map_or(InstallPhaseId::PreparingInstance, |row| row.phase)
    }

    /// Matches the list to rsfx's runs: a finished run leaves, one a restart found joins from its
    /// payload, and a listed run takes rsfx's status. Publishes only when the list moved.
    pub(super) async fn follow(
        &self,
        engine: &WorkflowEngine,
        live: &BTreeMap<String, LiveRun>,
    ) {
        let listed = self.rows.get();
        let mut found = BTreeMap::new();
        for (id, run) in live {
            if !listed.contains_key(id)
                && let Some(row) = self.read(engine, run).await
            {
                found.insert(id.clone(), row);
            }
        }
        // The rows read now, not `listed`: a run may have begun or moved while payloads were read.
        self.rows.update_some(|rows| {
            // Newer than what is followed: a Core starts a server whose run leaves the list.
            let live = engine.runs().get();
            let mut next = rows.clone();
            for (id, row) in found {
                next.entry(id).or_insert(row);
            }
            next.retain(|id, _| live.contains_key(id));
            for (id, row) in &mut next {
                row.status = status(&live[id].status, row.phase.clone());
            }
            (next != *rows).then_some(next)
        });
    }

    /// The row of a run this list has not seen. rsfx lists registered workflows only.
    async fn read(
        &self,
        engine: &WorkflowEngine,
        run: &LiveRun,
    ) -> Option<WorkflowRun> {
        let describe = self
            .describers
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .get(run.workflow)
            .cloned()?;
        describe(engine.clone(), run.execution_id.clone()).await
    }
}

/// A run whose payload cannot be read stays listed, so it can still be cancelled.
fn unreadable(
    workflow: WorkflowName,
    execution_id: String,
    error: impl fmt::Display,
) -> WorkflowRun {
    WorkflowRun {
        execution_id,
        workflow,
        instance_id: None,
        title: "Install".to_owned(),
        icon: None,
        status: WorkflowStatus::Failed {
            error: InstallFailed {
                phase: InstallPhaseId::PreparingInstance,
                kind: EngineFailureKind::Internal,
                cause: Json(serde_json::Value::String(error.to_string())),
            },
        },
        phase: InstallPhaseId::PreparingInstance,
        details: InstallPhaseDetails::Empty {},
        progress: None,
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
    pub(crate) fn execution_id(&self) -> &str {
        &self.execution_id
    }

    /// Content downloaded so far.
    pub(crate) fn downloading(
        &self,
        current: u64,
        total: u64,
        secondary: Option<crate::install::InstallProgressSecondary>,
    ) {
        self.update(
            Phase::DownloadingContent,
            Some(Progress {
                current,
                total,
                secondary,
            }),
            Details::Empty,
        );
    }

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
        self.runs.rows.update(|rows| {
            if let Some(row) = rows.get_mut(&self.execution_id) {
                row.phase = phase_id(phase);
                row.details = phase_details(details);
                row.progress = progress.map(install_progress);
            }
        });
    }
}

pub(super) fn phase_id(phase: Phase) -> InstallPhaseId {
    match phase {
        Phase::PreparingInstance => InstallPhaseId::PreparingInstance,
        Phase::ResolvingPack => InstallPhaseId::ResolvingPack,
        Phase::DownloadingPackFile => InstallPhaseId::DownloadingPackFile,
        Phase::ReadingPackManifest => InstallPhaseId::ReadingPackManifest,
        Phase::DownloadingContent => InstallPhaseId::DownloadingContent,
        Phase::ExtractingOverrides => InstallPhaseId::ExtractingOverrides,
        Phase::ResolvingMinecraft => InstallPhaseId::ResolvingMinecraft,
        Phase::ResolvingLoader => InstallPhaseId::ResolvingLoader,
        Phase::PreparingJava => InstallPhaseId::PreparingJava,
        Phase::DownloadingMinecraft => InstallPhaseId::DownloadingMinecraft,
        Phase::RunningLoaderProcessors => {
            InstallPhaseId::RunningLoaderProcessors
        }
        Phase::Finalizing => InstallPhaseId::Finalizing,
        Phase::RollingBack => InstallPhaseId::RollingBack,
    }
}

pub(super) fn phase_details(details: Details) -> InstallPhaseDetails {
    match details {
        Details::Empty => InstallPhaseDetails::Empty {},
        Details::Instance { name } => InstallPhaseDetails::Instance { name },
        Details::Minecraft {
            game_version,
            loader,
        } => InstallPhaseDetails::Minecraft {
            game_version,
            loader: crate::rpc::shared::loader(loader),
        },
        Details::Java {
            major_version,
            step,
        } => InstallPhaseDetails::Java {
            major_version,
            step: java_step(step),
        },
        Details::Modpack {
            project_id,
            version_id,
            title,
        } => InstallPhaseDetails::Modpack {
            project_id,
            version_id,
            title,
        },
        Details::Import {
            launcher_type,
            instance_folder,
        } => InstallPhaseDetails::Import {
            launcher_type: launcher(launcher_type),
            instance_folder,
        },
    }
}

fn java_step(step: JavaStep) -> InstallJavaStep {
    match step {
        JavaStep::Resolving => InstallJavaStep::Resolving,
        JavaStep::FetchingMetadata => InstallJavaStep::FetchingMetadata,
        JavaStep::Downloading => InstallJavaStep::Downloading,
        JavaStep::Extracting => InstallJavaStep::Extracting,
        JavaStep::Validating => InstallJavaStep::Validating,
    }
}

fn launcher(
    launcher: crate::api::pack::import::ImportLauncherType,
) -> ImportLauncherType {
    use crate::api::pack::import::ImportLauncherType as Launcher;
    match launcher {
        Launcher::MultiMC => ImportLauncherType::MultiMC,
        Launcher::PrismLauncher => ImportLauncherType::PrismLauncher,
        Launcher::ATLauncher => ImportLauncherType::ATLauncher,
        Launcher::GDLauncher => ImportLauncherType::GDLauncher,
        Launcher::Curseforge => ImportLauncherType::Curseforge,
        Launcher::Unknown => ImportLauncherType::Unknown,
    }
}

fn install_progress(progress: Progress) -> InstallProgress {
    InstallProgress {
        current: progress.current,
        total: progress.total,
        secondary: progress.secondary.map(|secondary| {
            InstallProgressSecondary {
                current: secondary.current,
                total: secondary.total,
            }
        }),
    }
}
