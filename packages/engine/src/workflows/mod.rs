//! The engine's installs as Effect workflows (`contracts/src/engine/workflows.ts`), which rsfx
//! runs and stores in the host's database. A run the process's end stopped continues once the
//! engine opens again.

mod apply_share;
mod backup;
mod bulk_update_content;
mod copy_instance;
mod create_instance;
mod create_modpack_instance;
mod create_shared_instance;
mod host;
mod import_instance;
mod install_existing_instance;
mod install_pack_to_existing_instance;
mod new_instance;
mod runs;
#[cfg(any(test, feature = "testing"))]
pub mod stub;

use std::future::{Future, ready};
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::{FutureExt, StreamExt};
use rsfx::schedule::Schedule;
use rsfx::sql_sqlite::SqliteClient;
use rsfx::workflow::{
    SUSPEND_ON_COMPENSATION_FAILURE, Workflow, WorkflowEngine, WorkflowInstance,
};
use tokio::sync::watch;

pub use self::host::{
    Unfinished, apply_followed_share, applying_share, between, cancel, idle,
    install_existing_instance, install_pack_file, installing,
    installing_minecraft, resumed, settled,
};
pub(crate) use self::runs::{RunProgress, Runs};
use crate::Engine;
use crate::install::control::CURRENT_INSTALL;

rsfx::import!({
    ApplyShare, BulkUpdateContent, CreateInstance, CreateModpackInstance, CreateSharedInstance,
    CopyInstance, ImportInstance, InstallExistingInstance, InstallFailed,
    InstallPackToExistingInstance, ServerProjectLink, WorkflowName, WorkflowRun,
    WorkflowStatus
} from "@amberite/contracts/engine");

/// The link a new instance starts with: the server project it plays, or none.
fn link(link: Option<ServerProjectLink>) -> ::instances::InstanceLink {
    use ::instances::InstanceLink;
    match link {
        None => InstanceLink::Unmanaged,
        Some(ServerProjectLink::ServerProject { project_id }) => {
            InstanceLink::ServerProject { project_id }
        }
        Some(ServerProjectLink::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        }) => InstanceLink::ServerProjectModpack {
            server_project_id,
            content_project_id,
            content_version_id,
        },
    }
}

pub(crate) struct Workflows {
    pub(crate) engine: WorkflowEngine,
    pub(crate) runs: Runs,
    /// Whether `runs` holds the runs a stopped process left, which wake before all are listed.
    listed: watch::Sender<bool>,
    /// Dropped with the engine, which ends the task that follows rsfx's runs.
    open: watch::Sender<()>,
}

impl Workflows {
    pub(crate) async fn new(pool: &SqliteClient) -> crate::Result<Self> {
        Ok(Self {
            engine: WorkflowEngine::make(pool.clone()).await?,
            runs: Runs::default(),
            listed: watch::Sender::new(false),
            open: watch::Sender::new(()),
        })
    }

    /// Registers every workflow, which replays the runs a stopped process left, resets the
    /// install stages no run will finish, then keeps `runs` in step with rsfx's.
    pub(crate) async fn start(engine: &Arc<Engine>) {
        register::<CreateInstance>(engine).await;
        register::<CreateModpackInstance>(engine).await;
        register::<CreateSharedInstance>(engine).await;
        register::<ImportInstance>(engine).await;
        register::<CopyInstance>(engine).await;
        register::<InstallExistingInstance>(engine).await;
        register::<InstallPackToExistingInstance>(engine).await;
        register::<ApplyShare>(engine).await;
        register::<BulkUpdateContent>(engine).await;
        let live = engine.workflows.engine.runs().get();
        engine
            .workflows
            .runs
            .follow(&engine.workflows.engine, &live)
            .await;
        engine.workflows.listed.send_replace(true);
        if let Err(error) =
            crate::install::recovery::reset_orphaned_install_stages(engine)
                .await
        {
            tracing::error!(
                "Could not reset orphaned install stages: {error:#}"
            );
        }
        let open = engine.workflows.open.subscribe();
        tokio::spawn(follow(Arc::downgrade(engine), open));
    }

