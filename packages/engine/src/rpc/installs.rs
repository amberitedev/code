use std::future::ready;

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Rpc, RpcContext, RpcServerBuilder};
use uuid::Uuid;

use super::engine_rpcs::{
    AcceptPendingSharedInstanceInvite, AcceptSharedInstanceInvite,
    CancelInstallJob, DeleteSharedInstanceVersion, DismissInstallJob,
    DuplicateInstance, GetInstallJob, GetInstallJobSupportDetails,
    GetInstallJobSupportPasteUrl, GetSharedHistorySettings,
    GetSharedInstanceHistory, GetSharedInstanceInstallPreview,
    GetSharedInstanceInvitePreview, GetSharedInstanceUpdatePreview,
    InstallInstance, InstallSharedInstance, ListInstallJobs, PauseInstallJob,
    RestoreSharedInstanceVersion, ResumeInstallJob, RetryInstallJob,
    SetInstallJobSupportPasteUrl, SetSharedHistoryKept, UpdateInstanceContent,
    UpdateSharedInstance, WatchInstallJobs,
};
use super::events::{Received, allowed_with, receive};
use super::shared::{modrinth, to_wire};
use super::{
    EngineError, EngineRpcs, Handlers, failed, invalid_input, streams, unary,
};
use crate::access::Caller;
use crate::install::{
    self, InstallJobSnapshot as Job,
    model::{ContentUpdateSelection, InstallTarget},
};
use crate::{Event, instance};

import!({ InstallJobSnapshot } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = unary!(
        builder,
        rpc,
        [
            install_instance,
            duplicate_instance,
            update_instance_content,
            get_shared_instance_update_preview,
            update_shared_instance,
            get_shared_instance_history,
            restore_shared_instance_version,
            delete_shared_instance_version,
            get_shared_instance_install_preview,
            install_shared_instance,
            accept_shared_instance_invite,
            accept_pending_shared_instance_invite,
            get_shared_instance_invite_preview,
            get_shared_history_settings,
            set_shared_history_kept,
            list_install_jobs,
            get_install_job,
            retry_install_job,
            pause_install_job,
            resume_install_job,
            cancel_install_job,
            dismiss_install_job,
            get_install_job_support_details,
            get_install_job_support_paste_url,
            set_install_job_support_paste_url,
        ]
    );
    streams!(builder, rpc, [watch_install_jobs])
}

type Answer<R> = Result<<R as Rpc>::Success, EngineError>;

impl Handlers {
    async fn install_instance(
        &self,
        InstallInstance { instance_id, force }: InstallInstance,
        call: RpcContext,
    ) -> Answer<InstallInstance> {
        self.instance(&call, &instance_id).await?;
        let job = install::install_existing_instance(
            instance_id,
            force,
            &self.engine,
        )
        .await
        .map_err(failed)?;
        to_wire(&job)
    }

    async fn duplicate_instance(
        &self,
        DuplicateInstance { instance_id }: DuplicateInstance,
        call: RpcContext,
    ) -> Answer<DuplicateInstance> {
        self.host(&call).await?;
        let job = install::duplicate_instance(instance_id, &self.engine)
            .await
            .map_err(failed)?;
        to_wire(&job)
    }

    async fn update_instance_content(
        &self,
        UpdateInstanceContent {
            instance_id,
            selections,
        }: UpdateInstanceContent,
        call: RpcContext,
    ) -> Answer<UpdateInstanceContent> {
        self.instance(&call, &instance_id).await?;
        if selections.is_empty() {
            return Err(invalid_input("Choose the content to update."));
        }
        let selections = selections
            .into_iter()
            .map(|selection| ContentUpdateSelection {
                project_path: selection.project_path,
                version_id: selection.version_id,
            })
            .collect();
        let job =
            install::bulk_update_content(instance_id, selections, &self.engine)
                .await
                .map_err(failed)?;
        to_wire(&job)
    }

