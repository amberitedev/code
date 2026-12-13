use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use uuid::Uuid;

use super::engine_rpcs::{
    KillProcess, KillProcessError, ListInstanceProcesses,
    ListInstanceProcessesError, ListProcesses, ListProcessesError,
};
use super::shared::{die, fail};
use super::{EngineRpcs, Handlers, host_failure, instance_failure, unary};
use crate::{process, state::ProcessMetadata};

import!({ InvalidProcessId, Process } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [list_processes, list_instance_processes, kill_process]
    )
}

impl Handlers {
    async fn list_processes(
        &self,
        _: ListProcesses,
        call: RpcContext,
    ) -> Result<Vec<Process>, Failure<ListProcessesError>> {
        let caller = self.caller(&call).await.map_err(host_failure)?;
        let running = process::get_all(&self.engine)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        let mut visible = Vec::new();
        for metadata in running {
            let allowed =
                self.access.require(&caller, Some(&metadata.instance_id));
            if allowed.await.is_ok() {
                visible.push(to_process(metadata));
            }
        }
        Ok(visible)
    }

    async fn list_instance_processes(
        &self,
        ListInstanceProcesses { instance_id }: ListInstanceProcesses,
        call: RpcContext,
    ) -> Result<Vec<Process>, Failure<ListInstanceProcessesError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let running = process::get_by_instance_id(&self.engine, &instance_id)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        Ok(running.into_iter().map(to_process).collect())
    }

    async fn kill_process(
        &self,
        KillProcess { process_id }: KillProcess,
        call: RpcContext,
    ) -> Result<(), Failure<KillProcessError>> {
        let caller = self.caller(&call).await.map_err(host_failure)?;
        let uuid = Uuid::parse_str(&process_id)
            .map_err(|_| fail(InvalidProcessId { process_id }))?;
        let running = process::get_all(&self.engine)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        let Some(metadata) = running.into_iter().find(|it| it.uuid == uuid)
        else {
            return Ok(());
        };
        self.access
            .require(&caller, Some(&metadata.instance_id))
            .await
            .map_err(|error| instance_failure(error, &metadata.instance_id))?;
        process::kill(&self.engine, uuid)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }
}

fn to_process(metadata: ProcessMetadata) -> Process {
    Process {
        process_id: metadata.uuid.to_string(),
        instance_id: metadata.instance_id,
        instance_path: metadata.instance_path,
        instance_name: metadata.instance_name,
        start_time: metadata.start_time.into(),
    }
}
