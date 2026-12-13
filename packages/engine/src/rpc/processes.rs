use std::sync::Arc;

use futures::Stream;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use rsfx::{MapChange, import};
use uuid::Uuid;

use super::engine_rpcs::{
    KillProcess, KillProcessError, ListInstanceProcesses,
    ListInstanceProcessesError, WatchProcesses, WatchProcessesError,
};
use super::shared::{die, fail};
use super::{
    EngineRpcs, Handlers, host_failure, instance_failure, streams, unary,
};
use crate::event::Event;
use crate::{Engine, process, state::ProcessMetadata};

import!({ InvalidProcessId, Process } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(builder, rpc, [watch_processes]);
    unary!(builder, rpc, [list_instance_processes, kill_process])
}

impl Handlers {
    fn watch_processes(
        &self,
        _: WatchProcesses,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<MapChange<Process, String>, Failure<WatchProcessesError>>,
    > + Send
    + use<> {
        self.visible_changes(
            call,
            |engine| async move { watch(&engine).await },
            |row: &Process| row.process_id.clone(),
            |row: &Process| &row.instance_id,
        )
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

/// Every running game, live, shared by all readers and read again when one starts or exits.
async fn watch(
    engine: &Arc<Engine>,
) -> crate::Result<impl Stream<Item = MapChange<Process, String>> + Send + use<>>
{
    let changed = engine
        .events
        .signals(|event| matches!(event, Event::Process(_)));
    let read = {
        let engine = Arc::clone(engine);
        move || {
            let engine = Arc::clone(&engine);
            async move {
                let running = process::get_all(&engine).await?;
                Ok(Some(running.into_iter().map(to_process).collect()))
            }
        }
    };
    engine
        .live_processes
        .watch("", |row: &Process| row.process_id.clone(), read, changed)
        .await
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
