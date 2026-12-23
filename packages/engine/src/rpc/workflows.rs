use futures::{Stream, StreamExt};
use rsfx::rpc::{
    Failure, MiddlewareKey, RpcContext, RpcMiddleware, RpcServerBuilder,
};
use rsfx::workflow::Workflow;

use super::engine_rpcs::{
    ApplyShareDiscard, ApplyShareDiscardError, ApplyShareError,
    ApplyShareResume, BulkUpdateContentDiscard, BulkUpdateContentDiscardError,
    BulkUpdateContentError, BulkUpdateContentResume, CancelWorkflow,
    CopyInstanceDiscard, CopyInstanceResume, CreateInstanceDiscard,
    CreateInstanceResume, CreateModpackInstanceDiscard,
    CreateModpackInstanceResume, CreateSharedInstanceDiscard,
    CreateSharedInstanceResume, ImportInstanceDiscard, ImportInstanceResume,
    InstallExistingInstanceDiscard, InstallExistingInstanceDiscardError,
    InstallExistingInstanceError, InstallExistingInstanceResume,
    InstallPackToExistingInstanceDiscard,
    InstallPackToExistingInstanceDiscardError,
    InstallPackToExistingInstanceError, InstallPackToExistingInstanceResume,
    WatchWorkflows,
};
use super::shared::{die, fail};
use super::{
    EngineError, EngineRpcs, Forbidden, Handlers, SessionEnded, streams, unary,
};
use crate::workflows::Kind;

