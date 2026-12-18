use crate::Engine;
use crate::ErrorKind;
use crate::changes;
use crate::feeds::{Feeds, LogEvent, LogPayload};
use crate::util::io::{IOError, OpenMode, open_no_follow};
use crate::util::rpc::RpcServer;
use anyhow::Context;
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use dashmap::{DashMap, DashSet};
use futures::Stream;
use modrinth_sandbox::{
    SandboxChild, SandboxEnv, SandboxExitStatus, minecraft::MinecraftCommand,
};
use quick_xml::Reader;
use quick_xml::events::Event;
use rsfx::SubscriptionRef;
use rsfx::sql_sqlite::SqliteClient;
use serde::Deserialize;
use serde::Serialize;
use std::collections::VecDeque;
use std::fmt::Debug;
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tracing::info;
use uuid::Uuid;

/// Relative to the instance directory.
const LAUNCHER_LOG_PATH: [&str; 2] = ["logs", "launcher_log.txt"];
const LOG_BUFFER_CAPACITY: usize = 50_000;
const LAUNCH_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(120);
const OUTPUT_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const LAUNCH_FAILURE_OUTPUT_LINES: usize = 10;

struct LogRingBuffer {
    lines: VecDeque<String>,
    /// The sequence number of the last message pushed.
    last: u64,
}

impl LogRingBuffer {
    fn new() -> Self {
        Self {
            lines: VecDeque::new(),
            last: 0,
        }
    }

    fn push(&mut self, line: String) {
        if self.lines.len() >= LOG_BUFFER_CAPACITY {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    fn get_all(&self) -> Vec<String> {
        self.lines.iter().cloned().collect()
    }

    fn clear(&mut self) {
        self.lines.clear();
    }
}

/// Each game's recent lines. Every message pushed takes the next sequence number, under its
/// buffer's lock, so a reader can tell which published messages its read of the buffer held.
#[derive(Default)]
struct LogBuffers {
    buffers: DashMap<String, LogRingBuffer>,
    seq: AtomicU64,
}

impl LogBuffers {
    /// Pushes one message's lines and returns its sequence number.
    fn push(
        &self,
        instance_id: &str,
        lines: impl IntoIterator<Item = String>,
    ) -> u64 {
        let mut buffer = self
            .buffers
            .entry(instance_id.to_string())
            .or_insert_with(LogRingBuffer::new);
        let seq = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        for line in lines {
            buffer.push(line);
        }
        buffer.last = seq;
        seq
    }
}

/// Adds to an instance's play time, answering whether it saved any.
async fn save_playtime(
    state: &Engine,
    instance_id: &str,
    seconds: u64,
) -> bool {
    let pool = &state.pool;
    if let Err(e) =
        crate::state::instances::commands::add_instance_recent_playtime(
            instance_id,
            seconds,
            pool,
        )
        .await
    {
        tracing::warn!(
            "Failed to update playtime for instance {}: {}",
            instance_id,
            e
        );
        return false;
    }
    seconds > 0
}

/// Records that a game exited. Its last play time is saved before it leaves the running games, so
/// whoever follows them reads the instance with it.
pub(crate) async fn record_exit(
    state: &Engine,
    instance_id: &str,
    uuid: Uuid,
    persisted_process: Option<(i64, i64)>,
    unsaved_seconds: u64,
) {
    clear_persisted_process(&state.pool, persisted_process).await;
    save_playtime(state, instance_id, unsaved_seconds).await;
    state.process_manager.remove(uuid);
    changes::play(state);
}

/// A game joining a server, as its log reports it.
#[derive(Debug, PartialEq)]
pub(crate) struct ServerJoin {
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) time: DateTime<Utc>,
}

/// The join a log4j event reports, if it reports one.
fn server_join(
    timestamp: &str,
    message: &str,
) -> crate::Result<Option<ServerJoin>> {
    let timestamp = timestamp
        .parse::<i64>()
        .map(|x| x / 1000)
        .context("failed to parse timestamp")
        .and_then(|x| {
            Utc.timestamp_opt(x, 0)
                .single()
                .context("failed to convert timestamp to DateTime")
        })?;
    Ok(join_in(message, timestamp))
}

/// The join a plain log line reports, if it reports one.
fn old_server_join(line: &str) -> crate::Result<Option<ServerJoin>> {
    let Some((timestamp, message)) = line.split_once(" [CLIENT] [INFO] ")
    else {
        return Ok(join_in(line, Utc::now()));
    };
    let timestamp =
        NaiveDateTime::parse_from_str(timestamp, "%Y-%m-%d %H:%M:%S")?
            .and_local_timezone(chrono::Local)
            .map(|x| x.to_utc())
            .single()
            .unwrap_or_else(Utc::now);
    Ok(join_in(message, timestamp))
}

/// A "Connecting to host, port" message as a join.
fn join_in(message: &str, time: DateTime<Utc>) -> Option<ServerJoin> {
    let (host, port) =
        message.strip_prefix("Connecting to ")?.rsplit_once(", ")?;
    Some(ServerJoin {
        host: host.to_owned(),
        port: port.parse().ok()?,
        time,
    })
}

/// Has the host record `join`, then reports it.
pub(crate) async fn record_join(
    state: &Engine,
    instance_id: &str,
    join: ServerJoin,
) {
    state
        .hooks()
        .record_join(state, instance_id, &join.host, join.port, join.time)
        .await;
    changes::worlds(state, instance_id);
}

async fn clear_persisted_process(
    pool: &SqliteClient,
    process: Option<(i64, i64)>,
) {
    let Some((pid, start_time)) = process else {
        return;
    };
    if let Err(error) = sqlx::query!(
        "DELETE FROM processes WHERE pid = ? AND start_time = ?",
        pid,
        start_time,
    )
    .execute(pool)
    .await
    {
        tracing::warn!("Failed to clear persisted process {pid}: {error}");
    }
}

/// Looks up the start time, in Unix seconds, of each listed PID that is still running.
///
/// Only the listed processes are refreshed, on a blocking thread, so callers holding
/// content locks are not stalled by a full system scan.
pub(crate) async fn running_process_start_times(
    pids: Vec<i64>,
) -> crate::Result<std::collections::HashMap<i64, i64>> {
    Ok(tokio::task::spawn_blocking(move || {
        let pids = pids
            .into_iter()
            .filter_map(|pid| u32::try_from(pid).ok())
            .map(sysinfo::Pid::from_u32)
            .collect::<Vec<_>>();
        let mut system = sysinfo::System::new();
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::Some(&pids),
            false,
            sysinfo::ProcessRefreshKind::nothing(),
        );
        pids.iter()
            .filter_map(|pid| {
                system.process(*pid).map(|process| {
                    (i64::from(pid.as_u32()), process.start_time() as i64)
                })
            })
            .collect()
    })
    .await?)
}