    /// Lists a new run before it is called, so a cancel right after finds it. A run that makes
    /// its instance must take a free id: cancelling the run deletes the instance, unless it has
    /// a world. No run starts while its instance runs, or while an earlier one on it failed and
    /// waits.
    pub(crate) async fn begin<K: Kind>(
        &self,
        engine: &Engine,
        payload: &K,
    ) -> crate::Result<()> {
        if K::MAKES_INSTANCE {
            let id = payload.instance_id();
            let taken = ::instances::adapters::sqlite::instance_rows::get_instance_by_id(
                id,
                &engine.pool,
            )
            .await?;
            if taken.is_some() {
                return Err(crate::ErrorKind::InputError(format!(
                    "instance id {id} is already in use"
                ))
                .into());
            }
        }
        if self.runs.paused(payload.instance_id()) {
            return Err(crate::ErrorKind::InstallPaused.into());
        }
        let execution_id = self.engine.execution_id(payload);
        let row = payload.row(&execution_id);
        engine.unless_running(payload.instance_id(), || self.runs.begin(row))
    }

    /// Cancels the runs working on `instance_id`, without waiting for them: the caller may be
    /// one of their compensations.
    pub(crate) async fn cancel_for_instance(&self, instance_id: &str) {
        for execution_id in self.runs.for_instance(instance_id) {
            self.engine.interrupt_unsafe(&execution_id).await;
        }
    }
}

/// One install workflow: its payload, the row the download manager shows, and its steps.
pub(crate) trait Kind:
    Workflow<Success = (), Error = InstallFailed> + Clone + Send + Sync + 'static
{
    const NAME: WorkflowName;

    /// A run that makes its instance takes a free id, and cancelling it deletes the instance,
    /// unless it has a world.
    const MAKES_INSTANCE: bool = true;

    fn key(&self) -> String;

    /// Each run holds this instance's install lock.
    fn instance_id(&self) -> &str;

    fn row(&self, execution_id: &str) -> WorkflowRun;

    fn run(
        self,
        engine: Arc<Engine>,
        workflow: WorkflowInstance<Self>,
        steps: Steps,
    ) -> impl Future<Output = Result<(), InstallFailed>> + Send;
}

async fn register<K: Kind>(engine: &Arc<Engine>) {
    // The contract's `install` sets it, so a cleanup that fails waits for a retry.
    assert!(
        K::ANNOTATIONS.contains(&(SUSPEND_ON_COMPENSATION_FAILURE, "true")),
        "{} is not made with `install` in its contract",
        K::TAG
    );
    engine.workflows.runs.describe::<K>();
    let weak = Arc::downgrade(engine);
    engine
        .workflows
        .engine
        .register(K::key, move |payload: K, workflow| {
            let weak = weak.clone();
            async move {
                // `CaptureDefects: false`: the run saves nothing, so the next engine replays it.
                let Some(engine) = weak.upgrade() else {
                    rsfx::die("the engine closed while an install ran")
                };
                let instance_id = payload.instance_id().to_owned();
                let execution_id = workflow.execution_id().to_owned();
                let runs = engine.workflows.runs.clone();
                runs.begin(payload.row(&execution_id));
                let steps = Steps { runs, execution_id };
                let mut listed = engine.workflows.listed.subscribe();
                let _ = listed.wait_for(|listed| *listed).await;
                engine.server_stopped(&instance_id).await;
                loop {
                    let turn = engine.instance_locks.install(
                        &instance_id,
                        take_turn(&engine, &workflow, &steps, &payload),
                    );
                    let Some(first) = turn.await? else {
                        return Ok(());
                    };
                    let settled = |runs: &Runs| {
                        let status = runs.status(&first);
                        (!matches!(status, Some(WorkflowStatus::Running {})))
                            .then_some(())
                    };
                    steps.runs.until(settled).await;
                }
            }
        })
        .await;
}

/// Runs `payload`, holding its instance's install lock, or answers the run that must end first.
async fn take_turn<K: Kind>(
    engine: &Arc<Engine>,
    workflow: &WorkflowInstance<K>,
    steps: &Steps,
    payload: &K,
) -> Result<Option<String>, InstallFailed> {
    let (instance_id, owner) = (payload.instance_id(), &steps.execution_id);
    let begin = backup::begin(engine, instance_id, owner);
    if let Some(first) = steps.step(begin).await? {
        return Ok(Some(first));
    }
    // Registered first, so it runs once every other cleanup has. One that died left changes for the
    // next cancel to undo, so the run keeps the instance.
    let (undo, id) = (Arc::clone(engine), owner.clone());
    workflow
        .with_compensation(
            ready(Ok::<_, InstallFailed>(())),
            |(), cause| async move {
                if !cause.has_dies() {
                    let end = || backup::end(&undo, &id);
                    cleanup("end a cancelled install", end).await;
                }
            },
        )
        .await?;
    // Boxed, as install stages are: their futures outgrow a test thread's stack.
    Box::pin(payload.clone().run(
        Arc::clone(engine),
        workflow.clone(),
        steps.clone(),
    ))
    .await?;
    let installed = installed(engine, instance_id);
    workflow
        .activity("installed", steps.step(installed))
        .await?;
    if let Err(error) = backup::end(engine, owner).await {
        tracing::warn!("Could not remove an install's mark: {error:#}");
    }
    Ok(None)
}

