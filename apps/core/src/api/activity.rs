//! The activity log (see `access::activity`): what people did, and everything that happened.

use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        ListActivity, ListActivityError, ListEventLog, ListEventLogError,
    },
};

rsfx::import!({ ActivityPage, EventLogPage } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [list_activity, list_event_log])
}

impl Core {
    async fn list_activity(
        &self,
        query: ListActivity,
        call: RpcContext,
    ) -> Result<ActivityPage, Failure<ListActivityError>> {
        self.owner(&call).await?;
        activity::page(&self.db, &query).await.map_err(die)
    }

    async fn list_event_log(
        &self,
        query: ListEventLog,
        call: RpcContext,
    ) -> Result<EventLogPage, Failure<ListEventLogError>> {
        self.owner(&call).await?;
        activity::events(&self.db, &query).await.map_err(die)
    }
}
