use std::future::ready;
use std::path::{Component, Path};

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    ClearLiveLog, ClearLiveLogError, DeleteInstanceLog, DeleteInstanceLogError,
    GetInstanceLogOutput, GetInstanceLogOutputError, ListInstanceLogs,
    ListInstanceLogsError, WatchLiveLog, WatchLiveLogError,
};
use super::shared::{die, fail};
use super::{EngineRpcs, Handlers, defect, streams, unary};
use crate::LogEvent;
use crate::instances::diagnostics::LogError;

import!({
    InvalidLogName, LiveLog, Log, LogInUse, LogNotFound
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
        self.engine
            .diagnostics
            .logs(&instance_id, without_output.unwrap_or(false))
            .await
            .map_err(|error| die(format!("{error:#}")))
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
        self.engine
            .diagnostics
            .log(&instance_id, &log_type, log_file_name(&filename)?)
            .await
            .map_err(|error| match error {
                LogError::Missing => not_found(&filename),
                LogError::NotALog => invalid_name(&filename),
                error @ (LogError::InUse | LogError::Other(_)) => {
                    die(format!("{error:#}"))
                }
            })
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
        self.engine
            .diagnostics
            .delete_log(&instance_id, &log_type, log_file_name(&filename)?)
            .await
            .map_err(|error| match error {
                LogError::Missing => not_found(&filename),
                LogError::InUse => fail(LogInUse {
                    filename: filename.clone(),
                }),
                error @ (LogError::NotALog | LogError::Other(_)) => {
                    die(format!("{error:#}"))
                }
            })
    }

    async fn clear_live_log(
        &self,
        ClearLiveLog { instance_id }: ClearLiveLog,
        call: RpcContext,
    ) -> Result<(), Failure<ClearLiveLogError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        self.engine.process_manager.remove_log_buffer(&instance_id);
        Ok(())
    }

    /// Subscribes before reading the buffer, so no line is lost, and skips the streamed lines the
    /// buffer already held.
    fn watch_live_log(
        &self,
        WatchLiveLog { instance_id }: WatchLiveLog,
        call: RpcContext,
    ) -> impl Stream<Item = Result<LiveLog, Failure<WatchLiveLogError>>> + Send + use<>
    {
        let rpc = self.clone();
        let subscribed = self.engine.feeds.logs().subscribe();
        stream::once(async move {
            let read = async {
                rpc.on_existing_instance(&call, &instance_id).await?;
                rpc.buffered(&instance_id).await
            };
            match read.await {
                Ok((buffered, last)) => {
                    let lines = subscribed.filter_map(move |line| {
                        ready(
                            (line.instance_id == instance_id
                                && line.seq > last)
                                .then(|| Ok(live_log(line.event))),
                        )
                    });
                    stream::once(ready(Ok(buffered))).chain(lines).left_stream()
                }
                Err(error) => stream::iter([Err(error)]).right_stream(),
            }
        })
        .flatten()
    }
}

impl Handlers {
    async fn buffered<E>(
        &self,
        instance_id: &str,
    ) -> Result<(LiveLog, u64), Failure<E>> {
        let (lines, last) =
            self.engine.process_manager.get_log_buffer(instance_id);
        let output = self
            .engine
            .diagnostics
            .live_log(lines)
            .await
            .map_err(defect)?;
        let output = LiveLog::Buffered { output };
        Ok((output, last))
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
