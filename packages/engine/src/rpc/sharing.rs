use rsfx::import;
use rsfx::rpc::{Rpc, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    CreateSharedInstanceInviteLink, DismissSharedInstanceRestoredNotice,
    EnsureSharedInstance, GetSharedInstancePublishPreview,
    GetSharedInstancePublishSupportDetails, GetSharedInstanceRelinkPreview,
    GetSharedInstanceUsers, InviteSharedInstanceUsers,
    LeaveRemoteSharedInstance, ListSharedInstanceInvites, RelinkSharedInstance,
    RemoveSharedInstanceUsers, RevokeSharedInstanceInvite,
    UnlinkSharedInstance, UnpublishRemoteSharedInstance,
    UnpublishSharedInstance,
};
use super::instances::shared_instance;
use super::shared::to_wire;
use super::{EngineError, EngineRpcs, Handlers, failed, invalid, unary};
use crate::instance;

import!({ SharedInstanceAttachment } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            get_shared_instance_users,
            invite_shared_instance_users,
            remove_shared_instance_users,
            list_shared_instance_invites,
            create_shared_instance_invite_link,
            revoke_shared_instance_invite,
            get_shared_instance_publish_preview,
            get_shared_instance_publish_support_details,
            ensure_shared_instance,
            unpublish_shared_instance,
            unlink_shared_instance,
            get_shared_instance_relink_preview,
            relink_shared_instance,
            dismiss_shared_instance_restored_notice,
            unpublish_remote_shared_instance,
            leave_remote_shared_instance,
        ]
    )
}

type Answer<R> = Result<<R as Rpc>::Success, EngineError>;