    async fn get_shared_instance_update_preview(
        &self,
        GetSharedInstanceUpdatePreview { instance_id }: GetSharedInstanceUpdatePreview,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceUpdatePreview> {
        self.instance(&call, &instance_id).await?;
        let preview = instance::get_shared_instance_update_preview(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&preview)
    }

    async fn update_shared_instance(
        &self,
        UpdateSharedInstance { instance_id }: UpdateSharedInstance,
        call: RpcContext,
    ) -> Answer<UpdateSharedInstance> {
        self.instance(&call, &instance_id).await?;
        let job = instance::update_shared_instance(&self.engine, &instance_id)
            .await
            .map_err(failed)?;
        to_wire(&job)
    }

    async fn get_shared_instance_history(
        &self,
        GetSharedInstanceHistory { instance_id }: GetSharedInstanceHistory,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceHistory> {
        self.instance(&call, &instance_id).await?;
        let history =
            instance::get_shared_instance_history(&self.engine, &instance_id)
                .await
                .map_err(failed)?;
        to_wire(&history)
    }

    async fn restore_shared_instance_version(
        &self,
        RestoreSharedInstanceVersion {
            instance_id,
            version,
        }: RestoreSharedInstanceVersion,
        call: RpcContext,
    ) -> Answer<RestoreSharedInstanceVersion> {
        self.instance(&call, &instance_id).await?;
        let job = instance::restore_shared_instance_version(
            &self.engine,
            &instance_id,
            version,
        )
        .await
        .map_err(failed)?;
        to_wire(&job)
    }

    async fn delete_shared_instance_version(
        &self,
        DeleteSharedInstanceVersion {
            instance_id,
            version,
        }: DeleteSharedInstanceVersion,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::delete_shared_instance_version(
            &self.engine,
            &instance_id,
            version,
        )
        .await
        .map_err(failed)
    }

    async fn get_shared_instance_install_preview(
        &self,
        GetSharedInstanceInstallPreview {
            shared_instance_id,
            name,
        }: GetSharedInstanceInstallPreview,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceInstallPreview> {
        self.host(&call).await?;
        let preview = instance::get_shared_instance_install_preview(
            &self.engine,
            &shared_instance_id,
            name,
        )
        .await
        .map_err(failed)?;
        to_wire(&preview)
    }

    async fn install_shared_instance(
        &self,
        InstallSharedInstance {
            shared_instance_id,
            name,
            manager_id,
            server_manager_name,
            server_manager_icon_url,
            instance_icon_url,
            instance_icon_config,
        }: InstallSharedInstance,
        call: RpcContext,
    ) -> Answer<InstallSharedInstance> {
        self.host(&call).await?;
        let job = instance::install_shared_instance(
            &self.engine,
            &shared_instance_id,
            name,
            manager_id,
            server_manager_name,
            server_manager_icon_url,
            instance_icon_url,
            instance_icon_config.as_ref().map(modrinth),
        )
        .await
        .map_err(failed)?;
        to_wire(&job)
    }

    async fn accept_shared_instance_invite(
        &self,
        AcceptSharedInstanceInvite {
            shared_instance_id,
            invite_id,
        }: AcceptSharedInstanceInvite,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        instance::accept_shared_instance_invite_for_install(
            &self.engine,
            &shared_instance_id,
            &invite_id,
        )
        .await
        .map_err(failed)
    }

    async fn accept_pending_shared_instance_invite(
        &self,
        AcceptPendingSharedInstanceInvite { shared_instance_id }: AcceptPendingSharedInstanceInvite,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        instance::accept_pending_shared_instance_invite(
            &self.engine,
            &shared_instance_id,
        )
        .await
        .map_err(failed)
    }

    async fn get_shared_instance_invite_preview(
        &self,
        GetSharedInstanceInvitePreview { invite_id }: GetSharedInstanceInvitePreview,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceInvitePreview> {
        self.host(&call).await?;
        let preview = instance::get_shared_instance_invite_install_preview(
            &self.engine,
            &invite_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&preview)
    }

    async fn get_shared_history_settings(
        &self,
        _: GetSharedHistorySettings,
        call: RpcContext,
    ) -> Answer<GetSharedHistorySettings> {
        self.host(&call).await?;
        let settings = instance::get_shared_history_settings(&self.engine)
            .await
            .map_err(failed)?;
        to_wire(&settings)
    }

    async fn set_shared_history_kept(
        &self,
        SetSharedHistoryKept { kept }: SetSharedHistoryKept,
        call: RpcContext,
    ) -> Answer<SetSharedHistoryKept> {
        self.host(&call).await?;
        let kept = kept.map(|kept| usize::try_from(kept).unwrap_or(usize::MAX));
        let settings = instance::set_shared_history_kept(&self.engine, kept)
            .await
            .map_err(failed)?;
        to_wire(&settings)
    }

    async fn list_install_jobs(
        &self,
        ListInstallJobs { include_finished }: ListInstallJobs,
        call: RpcContext,
    ) -> Answer<ListInstallJobs> {
        let caller = self.caller(&call).await?;
        let jobs = install::list_jobs(include_finished, &self.engine)
            .await
            .map_err(failed)?;
        let mut visible = Vec::with_capacity(jobs.len());
        for job in jobs {
            if self.require_job(&caller, &job).await.is_ok() {
                visible.push(to_wire(&job)?);
            }
        }
        Ok(visible)
    }

    /// Subscribes before listing, so a change between the two may come twice but none is lost.
    fn watch_install_jobs(
        &self,
        _: WatchInstallJobs,
        call: RpcContext,
    ) -> impl Stream<Item = Result<InstallJobSnapshot, EngineError>> + Send + use<>
    {
        let engine = self.engine.clone();
        let changes =
            receive(&self.engine.events).filter_map(move |received| {
                let engine = engine.clone();
                async move {
                    match received {
                        Received::Event(Event::InstallJob(job)) => {
                            Some(Ok(vec![(*job).clone()]))
                        }
                        Received::Event(_) => None,
                        // What it missed comes again: every job as it is now, finished ones too.
                        Received::Lagged => Some(
                            install::list_jobs(true, &engine)
                                .await
                                .map_err(failed),
                        ),
                    }
                }
            });
        let rpc = self.clone();
        allowed_with(async move {
            let caller = rpc.caller(&call).await?;
            let current = install::list_jobs(false, &rpc.engine)
                .await
                .map_err(failed)?;
            let jobs = stream::once(ready(Ok(current)))
                .chain(changes)
                .flat_map(|batch| match batch {
                    Ok(jobs) => {
                        stream::iter(jobs.into_iter().map(Ok)).left_stream()
                    }
                    Err(error) => stream::iter([Err(error)]).right_stream(),
                });
            Ok(jobs.filter_map(move |job| {
                let (rpc, caller) = (rpc.clone(), caller.clone());
                async move {
                    let job = match job {
                        Ok(job) => job,
                        Err(error) => return Some(Err(error)),
                    };
                    let allowed = rpc.require_job(&caller, &job).await;
                    allowed.is_ok().then(|| to_wire(&job))
                }
            }))
        })
    }

    async fn get_install_job(
        &self,
        GetInstallJob { job_id }: GetInstallJob,
        call: RpcContext,
    ) -> Answer<GetInstallJob> {
        let job = self.job(&call, &job_id).await?.1;
        to_wire(&job)
    }

    async fn retry_install_job(
        &self,
        RetryInstallJob { job_id }: RetryInstallJob,
        call: RpcContext,
    ) -> Answer<RetryInstallJob> {
        let (id, _) = self.job(&call, &job_id).await?;
        let job = install::retry_job(id, &self.engine).await.map_err(failed)?;
        to_wire(&job)
    }

    async fn pause_install_job(
        &self,
        PauseInstallJob { job_id }: PauseInstallJob,
        call: RpcContext,
    ) -> Answer<PauseInstallJob> {
        let (id, _) = self.job(&call, &job_id).await?;
        let job = install::pause_job(id, &self.engine).await.map_err(failed)?;
        to_wire(&job)
    }

    async fn resume_install_job(
        &self,
        ResumeInstallJob { job_id }: ResumeInstallJob,
        call: RpcContext,
    ) -> Answer<ResumeInstallJob> {
        let (id, _) = self.job(&call, &job_id).await?;
        let job = install::resume_job(id, &self.engine)
            .await
            .map_err(failed)?;
        to_wire(&job)
    }

    async fn cancel_install_job(
        &self,
        CancelInstallJob { job_id }: CancelInstallJob,
        call: RpcContext,
    ) -> Answer<CancelInstallJob> {
        let (id, _) = self.job(&call, &job_id).await?;
        let job = install::cancel_job(id, &self.engine)
            .await
            .map_err(failed)?;
        to_wire(&job)
    }

    async fn dismiss_install_job(
        &self,
        DismissInstallJob { job_id }: DismissInstallJob,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let (id, _) = self.job(&call, &job_id).await?;
        install::dismiss_job(id, &self.engine).await.map_err(failed)
    }

    async fn get_install_job_support_details(
        &self,
        GetInstallJobSupportDetails { job_id }: GetInstallJobSupportDetails,
        call: RpcContext,
    ) -> Answer<GetInstallJobSupportDetails> {
        let (id, _) = self.job(&call, &job_id).await?;
        let details = install::job_support_details(id, &self.engine)
            .await
            .map_err(failed)?;
        to_wire(&details)
    }

    async fn get_install_job_support_paste_url(
        &self,
        GetInstallJobSupportPasteUrl { job_id }: GetInstallJobSupportPasteUrl,
        call: RpcContext,
    ) -> Answer<GetInstallJobSupportPasteUrl> {
        let (id, _) = self.job(&call, &job_id).await?;
        let url = install::job_support_paste_url(id, &self.engine)
            .await
            .map_err(failed)?;
        to_wire(&url)
    }

    async fn set_install_job_support_paste_url(
        &self,
        SetInstallJobSupportPasteUrl {
            job_id,
            url,
            finished_modified,
        }: SetInstallJobSupportPasteUrl,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let (id, _) = self.job(&call, &job_id).await?;
        install::set_job_support_paste_url(
            id,
            url,
            finished_modified,
            &self.engine,
        )
        .await
        .map_err(failed)
    }

    /// The job, once the caller may change it.
    async fn job(
        &self,
        call: &RpcContext,
        job_id: &str,
    ) -> Result<(Uuid, Job), EngineError> {
        let caller = self.caller(call).await?;
        let id = Uuid::parse_str(job_id)
            .map_err(|_| invalid_input("A job is named by its UUID"))?;
        let job = install::get_job(id, &self.engine).await.map_err(failed)?;
        self.require_job(&caller, &job).await?;
        Ok((id, job))
    }

    /// A job is its instance's; one that has not made its instance yet needs the whole engine.
    async fn require_job(
        &self,
        caller: &Caller,
        job: &Job,
    ) -> Result<(), EngineError> {
        let instance = job.instance_id.as_deref().or(match &job.target {
            InstallTarget::ExistingInstance { instance_id } => {
                Some(instance_id)
            }
            InstallTarget::NewInstance { instance_id } => {
                instance_id.as_deref()
            }
        });
        self.access.require(caller, instance).await
    }
}
