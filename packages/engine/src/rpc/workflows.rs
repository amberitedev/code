use std::future::ready;

use futures::{Stream, StreamExt, stream};
use rsfx::MapChange;
use rsfx::rpc::{
    Failure, MiddlewareKey, RpcContext, RpcMiddleware, RpcServerBuilder,
};

use super::engine_rpcs::{
    CancelWorkflow, CancelWorkflowError, CreateInstanceDiscard,
    CreateInstanceResume, WatchWorkflows, WatchWorkflowsError,
};
use super::shared::{die, fail};
use super::{EngineError, EngineRpcs, Forbidden, Handlers, streams, unary};
use crate::state::instances::adapters::sqlite::instance_rows;

rsfx::import!({
    CreateInstance, HostAccess, InstallFailed, WorkflowRun,
    WorkflowRunNotFound
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = builder.provide::<HostAccess>(RequireHost(rpc.clone()));
    let builder = unary!(
        builder,
        rpc,
        [
            create_instance,
            create_instance_discard,
            create_instance_resume,
            cancel_workflow
        ]
    );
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
            Err(error) => Err(Forbidden {
                message: format!("{error:?}"),
            }
            .into()),
        }
    }
}

impl Handlers {
    async fn create_instance(
        &self,
        super::engine_rpcs::CreateInstance(payload): super::engine_rpcs::CreateInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.unclaimed(&payload).await?;
        Ok(self.engine.workflows.engine.execute(payload).await?)
    }

    async fn create_instance_discard(
        &self,
        CreateInstanceDiscard(payload): CreateInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.unclaimed(&payload).await?;
        Ok(self.engine.workflows.engine.execute_discard(payload).await)
    }

    async fn create_instance_resume(
        &self,
        CreateInstanceResume { execution_id }: CreateInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.engine.workflows.engine.resume(&execution_id).await;
        Ok(())
    }

    /// A new run's instance id must be free: cancelling the run deletes the instance. A run
    /// that has started owns it already.
    async fn unclaimed<E>(
        &self,
        payload: &CreateInstance,
    ) -> Result<(), Failure<E>> {
        let workflows = &self.engine.workflows.engine;
        let execution = workflows.execution_id(payload);
        if workflows
            .payload::<CreateInstance>(&execution)
            .await
            .is_some()
        {
            return Ok(());
        }
        let id = &payload.instance_id;
        let taken = instance_rows::get_instance_by_id(id, &self.engine.pool)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        match taken {
            Some(_) => Err(die(format!("instance id {id} is already in use"))),
            None => Ok(()),
        }
    }

    async fn cancel_workflow(
        &self,
        CancelWorkflow { execution_id }: CancelWorkflow,
        call: RpcContext,
    ) -> Result<(), Failure<CancelWorkflowError>> {
        self.on_host(&call).await?;
        if !self.engine.workflows.runs.contains(&execution_id) {
            return Err(fail(WorkflowRunNotFound { execution_id }));
        }
        self.engine
            .workflows
            .engine
            .interrupt_unsafe(&execution_id)
            .await;
        Ok(())
    }

    fn watch_workflows(
        &self,
        _: WatchWorkflows,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<
            MapChange<WorkflowRun, String>,
            Failure<WatchWorkflowsError>,
        >,
    > + Send
    + use<> {
        let rpc = self.clone();
        let changes = async move {
            rpc.on_host(&call).await?;
            Ok(rpc.engine.workflows.runs.changes())
        };
        stream::once(changes).flat_map(|made| match made {
            Ok(changes) => changes.map(Ok).left_stream(),
            Err(error) => stream::once(ready(Err(error))).right_stream(),
        })
    }
}