rsfx::import!({
    ApplyShare, BulkUpdateContent, CreateInstance, CreateModpackInstance,
    CreateSharedInstance,
    HostAccess,
    CopyInstance, ImportInstance, InstallExistingInstance, InstallPackToExistingInstance, InstanceRunning,
    EarlierInstallFailed,
    InstallFailed, WorkflowRun, WorkflowRunNotFound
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
            create_modpack_instance,
            create_modpack_instance_discard,
            create_modpack_instance_resume,
            create_shared_instance,
            create_shared_instance_discard,
            create_shared_instance_resume,
            import_instance,
            import_instance_discard,
            import_instance_resume,
            copy_instance,
            copy_instance_discard,
            copy_instance_resume,
            install_existing_instance,
            install_existing_instance_discard,
            install_existing_instance_resume,
            install_pack_to_existing_instance,
            install_pack_to_existing_instance_discard,
            install_pack_to_existing_instance_resume,
            apply_share,
            apply_share_discard,
            apply_share_resume,
            bulk_update_content,
            bulk_update_content_discard,
            bulk_update_content_resume,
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

impl Handlers {
    async fn create_instance(
        &self,
        super::engine_rpcs::CreateInstance(payload): super::engine_rpcs::CreateInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.execute(payload).await
    }

    async fn create_instance_discard(
        &self,
        CreateInstanceDiscard(payload): CreateInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.execute_discard(payload).await
    }

    async fn create_instance_resume(
        &self,
        CreateInstanceResume { execution_id }: CreateInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<CreateInstance>(&execution_id).await
    }

    async fn create_modpack_instance(
        &self,
        super::engine_rpcs::CreateModpackInstance(payload): super::engine_rpcs::CreateModpackInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.execute(payload).await
    }

    async fn create_modpack_instance_discard(
        &self,
        CreateModpackInstanceDiscard(payload): CreateModpackInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.execute_discard(payload).await
    }

    async fn create_modpack_instance_resume(
        &self,
        CreateModpackInstanceResume { execution_id }: CreateModpackInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<CreateModpackInstance>(&execution_id).await
    }

    async fn create_shared_instance(
        &self,
        super::engine_rpcs::CreateSharedInstance(payload): super::engine_rpcs::CreateSharedInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.execute(payload).await
    }

    async fn create_shared_instance_discard(
        &self,
        CreateSharedInstanceDiscard(payload): CreateSharedInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.execute_discard(payload).await
    }

    async fn create_shared_instance_resume(
        &self,
        CreateSharedInstanceResume { execution_id }: CreateSharedInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<CreateSharedInstance>(&execution_id).await
    }

    async fn import_instance(
        &self,
        super::engine_rpcs::ImportInstance(payload): super::engine_rpcs::ImportInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.execute(payload).await
    }

    async fn import_instance_discard(
        &self,
        ImportInstanceDiscard(payload): ImportInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.execute_discard(payload).await
    }

    async fn import_instance_resume(
        &self,
        ImportInstanceResume { execution_id }: ImportInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<ImportInstance>(&execution_id).await
    }

    async fn copy_instance(
        &self,
        super::engine_rpcs::CopyInstance(payload): super::engine_rpcs::CopyInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallFailed>> {
        self.execute(payload).await
    }

    async fn copy_instance_discard(
        &self,
        CopyInstanceDiscard(payload): CopyInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<rsfx::Never>> {
        self.execute_discard(payload).await
    }

    async fn copy_instance_resume(
        &self,
        CopyInstanceResume { execution_id }: CopyInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<CopyInstance>(&execution_id).await
    }

    async fn install_existing_instance(
        &self,
        super::engine_rpcs::InstallExistingInstance(payload): super::engine_rpcs::InstallExistingInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallExistingInstanceError>> {
        self.refuse_busy(&payload).await?;
        self.execute(payload).await.map_err(Failure::widen)
    }

    async fn install_existing_instance_discard(
        &self,
        InstallExistingInstanceDiscard(payload): InstallExistingInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<InstallExistingInstanceDiscardError>> {
        self.refuse_busy(&payload).await?;
        self.execute_discard(payload).await
    }

    async fn install_existing_instance_resume(
        &self,
        InstallExistingInstanceResume { execution_id }: InstallExistingInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<InstallExistingInstance>(&execution_id).await
    }

    async fn install_pack_to_existing_instance(
        &self,
        super::engine_rpcs::InstallPackToExistingInstance(payload): super::engine_rpcs::InstallPackToExistingInstance,
        _: RpcContext,
    ) -> Result<(), Failure<InstallPackToExistingInstanceError>> {
        self.refuse_busy(&payload).await?;
        self.execute(payload).await.map_err(Failure::widen)
    }

    async fn install_pack_to_existing_instance_discard(
        &self,
        InstallPackToExistingInstanceDiscard(payload): InstallPackToExistingInstanceDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<InstallPackToExistingInstanceDiscardError>>
    {
        self.refuse_busy(&payload).await?;
        self.execute_discard(payload).await
    }

    async fn install_pack_to_existing_instance_resume(
        &self,
        InstallPackToExistingInstanceResume { execution_id }: InstallPackToExistingInstanceResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<InstallPackToExistingInstance>(&execution_id)
            .await
    }

    async fn apply_share(
        &self,
        super::engine_rpcs::ApplyShare(payload): super::engine_rpcs::ApplyShare,
        _: RpcContext,
    ) -> Result<(), Failure<ApplyShareError>> {
        self.refuse_busy(&payload).await?;
        self.execute(payload).await.map_err(Failure::widen)
    }

    async fn apply_share_discard(
        &self,
        ApplyShareDiscard(payload): ApplyShareDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<ApplyShareDiscardError>> {
        self.refuse_busy(&payload).await?;
        self.execute_discard(payload).await
    }

    async fn apply_share_resume(
        &self,
        ApplyShareResume { execution_id }: ApplyShareResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<ApplyShare>(&execution_id).await
    }

    async fn bulk_update_content(
        &self,
        super::engine_rpcs::BulkUpdateContent(payload): super::engine_rpcs::BulkUpdateContent,
        _: RpcContext,
    ) -> Result<(), Failure<BulkUpdateContentError>> {
        self.refuse_busy(&payload).await?;
        self.execute(payload).await.map_err(Failure::widen)
    }

    async fn bulk_update_content_discard(
        &self,
        BulkUpdateContentDiscard(payload): BulkUpdateContentDiscard,
        _: RpcContext,
    ) -> Result<String, Failure<BulkUpdateContentDiscardError>> {
        self.refuse_busy(&payload).await?;
        self.execute_discard(payload).await
    }

    async fn bulk_update_content_resume(
        &self,
        BulkUpdateContentResume { execution_id }: BulkUpdateContentResume,
        _: RpcContext,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.resume::<BulkUpdateContent>(&execution_id).await
    }

    async fn execute<K: Kind>(
        &self,
        payload: K,
    ) -> Result<(), Failure<InstallFailed>> {
        self.start(&payload).await?;
        Ok(self.engine.workflows.engine.execute(payload).await?)
    }

    async fn execute_discard<K: Kind, E>(
        &self,
        payload: K,
    ) -> Result<String, Failure<E>> {
        self.start(&payload).await?;
        Ok(self.engine.workflows.engine.execute_discard(payload).await)
    }

    async fn resume<K: Kind>(
        &self,
        execution_id: &str,
    ) -> Result<(), Failure<rsfx::Never>> {
        self.owned::<K, _>(execution_id).await?;
        self.engine.workflows.engine.resume(execution_id).await;
        Ok(())
    }

    /// Refuses a new run while its instance's game is open, or while an earlier run on it failed
    /// and waits. A retry of a run that started joins it instead; the run's own step refuses the
    /// game opened in between.
    async fn refuse_busy<K: Kind, E>(
        &self,
        payload: &K,
    ) -> Result<(), Failure<E>>
    where
        E: From<InstanceRunning> + From<EarlierInstallFailed>,
    {
        let workflows = &self.engine.workflows.engine;
        let execution_id = workflows.execution_id(payload);
        if workflows
            .payload::<K>(&execution_id)
            .await
            .map_err(die)?
            .is_some()
        {
            return Ok(());
        }
        let instance_id = payload.instance_id().to_owned();
        let running = crate::state::instance_has_running_process(
            &instance_id,
            &self.engine,
        )
        .await
        .map_err(|error| die(format!("{error:#}")))?;
        if running {
            return Err(fail(InstanceRunning { instance_id }));
        }
        if self.engine.workflows.runs.paused(&instance_id) {
            return Err(fail(EarlierInstallFailed { instance_id }));
        }
        Ok(())
    }

    async fn start<K: Kind, E>(&self, payload: &K) -> Result<(), Failure<E>> {
        self.engine
            .workflows
            .begin(&self.engine, payload)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }

    /// Resume has no error of its own in Effect's proxy, so a run of another workflow is a defect.
    async fn owned<W: Workflow, E>(
        &self,
        execution_id: &str,
    ) -> Result<(), Failure<E>> {
        match self
            .engine
            .workflows
            .engine
            .payload::<W>(execution_id)
            .await
        {
            Ok(Some(_)) => Ok(()),
            Ok(None) => {
                Err(die(format!("no {} run is {execution_id}", W::TAG)))
            }
            Err(error) => Err(die(error)),
        }
    }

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
        let remote = self.engine.side == shared::Side::Server;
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
