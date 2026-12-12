use std::path::{Component, Path};

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    ClearLiveLog, DeleteInstanceLog, GetInstanceLogOutput, ListInstanceLogs,
    WatchLiveLog,
};
use super::events::{Received, allowed, receive};
use super::{
    EngineError, EngineRpcs, Handlers, failed, invalid_input, streams, unary,
};
use crate::{Event, LogEvent, logs};

import!({ LiveLog, Log, LogType } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = unary!(
        builder,
        rpc,
        [
            list_instance_logs,
            get_instance_log_output,
            delete_instance_log,
            clear_live_log,
        ]
    );
    streams!(builder, rpc, [watch_live_log])
}

impl Handlers {
    async fn list_instance_logs(
        &self,
        ListInstanceLogs {
            instance_id,
            without_output,
        }: ListInstanceLogs,
        call: RpcContext,
    ) -> Result<Vec<Log>, EngineError> {
        self.instance(&call, &instance_id).await?;
        let logs = logs::get_logs(&self.engine, &instance_id, without_output)
            .await
            .map_err(failed)?;
        Ok(logs
            .into_iter()
            .map(|log| Log {
                log_type: log_type(log.log_type),
                filename: log.filename,
                age: log.age,
                output: log.output.map(logs::CensoredString::into_string),
            })
            .collect())
    }

    async fn get_instance_log_output(
        &self,
        GetInstanceLogOutput {
            instance_id,
            log_type,
            filename,
        }: GetInstanceLogOutput,
        call: RpcContext,
    ) -> Result<String, EngineError> {
        self.instance(&call, &instance_id).await?;
        let output = logs::get_output_by_filename(
            &self.engine,
            &instance_id,
            to_engine_log_type(log_type),
            log_file_name(&filename)?,
        )
        .await
        .map_err(failed)?;
        Ok(output.into_string())
    }

    async fn delete_instance_log(
        &self,
        DeleteInstanceLog {
            instance_id,
            log_type,
            filename,
        }: DeleteInstanceLog,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        logs::delete_logs_by_filename(
            &self.engine,
            &instance_id,
            to_engine_log_type(log_type),
            log_file_name(&filename)?,
        )
        .await
        .map_err(failed)
    }

    async fn clear_live_log(
        &self,
        ClearLiveLog { instance_id }: ClearLiveLog,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.instance(&call, &instance_id).await?;
        logs::clear_live_log_buffer(&self.engine, &instance_id)
            .await
            .map_err(failed)
    }

    /// Subscribes before reading the buffer, so a line written between the two may come twice but
    /// none is lost.
    fn watch_live_log(
        &self,
        WatchLiveLog { instance_id }: WatchLiveLog,
        call: RpcContext,
    ) -> impl Stream<Item = Result<LiveLog, EngineError>> + Send + use<> {
        let rpc = self.clone();
        let lines = {
            let (rpc, instance_id) = (rpc.clone(), instance_id.clone());
            receive(&self.engine.events).filter_map(move |received| {
                let (rpc, instance_id) = (rpc.clone(), instance_id.clone());
                async move {
                    match received {
                        Received::Event(Event::Log(payload))
                            if payload.instance_id == instance_id =>
                        {
                            Some(Ok(live_log(payload.event)))
                        }
                        Received::Event(_) => None,
                        // The lines it missed are in the buffer, which replaces what came before.
                        Received::Lagged => {
                            Some(rpc.buffered(&instance_id).await)
                        }
                    }
                }
            })
        };
        let buffered = {
            let (rpc, instance_id) = (rpc.clone(), instance_id.clone());
            stream::once(async move { rpc.buffered(&instance_id).await })
        };
        let check =
            async move { rpc.instance(&call, &instance_id).await.map(drop) };
        allowed(check, buffered.chain(lines))
    }
}

impl Handlers {
    async fn buffered(
        &self,
        instance_id: &str,
    ) -> Result<LiveLog, EngineError> {
        let output = logs::get_live_log_buffer(&self.engine, instance_id)
            .await
            .map_err(failed)?;
        Ok(LiveLog::Buffered {
            output: output.into_string(),
        })
    }
}

fn live_log(event: LogEvent) -> LiveLog {
    match event {
        LogEvent::Log4j(event) => LiveLog::Log4j {
            timestamp_millis: event.timestamp_millis,
            logger_name: event.logger_name,
            level: event.level,
            thread_name: event.thread_name,
            message: event.message,
            throwable: event.throwable,
        },
        LogEvent::Legacy { message } => LiveLog::Legacy { message },
    }
}

fn log_type(kind: logs::LogType) -> LogType {
    match kind {
        logs::LogType::InfoLog => LogType::InfoLog,
        logs::LogType::CrashReport => LogType::CrashReport,
    }
}

fn to_engine_log_type(kind: LogType) -> logs::LogType {
    match kind {
        LogType::InfoLog => logs::LogType::InfoLog,
        LogType::CrashReport => logs::LogType::CrashReport,
    }
}

/// The engine joins the name onto the instance's log folder, so it must not leave it.
fn log_file_name(filename: &str) -> Result<&str, EngineError> {
    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(filename),
        _ => Err(invalid_input("A log is named by its file name")),
    }
}
