use futures::{Stream, StreamExt};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use uuid::Uuid;

use super::engine_rpcs::{
    DismissCrash, DismissCrashError, KillProcess, KillProcessError,
    ListInstanceProcesses, ListInstanceProcessesError, WatchCrashes,
    WatchCrashesError, WatchLaunching, WatchLaunchingError, WatchProcesses,
    WatchProcessesError,
};
use super::shared::{die, fail};
use super::{
    EngineRpcs, Handlers, host_failure, instance_failure, streams, unary,
};
use crate::{
    process,
    state::{GameCrash as Crash, ProcessMetadata},
};

import!({ GameCrash, InvalidProcessId, Process } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = streams!(
        builder,
        rpc,
        [watch_processes, watch_launching, watch_crashes]
    );
    unary!(
        builder,
        rpc,
        [list_instance_processes, kill_process, dismiss_crash]
    )
}

impl Handlers {
    fn watch_processes(
        &self,
        _: WatchProcesses,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<Process>, Failure<WatchProcessesError>>>
    + Send
    + use<> {
        self.visible_list(
            call,
            |engine| {
                engine.process_manager.watch().map(|running| {
                    Ok(running.into_iter().map(to_process).collect())
                })
            },
            |row: &Process| &row.instance_id,
        )
    }

    fn watch_launching(
        &self,
        _: WatchLaunching,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<String>, Failure<WatchLaunchingError>>>
    + Send
    + use<> {
        self.visible_list(
            call,
            |engine| engine.process_manager.watch_launching().map(Ok),
            String::as_str,
        )
    }

    fn watch_crashes(
        &self,
        _: WatchCrashes,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Vec<GameCrash>, Failure<WatchCrashesError>>>
    + Send
    + use<> {
        self.visible_list(
            call,
            |engine| {
                engine.process_manager.watch_crashes().map(|crashes| {
                    Ok(crashes.into_iter().map(to_crash).collect())
                })
            },
            |row: &GameCrash| &row.instance_id,
        )
    }

    async fn dismiss_crash(
        &self,
        DismissCrash { instance_id }: DismissCrash,
        call: RpcContext,
    ) -> Result<(), Failure<DismissCrashError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine.process_manager.dismiss_crash(&instance_id);
        Ok(())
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

fn to_crash(crash: Crash) -> GameCrash {
    GameCrash {
        instance_id: crash.instance_id,
        instance_name: crash.instance_name,
        at: crash.at.into(),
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