impl Handlers {
    async fn get_shared_instance_users(
        &self,
        GetSharedInstanceUsers { instance_id }: GetSharedInstanceUsers,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceUsers> {
        self.instance(&call, &instance_id).await?;
        let users =
            instance::get_shared_instance_users(&self.engine, &instance_id)
                .await
                .map_err(failed)?;
        to_wire(&users)
    }

    async fn invite_shared_instance_users(
        &self,
        InviteSharedInstanceUsers {
            instance_id,
            user_ids,
        }: InviteSharedInstanceUsers,
        call: RpcContext,
    ) -> Answer<InviteSharedInstanceUsers> {
        self.instance(&call, &instance_id).await?;
        let users = instance::invite_shared_instance_users(
            &self.engine,
            &instance_id,
            user_ids,
        )
        .await
        .map_err(failed)?;
        to_wire(&users)
    }

    async fn remove_shared_instance_users(
        &self,
        RemoveSharedInstanceUsers {
            instance_id,
            user_ids,
            has_pending_recipients,
        }: RemoveSharedInstanceUsers,
        call: RpcContext,
    ) -> Answer<RemoveSharedInstanceUsers> {
        self.instance(&call, &instance_id).await?;
        let users = instance::remove_shared_instance_users(
            &self.engine,
            &instance_id,
            user_ids,
            has_pending_recipients,
        )
        .await
        .map_err(failed)?;
        to_wire(&users)
    }

    async fn list_shared_instance_invites(
        &self,
        ListSharedInstanceInvites { instance_id }: ListSharedInstanceInvites,
        call: RpcContext,
    ) -> Answer<ListSharedInstanceInvites> {
        self.instance(&call, &instance_id).await?;
        let invites =
            instance::get_shared_instance_invites(&self.engine, &instance_id)
                .await
                .map_err(failed)?;
        to_wire(&invites)
    }

    async fn create_shared_instance_invite_link(
        &self,
        CreateSharedInstanceInviteLink {
            instance_id,
            max_age_seconds,
            max_uses,
            replace_invite_id,
        }: CreateSharedInstanceInviteLink,
        call: RpcContext,
    ) -> Answer<CreateSharedInstanceInviteLink> {
        self.instance(&call, &instance_id).await?;
        let link = instance::create_shared_instance_invite_link(
            &self.engine,
            &instance_id,
            max_age_seconds,
            max_uses,
            replace_invite_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&link)
    }

    async fn revoke_shared_instance_invite(
        &self,
        RevokeSharedInstanceInvite {
            instance_id,
            invite_id,
        }: RevokeSharedInstanceInvite,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::revoke_shared_instance_invite(
            &self.engine,
            &instance_id,
            invite_id,
        )
        .await
        .map_err(failed)
    }

    async fn get_shared_instance_publish_preview(
        &self,
        GetSharedInstancePublishPreview { instance_id }: GetSharedInstancePublishPreview,
        call: RpcContext,
    ) -> Answer<GetSharedInstancePublishPreview> {
        self.instance(&call, &instance_id).await?;
        let preview = instance::get_shared_instance_publish_preview(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&preview)
    }

    async fn get_shared_instance_publish_support_details(
        &self,
        GetSharedInstancePublishSupportDetails { instance_id }: GetSharedInstancePublishSupportDetails,
        call: RpcContext,
    ) -> Answer<GetSharedInstancePublishSupportDetails> {
        self.instance(&call, &instance_id).await?;
        let details = instance::get_shared_instance_publish_support_details(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(failed)?;
        to_wire(&details)
    }

    async fn ensure_shared_instance(
        &self,
        EnsureSharedInstance { instance_id }: EnsureSharedInstance,
        call: RpcContext,
    ) -> Result<SharedInstanceAttachment, EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::ensure_shared_instance(&self.engine, &instance_id)
            .await
            .map(shared_instance)
            .map_err(failed)
    }

    async fn unpublish_shared_instance(
        &self,
        UnpublishSharedInstance { instance_id }: UnpublishSharedInstance,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::unpublish_shared_instance(&self.engine, &instance_id)
            .await
            .map_err(failed)
    }

    async fn unlink_shared_instance(
        &self,
        UnlinkSharedInstance { instance_id }: UnlinkSharedInstance,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::unlink_shared_instance(&self.engine, &instance_id)
            .await
            .map_err(failed)
    }

    async fn get_shared_instance_relink_preview(
        &self,
        GetSharedInstanceRelinkPreview { instance_id, input }: GetSharedInstanceRelinkPreview,
        call: RpcContext,
    ) -> Answer<GetSharedInstanceRelinkPreview> {
        self.instance(&call, &instance_id).await?;
        let preview = instance::get_shared_instance_relink_preview(
            &self.engine,
            &instance_id,
            &input,
        )
        .await
        .map_err(invalid)?;
        to_wire(&preview)
    }

    async fn relink_shared_instance(
        &self,
        RelinkSharedInstance {
            instance_id,
            shared_instance_id,
        }: RelinkSharedInstance,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::relink_shared_instance(
            &self.engine,
            &instance_id,
            &shared_instance_id,
        )
        .await
        .map_err(invalid)
    }

    async fn dismiss_shared_instance_restored_notice(
        &self,
        DismissSharedInstanceRestoredNotice { instance_id }: DismissSharedInstanceRestoredNotice,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        instance::dismiss_shared_instance_restored_notice(
            &self.engine,
            &instance_id,
        )
        .await
        .map_err(failed)
    }

    async fn unpublish_remote_shared_instance(
        &self,
        UnpublishRemoteSharedInstance { shared_instance_id }: UnpublishRemoteSharedInstance,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        instance::unpublish_remote_shared_instance(
            &self.engine,
            &shared_instance_id,
        )
        .await
        .map_err(failed)
    }

    async fn leave_remote_shared_instance(
        &self,
        LeaveRemoteSharedInstance { shared_instance_id }: LeaveRemoteSharedInstance,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        instance::leave_remote_shared_instance(
            &self.engine,
            &shared_instance_id,
        )
        .await
        .map_err(failed)
    }
}