/// Every install ends here: Minecraft's install leaves the
/// instance at `minecraft_installing` when it reports to a run.
async fn installed(engine: &Engine, instance_id: &str) -> crate::Result<()> {
    ::instances::commands::set_instance_install_stage(
        instance_id,
        ::instances::InstanceInstallStage::Installed,
        &engine.pool,
    )
    .await?;
    engine.hooks().installed(engine, instance_id).await;
    ::instances::changes::instance(&engine.pool, instance_id);
    Ok(())
}

/// A compensation's work, which Effect gives no way to fail: it tries a few times, to ride out a
/// file another program holds for a moment, then dies, which leaves the run waiting as failed
/// until a resume or a cancel runs it again.
pub(super) async fn cleanup<F>(what: &str, mut work: impl FnMut() -> F)
where
    F: Future<Output = crate::Result<()>>,
{
    let tries = Schedule::exponential(Duration::from_millis(250))
        .max(Schedule::recurs(3));
    let tried = rsfx::retry(
        || {
            let tried = work();
            async move {
                tried.await.inspect_err(|error| {
                    tracing::warn!("Could not {what}: {error:#}");
                })
            }
        },
        tries,
    )
    .await;
    if let Err(error) = tried {
        rsfx::die(format!("Could not {what}: {error:#}"));
    }
}

/// What a run's steps report to its row.
#[derive(Clone)]
pub(crate) struct Steps {
    runs: Runs,
    execution_id: String,
}

impl Steps {
    pub(super) fn progress(&self) -> RunProgress {
        self.runs.progress(&self.execution_id)
    }

    /// An install step, failing with the phase it reached.
    pub(super) fn step<T>(
        &self,
        work: impl Future<Output = crate::Result<T>> + Send,
    ) -> impl Future<Output = Result<T, InstallFailed>> + Send {
        let steps = self.clone();
        async move {
            ::instances::io::before_change();
            let done = CURRENT_INSTALL.scope((), Box::pin(work)).await;
            // Between the step's work and its place in the run's journal.
            ::instances::io::before_change();
            done.map_err(|error| {
                tracing::warn!("Install step failed: {error:#}");
                InstallFailed {
                    phase: steps.runs.phase(&steps.execution_id),
                    kind: crate::rpc::failure_kind(&error),
                    cause: crate::failure::cause(&error),
                }
            })
        }
    }
}

/// Keeps `runs` in step with rsfx's until the engine drops, starting again after a panic.
async fn follow(engine: Weak<Engine>, mut open: watch::Receiver<()>) {
    let following = rsfx::retry(
        || async {
            let Some(changes) = engine
                .upgrade()
                .map(|engine| engine.workflows.engine.runs().changes())
            else {
                return Ok(());
            };
            AssertUnwindSafe(follow_changes(&engine, changes))
                .catch_unwind()
                .await
                .map_err(|_| {
                    tracing::error!(
                        "The install list stopped on a panic; following it again"
                    );
                })
        },
        Schedule::spaced(Duration::from_secs(1)),
    );
    let closed = async { while open.changed().await.is_ok() {} };
    tokio::select! {
        _ = following => {}
        () = closed => {}
    }
}

async fn follow_changes(
    engine: &Weak<Engine>,
    mut changes: impl futures::Stream<
        Item = std::collections::BTreeMap<String, rsfx::workflow::WorkflowRun>,
    > + Unpin,
) {
    while let Some(live) = changes.next().await {
        let Some(engine) = engine.upgrade() else {
            return;
        };
        engine
            .workflows
            .runs
            .follow(&engine.workflows.engine, &live)
            .await;
    }
}
