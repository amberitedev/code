use rsfx::rpc::{Rpc, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    AcceptPendingSharedInstanceInvite, AcceptSharedInstanceInvite,
    DeleteSharedInstanceVersion, GetSharedHistorySettings,
    GetSharedInstanceHistory, GetSharedInstanceInstallPreview,
    GetSharedInstanceInvitePreview, GetSharedInstanceUpdatePreview,
    SetSharedHistoryKept,
};
use super::shared::to_wire;
use super::{EngineError, EngineRpcs, Handlers, failed, unary};
use crate::instance;

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            get_shared_instance_update_preview,
            get_shared_instance_history,
            delete_shared_instance_version,
            get_shared_instance_install_preview,
            accept_shared_instance_invite,
            accept_pending_shared_instance_invite,
            get_shared_instance_invite_preview,
            get_shared_history_settings,
            set_shared_history_kept,
        ]
    )
}

type Answer<R> = Result<<R as Rpc>::Success, EngineError>;

impl Handlers {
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
}
