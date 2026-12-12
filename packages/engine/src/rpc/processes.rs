use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};
use uuid::Uuid;

use super::engine_rpcs::{KillProcess, ListInstanceProcesses, ListProcesses};
use super::shared::date_time;
use super::{EngineError, EngineRpcs, Handlers, failed, invalid_input, unary};
use crate::{process, state::ProcessMetadata};

import!({ Process } from "@amberite/contracts/engine");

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
    ) -> Result<Vec<Process>, EngineError> {
        let caller = self.caller(&call).await?;
        let mut visible = Vec::new();
        for metadata in process::get_all(&self.engine).await.map_err(failed)? {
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
    ) -> Result<Vec<Process>, EngineError> {
        self.instance(&call, &instance_id).await?;
        let running = process::get_by_instance_id(&self.engine, &instance_id)
            .await
            .map_err(failed)?;
        Ok(running.into_iter().map(to_process).collect())
    }

    async fn kill_process(
        &self,
        KillProcess { process_id }: KillProcess,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        let caller = self.caller(&call).await?;
        let uuid = Uuid::parse_str(&process_id)
            .map_err(|_| invalid_input("A process is named by its UUID"))?;
        let running = process::get_all(&self.engine).await.map_err(failed)?;
        let Some(metadata) = running.into_iter().find(|it| it.uuid == uuid)
        else {
            return Ok(());
        };
        self.access
            .require(&caller, Some(&metadata.instance_id))
            .await?;
        process::kill(&self.engine, uuid).await.map_err(failed)
    }
}

fn to_process(metadata: ProcessMetadata) -> Process {
    Process {
        process_id: metadata.uuid.to_string(),
        instance_id: metadata.instance_id,
        instance_path: metadata.instance_path,
        instance_name: metadata.instance_name,
        start_time: date_time(metadata.start_time),
    }
}