pub async fn instance_has_running_process(
    instance_id: &str,
    state: &crate::Engine,
) -> crate::Result<bool> {
    if state
        .process_manager
        .get_all()
        .iter()
        .any(|process| process.instance_id == instance_id)
    {
        return Ok(true);
    }

    let processes = sqlx::query!(
        "
		SELECT pid, start_time
		FROM processes
		WHERE instance_id = ?
		",
        instance_id,
    )
    .fetch_all(&state.pool)
    .await?;
    if processes.is_empty() {
        return Ok(false);
    }
    let start_times = running_process_start_times(
        processes.iter().map(|process| process.pid).collect(),
    )
    .await?;
    let mut running = false;
    for process in processes {
        let process_is_running =
            start_times.get(&process.pid).is_some_and(|started_at| {
                started_at.abs_diff(process.start_time) <= 2
            });
        if process_is_running {
            running = true;
        } else {
            clear_persisted_process(
                &state.pool,
                Some((process.pid, process.start_time)),
            )
            .await;
        }
    }
    Ok(running)
}

pub struct ProcessManager {
    processes: DashMap<Uuid, Process>,
    running: SubscriptionRef<Vec<ProcessMetadata>>,
    log_buffers: Arc<LogBuffers>,
    /// Games stopped on purpose, so their exit is no crash.
    killed: DashSet<Uuid>,
    crashes: SubscriptionRef<Vec<GameCrash>>,
    /// Instances whose launch has begun and whose game has not started yet.
    launching: SubscriptionRef<Vec<String>>,
}

/// A game that exited with an error, until it is dismissed or its instance launches again.
#[derive(Debug, Clone)]
pub struct GameCrash {
    pub instance_id: String,
    pub instance_name: String,
    pub at: DateTime<Utc>,
}

