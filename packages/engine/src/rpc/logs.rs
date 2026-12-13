use std::path::{Component, Path};

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    ClearLiveLog, ClearLiveLogError, DeleteInstanceLog, DeleteInstanceLogError,
    GetInstanceLogOutput, GetInstanceLogOutputError, ListInstanceLogs,
    ListInstanceLogsError, WatchLiveLog, WatchLiveLogError,
};
use super::events::{Received, receive};
use super::shared::{die, fail, problem};
use super::{EngineRpcs, Handlers, streams, unary};
use crate::logs::LogProblem;
use crate::{Event, LogEvent, logs};

import!({
    InvalidLogName, LiveLog, Log, LogInUse, LogNotFound, LogType
} from "@amberite/contracts/engine");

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
    ) -> Result<Vec<Log>, Failure<ListInstanceLogsError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let logs = logs::get_logs(&self.engine, &instance_id, without_output)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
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
    ) -> Result<String, Failure<GetInstanceLogOutputError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        let output = logs::get_output_by_filename(
            &self.engine,
            &instance_id,
            to_engine_log_type(log_type),
            log_file_name(&filename)?,
        )
        .await
        .map_err(|error| match problem(&error) {
            Some(LogProblem::Missing) => not_found(&filename),
            Some(LogProblem::NotALog) => invalid_name(&filename),
            _ => die(format!("{error:#}")),
        })?;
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
    ) -> Result<(), Failure<DeleteInstanceLogError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        logs::delete_logs_by_filename(
            &self.engine,
            &instance_id,
            to_engine_log_type(log_type),
            log_file_name(&filename)?,
        )
        .await
        .map_err(|error| match problem(&error) {
            Some(LogProblem::Missing) => not_found(&filename),
            Some(LogProblem::InUse) => fail(LogInUse {
                filename: filename.clone(),
            }),
            _ => die(format!("{error:#}")),
        })
    }

    async fn clear_live_log(
        &self,
        ClearLiveLog { instance_id }: ClearLiveLog,
        call: RpcContext,
    ) -> Result<(), Failure<ClearLiveLogError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        logs::clear_live_log_buffer(&self.engine, &instance_id)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }

    /// Subscribes before reading the buffer, so a line written between the two may come twice but
    /// none is lost.
    fn watch_live_log(
        &self,
        WatchLiveLog { instance_id }: WatchLiveLog,
        call: RpcContext,
    ) -> impl Stream<Item = Result<LiveLog, Failure<WatchLiveLogError>>> + Send + use<>
    {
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
        let lines = buffered.chain(lines);
        stream::once(async move {
            rpc.on_existing_instance(&call, &instance_id)
                .await
                .map(|_| lines)
        })
        .flat_map(|checked| match checked {
            Ok(lines) => lines.left_stream(),
            Err(error) => stream::iter([Err(error)]).right_stream(),
        })
    }
}

impl Handlers {
    async fn buffered<E>(
        &self,
        instance_id: &str,
    ) -> Result<LiveLog, Failure<E>> {
        let output = logs::get_live_log_buffer(&self.engine, instance_id)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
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
fn log_file_name<E: From<InvalidLogName>>(
    filename: &str,
) -> Result<&str, Failure<E>> {
    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(filename),
        _ => Err(invalid_name(filename)),
    }
}

fn invalid_name<E: From<InvalidLogName>>(filename: &str) -> Failure<E> {
    fail(InvalidLogName {
        filename: filename.to_owned(),
    })
}

fn not_found<E: From<LogNotFound>>(filename: &str) -> Failure<E> {
    fail(LogNotFound {
        filename: filename.to_owned(),
    })
}
