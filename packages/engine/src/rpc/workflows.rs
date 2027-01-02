use std::sync::Arc;

use futures::{Stream, StreamExt};
use rsfx::rpc::{
    Failure, MiddlewareKey, RpcContext, RpcMiddleware, RpcServerBuilder,
};
use rsfx::workflow::{BeforeStart, workflow_proxy};

use super::engine_rpcs::{self, CancelWorkflow, WatchWorkflows};
use super::shared::{die, fail};
use super::{
    EngineError, EngineRpcs, Forbidden, Handlers, SessionEnded, streams, unary,
};
use crate::workflows::Kind;
use crate::{Engine, ErrorKind, Host};

rsfx::import!({
    EarlierInstallFailed, HostAccess, InstanceRunning, WorkflowRun, WorkflowRunNotFound
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let workflows = &rpc.engine.workflows.engine;
    let list = List(Arc::clone(&rpc.engine));
    let unless_busy = UnlessBusy(list.clone());
    let builder = builder
        .provide::<HostAccess>(RequireHost(rpc.clone()))
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::CreateInstance),
            list.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::CreateModpackInstance),
            list.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::CreateSharedInstance),
            list.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::ImportInstance),
            list.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::CopyInstance),
            list,
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::InstallExistingInstance),
            unless_busy.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::InstallPackToExistingInstance),
            unless_busy.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::ApplyShare),
            unless_busy.clone(),
        )
        .workflow_with(
            workflows,
            workflow_proxy!(engine_rpcs::BulkUpdateContent),
            unless_busy,
        );
    let builder = unary!(builder, rpc, [cancel_workflow]);
    streams!(builder, rpc, [watch_workflows])
}

/// The contract's `HostAccess`, for the workflows' calls.
struct RequireHost(Handlers);

impl RpcMiddleware for RequireHost {
    type Error = <HostAccess as MiddlewareKey>::Error;

    async fn call(&self, call: &mut RpcContext) -> Result<(), Self::Error> {
        match self.0.host(call).await {
            Ok(_) => Ok(()),
            Err(EngineError::SessionEnded(error)) => Err(error.into()),
            Err(EngineError::Forbidden(error)) => Err(error.into()),
            Err(error) => {
                tracing::warn!("Could not check a workflow caller: {error:?}");
                Err(Forbidden {
                    message: "Amberite could not check who is calling."
                        .to_owned(),
                }
                .into())
            }
        }
    }
}

/// Lists a new run before it starts, so a cancel right after finds it.
#[derive(Clone)]
struct List(Arc<Engine>);

impl<K: Kind, E> BeforeStart<K, E> for List {
    async fn before_start(&self, payload: &K) -> Result<(), Failure<E>> {
        self.0
            .workflows
            .begin(&self.0, payload)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }
}

/// As [`List`], but says why when a new run is refused: its instance runs, or an earlier run on it
/// failed and waits. The run's own step refuses a game opened in between.
#[derive(Clone)]
struct UnlessBusy(List);

impl<K, E> BeforeStart<K, E> for UnlessBusy
where
    K: Kind,
    E: From<InstanceRunning> + From<EarlierInstallFailed>,
{
    async fn before_start(&self, payload: &K) -> Result<(), Failure<E>> {
        let List(engine) = &self.0;
        let begun = engine.workflows.begin(engine, payload).await;
        begun.map_err(|error| {
            let instance_id = payload.instance_id().to_owned();
            match error.downcast_ref::<ErrorKind>() {
                Some(ErrorKind::InstanceRunning) => {
                    fail(instance_running(engine, instance_id))
                }
                Some(ErrorKind::InstallPaused) => {
                    fail(EarlierInstallFailed { instance_id })
                }
                _ => die(format!("{error:#}")),
            }
        })
    }
}

pub(super) fn instance_running(
    engine: &Engine,
    instance_id: String,
) -> InstanceRunning {
    InstanceRunning {
        instance_id,
        is_server: engine.host == Host::Core,
    }
}

impl Handlers {
    async fn cancel_workflow(
        &self,
        CancelWorkflow { execution_id }: CancelWorkflow,
        _: RpcContext,
    ) -> Result<(), Failure<WorkflowRunNotFound>> {
        let workflows = &self.engine.workflows.engine;
        if !workflows.runs().get().contains_key(&execution_id) {
            return Err(fail(WorkflowRunNotFound { execution_id }));
        }
        workflows.interrupt_unsafe(&execution_id).await;
        Ok(())
    }

    fn watch_workflows(
        &self,
        _: WatchWorkflows,
        _: RpcContext,
    ) -> impl Stream<Item = Result<Vec<WorkflowRun>, Failure<SessionEnded>>>
    + Send
    + use<> {
        // A run's icon is a path on this machine, which a Core's callers cannot open.
        let remote = self.engine.host == crate::Host::Core;
        self.engine.workflows.runs.changes().map(move |mut runs| {
            if remote {
                for run in &mut runs {
                    run.icon = None;
                }
            }
            Ok(runs)
        })
    }
}