impl Default for ProcessManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: DashMap::new(),
            running: SubscriptionRef::new(Vec::new()),
            log_buffers: Arc::default(),
            killed: DashSet::new(),
            crashes: SubscriptionRef::new(Vec::new()),
            launching: SubscriptionRef::new(Vec::new()),
        }
    }

    /// Reads `output` as a game of `instance_id` printed it.
    #[cfg(test)]
    pub(crate) async fn print(
        &self,
        state: &Engine,
        instance_id: &str,
        output: &[u8],
    ) {
        Process::process_output(
            instance_id,
            "",
            output,
            None,
            false,
            &self.log_buffers,
            state,
        )
        .await;
    }

    /// A game's buffered lines, and the sequence number of the last message they hold.
    pub fn get_log_buffer(&self, instance_id: &str) -> (Vec<String>, u64) {
        self.log_buffers
            .buffers
            .get(instance_id)
            .map(|buf| (buf.get_all(), buf.last))
            .unwrap_or_default()
    }

    pub fn remove_log_buffer(&self, instance_id: &str) {
        self.log_buffers.buffers.remove(instance_id);
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_new_process(
        &self,
        instance_id: &str,
        instance_path: &str,
        instance_name: &str,
        sandbox_env: &SandboxEnv,
        mc_command: MinecraftCommand,
        wrapper: Option<Vec<String>>,
        post_exit_command: Option<String>,
        post_exit_env_vars: Vec<(String, String)>,
        xml_logging: bool,
        rpc_server: RpcServer,
        state: &Arc<Engine>,
        post_process_init: impl AsyncFnOnce(
            &ProcessMetadata,
            &RpcServer,
        ) -> crate::Result<()>,
    ) -> crate::Result<ProcessMetadata> {
        let executable = mc_command
            .jre_path
            .join("bin/java")
            .to_string_lossy()
            .into_owned();

        let instance_dir =
            state.directories.instances_dir().join(instance_path);
        let relative_log_path = PathBuf::from_iter(LAUNCHER_LOG_PATH);
        let log_path = instance_dir.join(&relative_log_path);

        if let Some(mut buf) = self.log_buffers.buffers.get_mut(instance_id) {
            buf.clear();
        }

        let log_header = format!(
            "# Minecraft launcher log started at {}\n# Instance: {instance_path} \n\n\n",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
        );
        let log_file = open_no_follow(
            &instance_dir,
            &relative_log_path,
            OpenMode::Truncate,
        )
        .and_then(|mut file| {
            file.write_all(log_header.as_bytes())?;
            Ok(Arc::new(file))
        })
        .inspect_err(|error| {
            tracing::warn!(
                "Unable to write launcher log {}: {error}",
                log_path.display()
            );
        })
        .ok();

        let mut command =
            modrinth_sandbox::minecraft::setup_minecraft_command(mc_command)
                .await
                .map_err(|error| anyhow::Error::from_boxed(error.into()))?;
        let synced_options_dir = state.directories.synced_options_dir();
        command.ensure_dirs_exist.push(synced_options_dir.clone());
        command.read_write_paths.push(synced_options_dir);
        if let Some(mut wrapper) = wrapper {
            let wrapper_executable = wrapper.remove(0);
            let java = std::mem::replace(
                &mut command.executable,
                PathBuf::from(wrapper_executable),
            );
            let mut args =
                Vec::with_capacity(wrapper.len() + 1 + command.args.len());
            args.extend(wrapper.into_iter().map(Into::into));
            args.push(java.into_os_string().into());
            args.append(&mut command.args);
            command.args = args;
        }
        info!("spawning Minecraft process using sandbox {sandbox_env:?}");
        let mut mc_proc = sandbox_env
            .spawn(command)
            .await
            .map_err(|error| anyhow::Error::from_boxed(error.into()))?;
        let child_pid = mc_proc.id();

        let stdout = mc_proc
            .stdout
            .take()
            .map(|reader| {
                #[cfg(unix)]
                {
                    tokio::net::unix::pipe::Receiver::from_owned_fd(
                        reader.into(),
                    )
                }
                #[cfg(windows)]
                {
                    Ok::<_, std::io::Error>(
                        crate::util::blocking_reader::Blocking::new(reader),
                    )
                }
            })
            .expect("`stdout` is set to `Pipe` so should be available")?;
        let stderr = mc_proc
            .stderr
            .take()
            .map(|reader| {
                #[cfg(unix)]
                {
                    tokio::net::unix::pipe::Receiver::from_owned_fd(
                        reader.into(),
                    )
                }
                #[cfg(windows)]
                {
                    Ok::<_, std::io::Error>(
                        crate::util::blocking_reader::Blocking::new(reader),
                    )
                }
            })
            .expect("`stderr` is set to `Pipe` so should be available")?;

        let process = Process {
            metadata: ProcessMetadata {
                uuid: Uuid::new_v4(),
                start_time: Utc::now(),
                instance_id: instance_id.to_string(),
                instance_path: instance_path.to_string(),
                instance_name: instance_name.to_string(),
            },
            child: Arc::new(tokio::sync::Mutex::new(mc_proc)),
            rpc_server,
        };
        let metadata = process.metadata.clone();
        self.dismiss_crash(instance_id);

        let stdout_reader = {
            let log_file = log_file.clone();
            let instance_id = metadata.instance_id.clone();
            let instance_path = metadata.instance_path.clone();
            let log_buffers = Arc::clone(&self.log_buffers);
            let state = Arc::clone(state);
            tokio::spawn(async move {
                Process::process_output(
                    &instance_id,
                    &instance_path,
                    stdout,
                    log_file,
                    xml_logging,
                    &log_buffers,
                    &state,
                )
                .await;
            })
        };

        let stderr_reader = {
            let log_file = log_file.clone();
            let instance_id = metadata.instance_id.clone();
            let instance_path = metadata.instance_path.clone();
            let log_buffers = Arc::clone(&self.log_buffers);
            let state = Arc::clone(state);
            tokio::spawn(async move {
                Process::process_output(
                    &instance_id,
                    &instance_path,
                    stderr,
                    log_file,
                    xml_logging,
                    &log_buffers,
                    &state,
                )
                .await;
            })
        };

        let persisted_process = child_pid.map(|pid| {
            (i64::from(pid), process.metadata.start_time.timestamp())
        });
        if let Some((pid, start_time)) = persisted_process {
            let post_exit_command = post_exit_command.as_deref();
            if let Err(error) = sqlx::query!(
                "
				INSERT INTO processes
					(pid, start_time, name, executable, instance_id,
					 post_exit_command)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(pid) DO UPDATE SET
					start_time = excluded.start_time,
					name = excluded.name,
					executable = excluded.executable,
					instance_id = excluded.instance_id,
					post_exit_command = excluded.post_exit_command
				",
                pid,
                start_time,
                instance_name,
                executable,
                instance_id,
                post_exit_command,
            )
            .execute(&state.pool)
            .await
            {
                let _ = process.child.lock().await.kill().await;
                return Err(error.into());
            }
        }

        let rpc_address = process.rpc_server.address();
        info!(
            %rpc_address,
            log_path = %log_path.display(),
            "waiting for Minecraft launcher RPC initialization"
        );

        let post_process_result = {
            let mut child_poll =
                tokio::time::interval(Duration::from_millis(100));
            child_poll.set_missed_tick_behavior(
                tokio::time::MissedTickBehavior::Skip,
            );
            let timeout = tokio::time::sleep(LAUNCH_HANDSHAKE_TIMEOUT);
            tokio::pin!(timeout);
            let initialization =
                post_process_init(&process.metadata, &process.rpc_server);
            tokio::pin!(initialization);

            loop {
                tokio::select! {
                    result = &mut initialization => break result,
                    _ = &mut timeout => {
                        break Err(crate::ErrorKind::LauncherError(format!(
                            "Timed out waiting for Minecraft launcher initialization at {rpc_address}; see {}",
                            log_path.display(),
                        )).into());
                    }
                    // TODO: it's not good that we're polling here. we should use `child.wait()`,
                    // but that's not cancel-safe (bwrap's isnt cancel safe yet).
                    _ = child_poll.tick() => {
                        match process.child.lock().await.try_wait() {
                            Ok(Some(status)) => {
                                break Err(crate::ErrorKind::LauncherError(format!(
                                    "Minecraft launcher exited with {status} before initializing; see {}",
                                    log_path.display(),
                                )).into());
                            }
                            Ok(None) => {}
                            Err(error) => break Err(anyhow::Error::from_boxed(error.into())),
                        }
                    }
                }
            }
        };
        if let Err(error) = post_process_result {
            tracing::error!("Failed to launch Minecraft: {error:#}");
            clear_persisted_process(&state.pool, persisted_process).await;
            let mut child = process.child.lock().await;
            let exit_status = match child.try_wait() {
                Ok(Some(status)) => Some(status),
                _ => {
                    let _ = child.kill().await;
                    child.wait().await.ok()
                }
            };
            drop(child);
            let mut readers = [stdout_reader, stderr_reader];
            let _ = tokio::time::timeout(
                OUTPUT_DRAIN_TIMEOUT,
                futures::future::join_all(readers.iter_mut()),
            )
            .await;
            for reader in &readers {
                reader.abort();
            }
            if let Some(status) = exit_status
                && let Err(e) = Process::append_to_log_file(
                    log_file.as_deref(),
                    &format!("\n# Process exited with status: {status}\n"),
                )
            {
                tracing::warn!("Failed to write exit status to log file: {e}");
            }

            let (output, _) = self.get_log_buffer(instance_id);
            let output_tail = output
                .iter()
                .skip(output.len().saturating_sub(LAUNCH_FAILURE_OUTPUT_LINES))
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n");
            if output_tail.is_empty() {
                return Err(error);
            }
            return Err(ErrorKind::LauncherError(format!(
                "{error}. Last output:\n{output_tail}"
            ))
            .into());
        }
        info!(%rpc_address, "Minecraft launcher RPC initialization completed");

        self.processes.insert(process.metadata.uuid, process);
        self.publish();

        tokio::spawn(Process::sequential_process_manager(
            instance_id.to_string(),
            instance_path.to_string(),
            post_exit_command,
            post_exit_env_vars,
            metadata.uuid,
            persisted_process,
            log_file,
            Arc::clone(state),
        ));

        changes::play(state);

        Ok(metadata)
    }

    pub fn get(&self, id: Uuid) -> Option<ProcessMetadata> {
        self.processes.get(&id).map(|x| x.metadata.clone())
    }

    pub fn get_rpc(&self, id: Uuid) -> Option<RpcServer> {
        self.processes.get(&id).map(|x| x.rpc_server.clone())
    }

    /// The running games now, then after each launch or exit.
    pub fn watch(
        &self,
    ) -> impl Stream<Item = Vec<ProcessMetadata>> + Send + use<> {
        self.running.changes()
    }

    /// Reads the list under the ref's lock, so the last publish always holds the latest list.
    fn publish(&self) {
        self.running.update(|running| *running = self.get_all());
    }

    pub fn get_all(&self) -> Vec<ProcessMetadata> {
        self.processes
            .iter()
            .map(|x| x.value().metadata.clone())
            .collect()
    }

    /// `None` for a game this manager does not run, `Some(None)` while it runs. A game being
    /// killed is still running.
    pub fn try_wait(
        &self,
        id: Uuid,
    ) -> crate::Result<Option<Option<SandboxExitStatus>>> {
        let Some(child) = self.child(id) else {
            return Ok(None);
        };
        let Ok(mut child) = child.try_lock() else {
            return Ok(Some(None));
        };
        Ok(Some(child.try_wait().map_err(|error| {
            anyhow::Error::from_boxed(error.into())
        })?))
    }

    pub async fn kill(&self, id: Uuid) -> crate::Result<()> {
        if let Some(child) = self.child(id) {
            self.killed.insert(id);
            child
                .lock()
                .await
                .kill()
                .await
                .map_err(|error| anyhow::Error::from_boxed(error.into()))?;
        }
        Ok(())
    }

    /// The game's process, out of the map, so a slow call on it holds no other game up.
    fn child(&self, id: Uuid) -> Option<Arc<tokio::sync::Mutex<SandboxChild>>> {
        self.processes
            .get(&id)
            .map(|process| Arc::clone(&process.child))
    }

    /// Forgets a process that exited.
    fn remove(&self, id: Uuid) {
        self.processes.remove(&id);
        self.killed.remove(&id);
        self.publish();
    }

    /// Notes that a game exited with an error, unless it was stopped on purpose.
    fn record_crash(&self, id: Uuid) {
        let Some(metadata) = self
            .processes
            .get(&id)
            .map(|process| process.metadata.clone())
        else {
            return;
        };
        self.note_crash(id, metadata);
    }

    fn note_crash(&self, id: Uuid, metadata: ProcessMetadata) {
        if self.killed.contains(&id) {
            return;
        }
        self.crashes.update(|crashes| {
            crashes.retain(|crash| crash.instance_id != metadata.instance_id);
            crashes.push(GameCrash {
                instance_id: metadata.instance_id,
                instance_name: metadata.instance_name,
                at: Utc::now(),
            });
        });
    }

    pub fn dismiss_crash(&self, instance_id: &str) {
        self.crashes.update(|crashes| {
            crashes.retain(|crash| crash.instance_id != instance_id);
        });
    }

    /// The crashes now, then after each change.
    pub fn watch_crashes(
        &self,
    ) -> impl Stream<Item = Vec<GameCrash>> + Send + use<> {
        self.crashes.changes()
    }

    /// Marks the instance as launching. False while another launch of it is under way.
    pub fn begin_launch(&self, instance_id: &str) -> bool {
        let mut began = false;
        self.launching.update(|launching| {
            if !launching.iter().any(|id| id == instance_id) {
                launching.push(instance_id.to_string());
                began = true;
            }
        });
        began
    }

    pub fn end_launch(&self, instance_id: &str) {
        self.launching.update(|launching| {
            launching.retain(|id| id != instance_id);
        });
    }

    /// The instances launching now, then after each change.
    pub fn watch_launching(
        &self,
    ) -> impl Stream<Item = Vec<String>> + Send + use<> {
        self.launching.changes()
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct ProcessMetadata {
    pub uuid: Uuid,
    pub instance_id: String,
    pub instance_path: String,
    pub instance_name: String,
    pub start_time: DateTime<Utc>,
}

#[derive(Debug)]
struct Process {
    metadata: ProcessMetadata,
    child: Arc<tokio::sync::Mutex<SandboxChild>>,
    rpc_server: RpcServer,
}

#[derive(Debug, Default, Serialize, Deserialize, Clone)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct Log4jEvent {
    pub timestamp_millis: Option<i64>,
    pub logger_name: Option<String>,
    pub level: Option<String>,
    pub thread_name: Option<String>,
    pub message: Option<String>,
    pub throwable: Option<String>,
}

impl Process {
    async fn process_output<R>(
        instance_id: &str,
        _instance_path: &str,
        reader: R,
        log_file: Option<Arc<File>>,
        xml_logging: bool,
        log_buffers: &LogBuffers,
        state: &Engine,
    ) where
        R: tokio::io::AsyncRead + Unpin,
    {
        let feeds = &state.feeds;
        let mut buf_reader = BufReader::new(reader);

        if xml_logging {
            let mut reader = Reader::from_reader(buf_reader);
            reader.config_mut().enable_all_checks(false);

            let mut buf = Vec::new();
            let mut current_event = Log4jEvent::default();
            let mut in_event = false;
            let mut in_message = false;
            let mut in_throwable = false;
            let mut current_content = String::new();

            loop {
                match reader.read_event_into_async(&mut buf).await {
                    Err(e) => {
                        tracing::error!(
                            "Error at position {}: {:?}",
                            reader.buffer_position(),
                            e
                        );
                        break;
                    }
                    // exits the loop when reaching end of file
                    Ok(Event::Eof) => break,

                    Ok(Event::Start(e)) => {
                        match e.name().as_ref() {
                            "log4j:Event" => {
                                // Reset for new event
                                current_event = Log4jEvent::default();
                                in_event = true;

                                // Extract attributes
                                for attr in e.attributes().flatten() {
                                    let key = attr.key.into_inner();
                                    let value = attr.value.into_owned();

                                    match key {
                                        "logger" => {
                                            current_event.logger_name =
                                                Some(value)
                                        }
                                        "level" => {
                                            current_event.level = Some(value)
                                        }
                                        "thread" => {
                                            current_event.thread_name =
                                                Some(value)
                                        }
                                        "timestamp" => {
                                            current_event.timestamp_millis =
                                                value.parse::<i64>().ok()
                                        }
                                        _ => {}
                                    }
                                }
                            }
                            "log4j:Message" => {
                                in_message = true;
                                current_content = String::new();
                            }
                            "log4j:Throwable" => {
                                in_throwable = true;
                                current_content = String::new();
                            }
                            _ => {}
                        }
                    }
                    Ok(Event::End(e)) => {
                        match e.name().as_ref() {
                            "log4j:Message" => {
                                in_message = false;
                                current_event.message =
                                    Some(current_content.clone());
                            }
                            "log4j:Throwable" => {
                                in_throwable = false;
                                current_event.throwable =
                                    if current_content.is_empty() {
                                        None
                                    } else {
                                        Some(current_content.clone())
                                    };

                                // Write log entry + throwable to file
                                if let Some(formatted_log) =
                                    Self::format_log4j_entry(&current_event)
                                {
                                    if let Err(e) = Process::append_to_log_file(
                                        log_file.as_deref(),
                                        &formatted_log,
                                    ) {
                                        tracing::error!(
                                            "Failed to write to log file: {}",
                                            e
                                        );
                                    }

                                    if let Some(ref throwable) =
                                        current_event.throwable
                                        && let Err(e) =
                                            Process::append_to_log_file(
                                                log_file.as_deref(),
                                                throwable,
                                            )
                                    {
                                        tracing::error!(
                                            "Failed to write throwable to log file: {}",
                                            e
                                        );
                                    }
                                }

                                Self::emit_log4j_event(
                                    log_buffers,
                                    feeds,
                                    instance_id,
                                    &current_event,
                                )
                                .await;
                            }
                            "log4j:Event" => {
                                in_event = false;
                                // If no throwable was present, write the log entry at the end of the event
                                if current_event.message.is_some()
                                    && current_event.throwable.is_none()
                                {
                                    if let Some(formatted_log) =
                                        Self::format_log4j_entry(&current_event)
                                        && let Err(e) =
                                            Process::append_to_log_file(
                                                log_file.as_deref(),
                                                &formatted_log,
                                            )
                                    {
                                        tracing::error!(
                                            "Failed to write to log file: {}",
                                            e
                                        );
                                    }

                                    if let Some(timestamp_millis) =
                                        current_event.timestamp_millis
                                    {
                                        let timestamp =
                                            timestamp_millis.to_string();
                                        let message = current_event
                                            .message
                                            .as_deref()
                                            .unwrap_or("")
                                            .trim();
                                        match server_join(&timestamp, message) {
                                            Ok(Some(join)) => {
                                                record_join(
                                                    state,
                                                    instance_id,
                                                    join,
                                                )
                                                .await
                                            }
                                            Ok(None) => {}
                                            Err(e) => tracing::error!(
                                                "Failed to handle server join logging: {e}"
                                            ),
                                        }
                                    }

                                    Self::emit_log4j_event(
                                        log_buffers,
                                        feeds,
                                        instance_id,
                                        &current_event,
                                    )
                                    .await;
                                }
                            }
                            _ => {}
                        }
                    }
                    Ok(Event::Text(mut e)) => {
                        if in_message || in_throwable {
                            let text = e.xml11_content();
                            current_content.push_str(&text);
                        } else if !in_event
                            && !e.inplace_trim_end()
                            && !e.inplace_trim_start()
                        {
                            let text = e.xml11_content();
                            if let Err(e) = Process::append_to_log_file(
                                log_file.as_deref(),
                                &format!("{text}\n"),
                            ) {
                                tracing::error!(
                                    "Failed to write to log file: {}",
                                    e
                                );
                            }
                            Self::emit_legacy_log(
                                log_buffers,
                                feeds,
                                instance_id,
                                &text,
                            )
                            .await;
                        }
                    }
                    Ok(Event::CData(e)) if in_message || in_throwable => {
                        let text = e.xml11_content();
                        current_content.push_str(&text);
                    }
                    _ => (),
                }

                buf.clear();
            }
        } else {
            let mut line = String::new();

            while let Ok(bytes_read) = buf_reader.read_line(&mut line).await {
                if bytes_read == 0 {
                    break; // End of stream
                }

                if !line.is_empty() {
                    if let Err(e) =
                        Self::append_to_log_file(log_file.as_deref(), &line)
                    {
                        tracing::warn!("Failed to write to log file: {}", e);
                    }
                    Self::emit_legacy_log(
                        log_buffers,
                        feeds,
                        instance_id,
                        line.trim_ascii_end(),
                    )
                    .await;
                    match old_server_join(line.trim_ascii_end()) {
                        Ok(Some(join)) => {
                            record_join(state, instance_id, join).await;
                        }
                        Ok(None) => {}
                        Err(e) => tracing::error!(
                            "Failed to handle old server join logging: {e}"
                        ),
                    }
                }

                line.clear();
            }
        }
    }

    fn format_timestamp(timestamp_millis: Option<i64>) -> String {
        if let Some(timestamp_val) = timestamp_millis {
            let datetime_utc = if timestamp_val > i32::MAX as i64 {
                let secs = timestamp_val / 1000;
                let nsecs = ((timestamp_val % 1000) * 1_000_000) as u32;

                chrono::DateTime::<Utc>::from_timestamp(secs, nsecs)
                    .unwrap_or_default()
            } else {
                chrono::DateTime::<Utc>::from_timestamp_secs(timestamp_val)
                    .unwrap_or_default()
            };

            let datetime_local = datetime_utc.with_timezone(&chrono::Local);
            format!("[{}]", datetime_local.format("%H:%M:%S"))
        } else {
            "[??:??:??]".to_string()
        }
    }

    fn format_log4j_entry(event: &Log4jEvent) -> Option<String> {
        let message = event.message.as_ref()?;
        let thread = event.thread_name.as_deref().unwrap_or("");
        let level = event.level.as_deref().unwrap_or("");
        let logger = event.logger_name.as_deref().unwrap_or("");
        let formatted_time = Self::format_timestamp(event.timestamp_millis);

        Some(format!(
            "{} [{}] [{}{}]: {}\n",
            formatted_time,
            thread,
            if !logger.is_empty() {
                format!("{logger}/")
            } else {
                String::new()
            },
            level,
            message.trim()
        ))
    }

    async fn emit_log4j_event(
        log_buffers: &LogBuffers,
        feeds: &Feeds,
        instance_id: &str,
        event: &Log4jEvent,
    ) {
        let formatted = Self::format_log4j_entry(event)
            .map(|formatted| formatted.trim_end().to_string());
        let throwable = event
            .throwable
            .iter()
            .flat_map(|throwable| throwable.lines())
            .filter(|line| !line.is_empty())
            .map(str::to_string);
        let seq = log_buffers
            .push(instance_id, formatted.into_iter().chain(throwable));

        feeds
            .logs()
            .publish(LogPayload {
                instance_id: instance_id.to_string(),
                seq,
                event: LogEvent::Log4j(event.clone()),
            })
            .await;
    }

    async fn emit_legacy_log(
        log_buffers: &LogBuffers,
        feeds: &Feeds,
        instance_id: &str,
        message: &str,
    ) {
        let seq = log_buffers.push(instance_id, [message.to_string()]);

        feeds
            .logs()
            .publish(LogPayload {
                instance_id: instance_id.to_string(),
                seq,
                event: LogEvent::Legacy {
                    message: message.to_string(),
                },
            })
            .await;
    }

    fn append_to_log_file(
        log_file: Option<&File>,
        line: &str,
    ) -> std::io::Result<()> {
        let Some(mut log_file) = log_file else {
            return Ok(());
        };
        log_file.write_all(line.as_bytes())
    }

    // Spawns a new child process and inserts it into the hashmap
    // Also, as the process ends, it spawns the follow-up process if it exists
    // By convention, ExitStatus is last command's exit status, and we exit on the first non-zero exit status
    async fn sequential_process_manager(
        instance_id: String,
        instance_path: String,
        post_exit_command: Option<String>,
        post_exit_env_vars: Vec<(String, String)>,
        uuid: Uuid,
        persisted_process: Option<(i64, i64)>,
        log_file: Option<Arc<File>>,
        state: Arc<Engine>,
    ) -> crate::Result<()> {
        let mut last_updated_playtime = Instant::now();

        let mc_exit_status = loop {
            match state.process_manager.try_wait(uuid)? {
                Some(Some(status)) => break status,
                Some(None) => {}
                None => break SandboxExitStatus::default(),
            }

            tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;

            // Auto-update playtime every minute
            let elapsed = last_updated_playtime.elapsed().as_secs();
            if elapsed >= 60 {
                if save_playtime(&state, &instance_id, elapsed).await {
                    changes::play(&state);
                }
                last_updated_playtime = Instant::now();
            }
        };

        if !mc_exit_status.success() {
            state.process_manager.record_crash(uuid);
        }
        record_exit(
            &state,
            &instance_id,
            uuid,
            persisted_process,
            last_updated_playtime.elapsed().as_secs(),
        )
        .await;

        // Publish play time update
        // Allow failure, it will be stored locally and sent next time
        // Sent in another thread as first call may take a couple seconds and hold up process ending
        let playtime_instance_id = instance_id.clone();
        let playtime_state = Arc::clone(&state);
        tokio::spawn(async move {
            if let Err(e) =
                crate::api::instance::try_update_playtime_by_instance_id(
                    &playtime_state,
                    &playtime_instance_id,
                )
                .await
            {
                tracing::warn!(
                    "Failed to update playtime for instance {}: {}",
                    playtime_instance_id,
                    e
                );
            }
        });

        if let Err(e) = Process::append_to_log_file(
            log_file.as_deref(),
            &format!("\n# Process exited with status: {mc_exit_status}\n"),
        ) {
            tracing::warn!("Failed to write exit status to log file: {}", e);
        }
        drop(log_file);

        if mc_exit_status.success() {
            // We do not wait on the post exist command to finish running! We let it spawn + run on its own.
            // This behaviour may be changed in the future
            if let Some(hook) = post_exit_command {
                let mut cmd = shlex::split(&hook)
                    .ok_or(ErrorKind::LauncherError(format!(
                        "invalid post-exit command {hook}",
                    )))?
                    .into_iter();

                if let Some(command) = cmd.next() {
                    let mut command = Command::new(command);
                    command.args(cmd).envs(post_exit_env_vars).current_dir(
                        state.directories.instances_dir().join(&instance_path),
                    );
                    command.spawn().map_err(IOError::from)?;
                }
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{ProcessManager, ProcessMetadata, running_process_start_times};
    use futures::StreamExt;
    use uuid::Uuid;

    fn game(instance_id: &str) -> (Uuid, ProcessMetadata) {
        let uuid = Uuid::new_v4();
        let metadata = ProcessMetadata {
            uuid,
            instance_id: instance_id.to_string(),
            instance_path: instance_id.to_string(),
            instance_name: instance_id.to_string(),
            start_time: chrono::Utc::now(),
        };
        (uuid, metadata)
    }

    async fn crashed_instances(manager: &ProcessManager) -> Vec<String> {
        let crashes = manager.watch_crashes().next().await.unwrap();
        crashes.into_iter().map(|crash| crash.instance_id).collect()
    }

    #[tokio::test]
    async fn a_killed_game_is_no_crash() {
        let manager = ProcessManager::new();
        let (killed, metadata) = game("survival");
        manager.killed.insert(killed);
        manager.note_crash(killed, metadata);
        assert!(crashed_instances(&manager).await.is_empty());

        let (crashed, metadata) = game("survival");
        manager.note_crash(crashed, metadata);
        assert_eq!(crashed_instances(&manager).await, ["survival"]);
    }

    #[tokio::test]
    async fn an_instance_keeps_its_latest_crash_until_dismissed() {
        let manager = ProcessManager::new();
        for instance in ["survival", "creative", "survival"] {
            let (id, metadata) = game(instance);
            manager.note_crash(id, metadata);
        }
        assert_eq!(crashed_instances(&manager).await, ["creative", "survival"]);

        manager.dismiss_crash("survival");
        assert_eq!(crashed_instances(&manager).await, ["creative"]);
    }

    #[tokio::test]
    async fn an_instance_launches_once_at_a_time() {
        let manager = ProcessManager::new();
        assert!(manager.begin_launch("survival"));
        assert!(!manager.begin_launch("survival"));
        assert!(manager.begin_launch("creative"));
        manager.end_launch("survival");
        let launching = manager.watch_launching().next().await.unwrap();
        assert_eq!(launching, ["creative"]);
        assert!(manager.begin_launch("survival"));
    }

    #[test]
    fn a_connecting_line_is_a_join() {
        let join = super::old_server_join(
            "2026-01-02 03:04:05 [CLIENT] [INFO] Connecting to play.example, 25566",
        )
        .unwrap()
        .unwrap();
        assert_eq!((join.host.as_str(), join.port), ("play.example", 25566));
        let other = "2026-01-02 03:04:05 [CLIENT] [INFO] Loaded 7 recipes";
        assert_eq!(super::old_server_join(other).unwrap(), None);
    }

    #[tokio::test]
    async fn reads_start_time_of_running_process() {
        let pid = i64::from(std::process::id());
        let start_times = running_process_start_times(vec![pid, i64::MAX])
            .await
            .unwrap();

        let started_at = start_times[&pid];
        let now = chrono::Utc::now().timestamp();
        assert!(started_at > 0 && started_at <= now);
        assert_eq!(start_times.len(), 1);
    }
}
