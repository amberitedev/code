use crate::Engine;
use crate::ErrorKind;
use crate::feeds::{Feeds, LogEvent, LogPayload};
use crate::instances::diagnostics::LastLines;
use crate::instances::worlds::Worlds;
use crate::launcher::sandbox;
use crate::state::DirectoryInfo;
use crate::util::rpc::RpcServer;
use ::instances::{
    RunningInstances, changes,
    io::{IOError, OpenMode, open_no_follow},
};
use anyhow::{Context, bail};
use chrono::{DateTime, NaiveDateTime, Utc};
use copal_run::{End, Output, Server, Start};
use copal_sandbox::{
    SandboxArg, SandboxChild, SandboxCommand, SandboxEnv, SandboxExitStatus,
    SandboxStdio, minecraft::MinecraftCommand,
};
use dashmap::{DashMap, DashSet};
use futures::{Stream, StreamExt};
use parking_lot::Mutex;
use quick_xml::Reader;
use quick_xml::events::Event;
use rsfx::SubscriptionRef;
use rsfx::sql_sqlite::SqliteClient;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashSet;
use std::fmt::Debug;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::process::Command;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::info;
use uuid::Uuid;

/// Relative to the instance directory.
const LAUNCHER_LOG_PATH: [&str; 2] = ["logs", "launcher_log.txt"];
const LOG_BUFFER_CAPACITY: usize = 50_000;
/// A longer event is shown as the lines it has.
const MAX_EVENT_BYTES: usize = 1024 * 1024;
const LAUNCH_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(120);
const OUTPUT_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const LAUNCH_FAILURE_OUTPUT_LINES: usize = 10;
/// A game is another program, so all we can do is look again.
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// How often to ask again whether an earlier game runs, when the system did not say.
const ASK_AGAIN_EVERY: Duration = Duration::from_secs(5);
const SAVE_PLAYTIME_EVERY: Duration = Duration::from_secs(60);
/// A big world can take longer to save, so only a person decides to end the game after this.
const FORCE_STOP_AFTER: Duration = Duration::from_secs(10);

/// What Java writes, beside the output, when it crashes itself.
pub(crate) const JAVA_CRASH: &str = "java-crash.log";

/// See [`JAVA_CRASH`].
pub(crate) fn java_crash(run_folder: &Path) -> PathBuf {
    Output::file(run_folder).with_file_name(JAVA_CRASH)
}

struct LogRingBuffer {
    lines: LastLines,
    /// The sequence number of the last message pushed.
    last: u64,
}

impl LogRingBuffer {
    fn new() -> Self {
        Self {
            lines: LastLines::new(LOG_BUFFER_CAPACITY),
            last: 0,
        }
    }

    fn push(&mut self, line: String) {
        self.lines.push(line);
    }

    fn get_all(&self) -> Vec<String> {
        self.lines.shown()
    }

    fn clear(&mut self) {
        self.lines = LastLines::new(LOG_BUFFER_CAPACITY);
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

/// A game joining a server, as its log reports it.
#[derive(Debug, PartialEq)]
pub(crate) struct ServerJoin {
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) time: DateTime<Utc>,
}

/// The join a log4j event reports, if it reports one.
fn server_join(
    timestamp_millis: i64,
    message: &str,
) -> crate::Result<Option<ServerJoin>> {
    let time = DateTime::from_timestamp(timestamp_millis / 1000, 0)
        .context("failed to convert timestamp to DateTime")?;
    Ok(join_in(message, time))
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

/// What a later start of this program needs to go on with a game.
struct GameRow {
    instance_id: String,
    started_at: i64,
    /// Until when its play time is saved.
    counted_until: i64,
    /// Whether Minecraft itself was told to start.
    launched: bool,
    xml_logging: bool,
    can_ask: bool,
    post_exit_command: Option<String>,
    /// JSON of the variables for that command.
    post_exit_env: String,
}

impl GameRow {
    async fn insert(&self, pool: &SqliteClient) -> crate::Result<()> {
        sqlx::query!(
            "
			INSERT OR REPLACE INTO running_games
				(instance_id, started_at, counted_until, launched, xml_logging,
				 can_ask, post_exit_command, post_exit_env)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			",
            self.instance_id,
            self.started_at,
            self.counted_until,
            self.launched,
            self.xml_logging,
            self.can_ask,
            self.post_exit_command,
            self.post_exit_env,
        )
        .execute(pool)
        .await?;
        Ok(())
    }

    async fn all(pool: &SqliteClient) -> crate::Result<Vec<Self>> {
        Ok(sqlx::query_as!(
            Self,
            r#"
			SELECT instance_id, started_at, counted_until,
				launched AS "launched: bool", xml_logging AS "xml_logging: bool",
				can_ask AS "can_ask: bool", post_exit_command, post_exit_env
			FROM running_games
			"#
        )
        .fetch_all(pool)
        .await?)
    }

    async fn remove(pool: &SqliteClient, instance_id: &str) {
        if let Err(error) = sqlx::query!(
            "DELETE FROM running_games WHERE instance_id = ?",
            instance_id,
        )
        .execute(pool)
        .await
        {
            tracing::warn!(
                "Failed to forget the game of {instance_id}: {error}"
            );
        }
    }
}

enum Printed {
    Line(String),
    Event(Log4jEvent),
}

/// Puts what a game prints back together. Newer games print each event as XML over a few lines, and
/// what others print as it is comes in between.
struct GameLog {
    xml: bool,
    /// The lines of the event that is not complete yet.
    event: String,
}

impl GameLog {
    const START: &str = "<log4j:Event ";
    const END: &str = "</log4j:Event>";

    fn new(xml: bool) -> Self {
        Self {
            xml,
            event: String::new(),
        }
    }

    fn push(&mut self, line: &str) -> Vec<Printed> {
        if !self.xml {
            return vec![Printed::Line(line.trim_ascii_end().to_owned())];
        }
        let mut printed = Vec::new();
        // A message can have anything in it, also what looks like an event.
        if !self.in_message()
            && let Some(start) = line.find(Self::START)
        {
            printed.extend(self.rest());
            let (before, event) = line.split_at(start);
            printed.extend(plain(before));
            self.event.push_str(event);
        } else if self.event.is_empty() {
            printed.extend(plain(line));
        } else {
            self.event.push('\n');
            self.event.push_str(line);
        }
        if !self.in_message() && self.event.trim_end().ends_with(Self::END) {
            match log_event(&self.event) {
                Some(event) => {
                    self.event.clear();
                    printed.push(Printed::Event(event));
                }
                None => printed.extend(self.rest()),
            }
        } else if line.len() >= Output::LINE_BYTES
            || self.event.len() >= MAX_EVENT_BYTES
        {
            // A line that long was cut off, and maybe the end of the message with it.
            printed.extend(self.rest());
        }
        printed
    }

    fn in_message(&self) -> bool {
        self.event.rfind("<![CDATA[") > self.event.rfind("]]>")
    }

    /// The lines of an event that never ended.
    fn rest(&mut self) -> Vec<Printed> {
        std::mem::take(&mut self.event)
            .lines()
            .filter_map(plain)
            .collect()
    }
}

fn plain(line: &str) -> Option<Printed> {
    let line = line.trim_ascii_end();
    (!line.is_empty()).then(|| Printed::Line(line.to_owned()))
}

/// Reads one event, from its start to its end.
fn log_event(xml: &str) -> Option<Log4jEvent> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().enable_all_checks(false);
    let mut event = Log4jEvent::default();
    let mut content = String::new();
    loop {
        match reader.read_event().ok()? {
            Event::Eof => break,
            Event::Start(tag) => {
                content.clear();
                if tag.name().as_ref() != "log4j:Event" {
                    continue;
                }
                for attribute in tag.attributes().flatten() {
                    let value = attribute.value.into_owned();
                    match attribute.key.into_inner() {
                        "logger" => event.logger_name = Some(value),
                        "level" => event.level = Some(value),
                        "thread" => event.thread_name = Some(value),
                        "timestamp" => {
                            event.timestamp_millis = value.parse().ok()
                        }
                        _ => {}
                    }
                }
            }
            Event::Text(text) => content.push_str(&text.xml11_content()),
            Event::CData(text) => content.push_str(&text.xml11_content()),
            Event::End(tag) => match tag.name().as_ref() {
                "log4j:Message" => {
                    event.message = Some(std::mem::take(&mut content))
                }
                "log4j:Throwable" if !content.is_empty() => {
                    event.throwable = Some(std::mem::take(&mut content));
                }
                _ => {}
            },
            _ => {}
        }
    }
    event.message.is_some().then_some(event)
}

/// Whether the game failed. One that Minecraft ends after a crash can still have the exit code 0, which
/// only the program that started it knows. Without that code, a mod that ends Java the hard way looks
/// like somebody killed the game.
fn failed(status: Option<SandboxExitStatus>, end: Option<&End>) -> bool {
    match end {
        Some(
            End::Crashed { .. } | End::NeverReady { .. } | End::OutOfMemory,
        ) => true,
        Some(End::Killed) => status.is_none_or(|status| !status.success()),
        Some(End::Stopped) | None => {
            status.is_some_and(|status| !status.success())
        }
    }
}

/// On Unix a program stays listed until its parent asks for how it ended, so the parent asks that.
/// When the system does not say, the game may well run.
fn still_runs(child: Option<&mut SandboxChild>, server: &Server) -> bool {
    match child.map(SandboxChild::try_wait) {
        Some(Ok(status)) => status.is_none(),
        Some(Err(_)) | None => server.is_running().unwrap_or(true),
    }
}

/// Windows hands a child everything we may pass on, so whoever reads our output would wait for the
/// game to end too.
#[cfg(windows)]
fn keep_own_output() {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::{
        HANDLE, HANDLE_FLAG_INHERIT, HANDLE_FLAGS, SetHandleInformation,
    };

    for ours in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        // SAFETY: it accepts any handle, and fails on one that is not valid.
        let _ = unsafe {
            SetHandleInformation(
                HANDLE(ours),
                HANDLE_FLAG_INHERIT.0,
                HANDLE_FLAGS(0),
            )
        };
    }
}

/// Starts Java in its sandbox, in a way that a later start of this program finds it again.
async fn start_java(
    sandbox_env: SandboxEnv,
    mut command: SandboxCommand,
    sandboxed: bool,
    wrapper: Option<Vec<String>>,
    run_folder: &Path,
) -> crate::Result<(Server, SandboxChild)> {
    #[cfg(windows)]
    keep_own_output();
    let args = std::mem::take(&mut command.args)
        .into_iter()
        .map(SandboxArg::into_os_string);
    let folder = command.working_directory.clone().unwrap_or_default();
    let start =
        Start::game(command.executable.clone(), folder, run_folder).args(args);
    #[cfg(windows)]
    let start = if sandboxed {
        start.sandbox(command.sid()?)
    } else {
        start
    };
    #[cfg(not(windows))]
    let _ = sandboxed;

    let spawned = Arc::new(Mutex::new(None));
    let started = {
        let spawned = Arc::clone(&spawned);
        let runtime = tokio::runtime::Handle::current();
        start
            .start_with(move |launch| {
                command.executable = launch.java;
                command.args =
                    launch.args.into_iter().map(Into::into).collect();
                command.read_only_paths.push(launch.agent_folder);
                command.read_write_paths.push(launch.java_folder);
                command.stdout = SandboxStdio::File(launch.output.try_clone()?);
                command.stderr = SandboxStdio::File(launch.output);
                if let Some(wrapper) = wrapper {
                    wrap(&mut command, wrapper);
                }
                let child = runtime.block_on(sandbox_env.spawn(command));
                let pid = child.as_ref().ok().and_then(SandboxChild::id);
                *spawned.lock() = Some(child);
                pid.ok_or_else(|| std::io::Error::other("Java did not start"))
            })
            .await
    };
    let child = spawned.lock().take();
    match (started, child) {
        (Ok(server), Some(Ok(child))) => Ok((server, child)),
        (_, Some(Err(error))) => Err(anyhow::Error::from_boxed(error.into())),
        (Err(error), child) => {
            if let Some(Ok(mut child)) = child {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
            Err(anyhow::Error::from(error).context("starting Java"))
        }
        (Ok(_), None) => unreachable!("a start without a process is an error"),
    }
}

/// Ends a Java that could not start Minecraft, so there is no world to save.
async fn end_failed(
    server: &Server,
    child: &mut SandboxChild,
) -> Option<SandboxExitStatus> {
    if let Ok(Some(status)) = child.try_wait() {
        return Some(status);
    }
    if server.kill().await.is_err() {
        let _ = child.kill().await;
    }
    child.wait().await.ok()
}

/// Does for the sandbox of a game what the program that started it did, until the game has `ended`. The
/// game goes on without that when it fails.
async fn look_after_sandbox(
    file: PathBuf,
    engine: Weak<Engine>,
    ended: CancellationToken,
) {
    let resumed = tokio::select! {
        resumed = sandbox::resume(file, &engine) => resumed,
        () = ended.cancelled() => return,
    };
    match resumed {
        Ok(_resumed) => ended.cancelled().await,
        Err(error) => tracing::warn!(
            "A running game can no longer ask for what is outside of its sandbox: {error:#}"
        ),
    }
}

/// Has an instance count as running while its game starts.
struct Starting<'a> {
    unsure: &'a DashSet<String>,
    instance_id: &'a str,
}

impl<'a> Starting<'a> {
    fn new(unsure: &'a DashSet<String>, instance_id: &'a str) -> Self {
        unsure.insert(instance_id.to_owned());
        Self {
            unsure,
            instance_id,
        }
    }
}

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        self.unsure.remove(self.instance_id);
    }
}

/// Waits for the output of a game that has ended, but not for ever: the next game writes to the same
/// file.
async fn read_the_rest(mut reader: JoinHandle<()>) {
    if tokio::time::timeout(OUTPUT_DRAIN_TIMEOUT, &mut reader)
        .await
        .is_err()
    {
        reader.abort();
    }
}

/// The user's own command around Java.
fn wrap(command: &mut SandboxCommand, mut wrapper: Vec<String>) {
    let wrapper_executable = wrapper.remove(0);
    let java = std::mem::replace(
        &mut command.executable,
        PathBuf::from(wrapper_executable),
    );
    let mut args = Vec::with_capacity(wrapper.len() + 1 + command.args.len());
    args.extend(wrapper.into_iter().map(Into::into));
    args.push(java.into_os_string().into());
    args.append(&mut command.args);
    command.args = args;
}

/// The seconds since then. A clock that went back counts nothing.
fn uncounted(counted_until: i64) -> u64 {
    u64::try_from(Utc::now().timestamp() - counted_until).unwrap_or(0)
}

/// Sends the play time to Modrinth. Kept and sent after the next game when it fails. It can take
/// seconds, which nothing waits for.
async fn submit_play_time(engine: Weak<Engine>, instance_id: String) {
    let Some(engine) = engine.upgrade() else {
        return;
    };
    if let Err(error) =
        crate::api::instance::try_update_playtime_by_instance_id(
            &engine,
            &instance_id,
        )
        .await
    {
        tracing::warn!(
            "Failed to update playtime for instance {instance_id}: {error}"
        );
    }
}

pub struct ProcessManager {
    pool: SqliteClient,
    directories: DirectoryInfo,
    feeds: Feeds,
    worlds: Worlds,
    processes: DashMap<Uuid, Process>,
    /// Instances with a game of which nobody can say yet whether it runs, or that is starting. They
    /// count as running.
    unsure: DashSet<String>,
    running: SubscriptionRef<Vec<ProcessMetadata>>,
    log_buffers: LogBuffers,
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

impl RunningInstances for ProcessManager {
    fn is_running(&self, instance_id: &str) -> bool {
        ProcessManager::is_running(self, instance_id)
    }
}

impl ProcessManager {
    pub(crate) fn new(
        pool: SqliteClient,
        directories: DirectoryInfo,
        feeds: Feeds,
        worlds: Worlds,
    ) -> Self {
        Self {
            pool,
            directories,
            feeds,
            worlds,
            processes: DashMap::new(),
            unsure: DashSet::new(),
            running: SubscriptionRef::new(Vec::new()),
            log_buffers: LogBuffers::default(),
            killed: DashSet::new(),
            crashes: SubscriptionRef::new(Vec::new()),
            launching: SubscriptionRef::new(Vec::new()),
        }
    }

    /// Reads `output` as a game of `instance_id` printed it.
    #[cfg(test)]
    pub(crate) async fn print(&self, instance_id: &str, output: &[u8]) {
        for line in String::from_utf8_lossy(output).lines() {
            self.show(instance_id, Printed::Line(line.to_owned()), None)
                .await;
        }
    }

    /// Records that a game exited. Its last play time is saved before it leaves the running games,
    /// so whoever follows them reads the instance with it.
    pub(crate) async fn record_exit(
        &self,
        instance_id: &str,
        uuid: Uuid,
        unsaved_seconds: u64,
    ) {
        if let Err(error) = self.finish(instance_id, unsaved_seconds).await {
            tracing::warn!(
                "Failed to save the last play time of {instance_id}: {error}"
            );
        }
        self.remove(uuid);
        changes::play(&self.pool);
    }

    /// Saves the last play time of a game that ended and forgets the game. Both or none, so that the
    /// next start of this program counts what is not saved, unless the instance was played again.
    async fn finish(
        &self,
        instance_id: &str,
        unsaved_seconds: u64,
    ) -> crate::Result<()> {
        self.pool
            .with_transaction(async |tx| {
                ::instances::commands::add_instance_recent_playtime(
                    instance_id,
                    unsaved_seconds,
                    &mut *tx,
                )
                .await?;
                sqlx::query!(
                    "DELETE FROM running_games WHERE instance_id = ?",
                    instance_id,
                )
                .execute(&mut *tx)
                .await?;
                Ok::<_, crate::Error>(())
            })
            .await
    }

    async fn show(
        &self,
        instance_id: &str,
        printed: Printed,
        log_file: Option<&File>,
    ) {
        let (text, join) = match &printed {
            Printed::Line(line) => (format!("{line}\n"), old_server_join(line)),
            Printed::Event(event) => {
                let mut text =
                    Process::format_log4j_entry(event).unwrap_or_default();
                text.push_str(event.throwable.as_deref().unwrap_or_default());
                let join = match (event.timestamp_millis, &event.message) {
                    (Some(at), Some(message)) => {
                        server_join(at, message.trim())
                    }
                    _ => Ok(None),
                };
                (text, join)
            }
        };
        if let Err(error) = Process::append_to_log_file(log_file, &text) {
            tracing::warn!("Failed to write to log file: {error}");
        }
        match join {
            Ok(Some(join)) => self.worlds.record_join(instance_id, join).await,
            Ok(None) => {}
            Err(error) => {
                tracing::error!("Failed to handle server join logging: {error}")
            }
        }
        let (buffers, feeds) = (&self.log_buffers, &self.feeds);
        match printed {
            Printed::Line(line) => {
                Process::emit_legacy_log(buffers, feeds, instance_id, &line)
                    .await
            }
            Printed::Event(event) => {
                Process::emit_log4j_event(buffers, feeds, instance_id, &event)
                    .await
            }
        }
    }

    /// Reads what the game prints from its first line that is kept, until it has `ended`.
    fn read_output(
        self: &Arc<Self>,
        instance_id: &str,
        run_folder: &Path,
        ended: CancellationToken,
        log_file: Option<Arc<File>>,
        xml_logging: bool,
    ) -> JoinHandle<()> {
        let manager = Arc::clone(self);
        let instance_id = instance_id.to_owned();
        let run_folder = run_folder.to_owned();
        tokio::spawn(async move {
            let mut output = match Output::last(&run_folder, usize::MAX).await {
                Ok(output) => output,
                Err(error) => {
                    tracing::warn!(
                        "Cannot read what {instance_id} prints: {error}"
                    );
                    return;
                }
            };
            let mut log = GameLog::new(xml_logging);
            let mut can_read = true;
            loop {
                // Asked first, so that what it printed last is still read.
                let is_last = ended.is_cancelled();
                let lines = output.read().await;
                if let Err(error) = &lines
                    && can_read
                {
                    tracing::warn!(
                        "Failed to read what {instance_id} prints: {error}"
                    );
                }
                can_read = lines.is_ok();
                let lines = lines.unwrap_or_default();
                for printed in lines.iter().flat_map(|line| log.push(line)) {
                    manager
                        .show(&instance_id, printed, log_file.as_deref())
                        .await;
                }
                if !lines.is_empty() {
                    continue;
                }
                if is_last {
                    break;
                }
                tokio::select! {
                    () = tokio::time::sleep(LOOK_EVERY) => {}
                    () = ended.cancelled() => {}
                }
            }
            for printed in log.rest() {
                manager
                    .show(&instance_id, printed, log_file.as_deref())
                    .await;
            }
        })
    }

    /// The log for this run, started over.
    fn open_log(
        &self,
        instance_path: &str,
        at: DateTime<Utc>,
    ) -> Option<Arc<File>> {
        let instance_dir = self.directories.instances_dir().join(instance_path);
        let relative_log_path = PathBuf::from_iter(LAUNCHER_LOG_PATH);
        let log_header = format!(
            "# Minecraft launcher log started at {}\n# Instance: {instance_path} \n\n\n",
            at.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S")
        );
        open_no_follow(&instance_dir, &relative_log_path, OpenMode::Truncate)
            .and_then(|mut file| {
                file.write_all(log_header.as_bytes())?;
                Ok(Arc::new(file))
            })
            .inspect_err(|error| {
                tracing::warn!(
                    "Unable to write launcher log {}: {error}",
                    instance_dir.join(&relative_log_path).display()
                );
            })
            .ok()
    }

    /// Goes on with the games that an earlier start of this program left running, and counts the
    /// play time of those that ended since. Before anything asks which instances run.
    pub(crate) async fn pick_up(
        self: &Arc<Self>,
        engine: &Weak<Engine>,
    ) -> crate::Result<()> {
        let files = self.directories.launcher_files_dir();
        if let Err(error) = copal_sandbox::minecraft::forget_secrets(&files) {
            tracing::warn!("Cannot delete what games started with: {error}");
        }
        for row in GameRow::all(&self.pool).await? {
            self.unsure.insert(row.instance_id.clone());
            if let Some(row) = self.look_for(row, engine).await {
                let manager = Arc::clone(self);
                let engine = engine.clone();
                tokio::spawn(async move {
                    let mut unknown = Some(row);
                    while let Some(row) = unknown {
                        tokio::time::sleep(ASK_AGAIN_EVERY).await;
                        unknown = manager.look_for(row, &engine).await;
                    }
                });
            }
        }
        Ok(())
    }

    /// Gives the row back when its game may still run and nobody follows it.
    async fn look_for(
        self: &Arc<Self>,
        row: GameRow,
        engine: &Weak<Engine>,
    ) -> Option<GameRow> {
        let run_folder = self.directories.run_folder(&row.instance_id);
        let instance_id = row.instance_id.clone();
        let done = match Server::find(&run_folder).await {
            Err(error) => {
                tracing::warn!(
                    "Cannot tell whether {instance_id} still runs: {error}"
                );
                return Some(row);
            }
            Ok(Some(server)) if row.launched => {
                self.go_on(&row, server, engine).await
            }
            // It still waits for us to tell it to start, so there is no world to lose.
            Ok(Some(server)) => match server.kill().await {
                Ok(()) => self.forget_unplayed(&instance_id).await,
                Err(error) => Err(IOError::from(error).into()),
            },
            Ok(None) if row.launched => {
                self.count_ended(&row, &run_folder, engine).await
            }
            Ok(None) => self.forget_unplayed(&instance_id).await,
        };
        if let Err(error) = done {
            tracing::warn!(
                "Failed to go on with the game of {instance_id}: {error:#}"
            );
            return Some(row);
        }
        self.unsure.remove(&instance_id);
        None
    }

    /// Forgets a game that ended before Minecraft started.
    async fn forget_unplayed(&self, instance_id: &str) -> crate::Result<()> {
        sandbox::forget(self.directories.sandbox_file(instance_id)).await?;
        GameRow::remove(&self.pool, instance_id).await;
        Ok(())
    }

    async fn count_ended(
        &self,
        row: &GameRow,
        run_folder: &Path,
        engine: &Weak<Engine>,
    ) -> crate::Result<()> {
        // At least until it last printed something. Nobody was there to see it end.
        let last_printed = tokio::fs::metadata(Output::file(run_folder))
            .await
            .and_then(|file| file.modified())
            .map_or(row.counted_until, |at| {
                DateTime::<Utc>::from(at).timestamp()
            });
        let seconds = u64::try_from(last_printed - row.counted_until);
        sandbox::forget(self.directories.sandbox_file(&row.instance_id))
            .await?;
        self.finish(&row.instance_id, seconds.unwrap_or(0)).await?;
        changes::play(&self.pool);
        tokio::spawn(submit_play_time(engine.clone(), row.instance_id.clone()));
        Ok(())
    }

    async fn go_on(
        self: &Arc<Self>,
        row: &GameRow,
        server: Server,
        engine: &Weak<Engine>,
    ) -> crate::Result<()> {
        let Some(instance) =
            ::instances::adapters::sqlite::instance_rows::get_instance_by_id(
                &row.instance_id,
                &self.pool,
            )
            .await?
        else {
            return Ok(());
        };
        let start_time =
            DateTime::from_timestamp(row.started_at, 0).unwrap_or_default();
        let log_file = self.open_log(&instance.path, start_time);
        let ended = CancellationToken::new();
        let reader = self.read_output(
            &instance.id,
            &self.directories.run_folder(&instance.id),
            ended.clone(),
            log_file.clone(),
            row.xml_logging,
        );
        let metadata = ProcessMetadata {
            uuid: Uuid::new_v4(),
            start_time,
            instance_id: instance.id,
            instance_path: instance.path,
            instance_name: instance.name,
            stop: if row.can_ask { Stop::Ask } else { Stop::Force },
        };
        info!(instance_id = %metadata.instance_id, "Going on with a game that kept running");
        tokio::spawn(look_after_sandbox(
            self.directories.sandbox_file(&metadata.instance_id),
            engine.clone(),
            ended.clone(),
        ));
        self.follow(
            Followed {
                metadata,
                child: None,
                rpc_server: None,
                reader,
                ended,
                log_file,
                counted_until: row.counted_until,
                post_exit_command: row.post_exit_command.clone(),
                post_exit_env: serde_json::from_str(&row.post_exit_env)
                    .unwrap_or_default(),
                engine: engine.clone(),
            },
            Arc::new(server),
        );
        Ok(())
    }

    /// Lists the game as running and follows it until it ends.
    fn follow(self: &Arc<Self>, followed: Followed, server: Arc<Server>) {
        self.processes.insert(
            followed.metadata.uuid,
            Process {
                metadata: followed.metadata.clone(),
                server: Arc::clone(&server),
            },
        );
        self.publish();
        let manager = Arc::clone(self);
        tokio::spawn(async move {
            if let Err(error) = manager.until_end(followed, &server).await {
                tracing::error!("Failed to finish after a game: {error:#}");
            }
        });
        changes::play(&self.pool);
    }

    /// Follows the game until it exits, then records the exit and, unless it failed, runs the
    /// instance's post-exit command.
    async fn until_end(
        &self,
        followed: Followed,
        server: &Server,
    ) -> crate::Result<()> {
        let Followed {
            metadata,
            mut child,
            rpc_server,
            reader,
            ended,
            log_file,
            mut counted_until,
            post_exit_command,
            post_exit_env,
            engine,
        } = followed;
        let ProcessMetadata {
            uuid,
            instance_id,
            instance_path,
            ..
        } = metadata;
        let mut counted_at = tokio::time::Instant::now();
        while still_runs(child.as_mut(), server) {
            tokio::time::sleep(LOOK_EVERY).await;
            if counted_at.elapsed() >= SAVE_PLAYTIME_EVERY {
                counted_at = tokio::time::Instant::now();
                counted_until =
                    self.count_play_time(&instance_id, counted_until).await;
            }
        }
        drop(rpc_server);
        let status = match &mut child {
            Some(child) => child.wait().await.ok(),
            None => None,
        };
        // Before the row goes, as the next start of the game empties the folder.
        let end = Server::ended(&self.directories.run_folder(&instance_id))
            .await
            .inspect_err(|error| {
                tracing::warn!("Cannot tell how {instance_id} ended: {error}")
            })
            .ok()
            .flatten();
        ended.cancel();
        read_the_rest(reader).await;

        let failed = failed(status, end.as_ref());
        if failed {
            self.record_crash(uuid);
        }
        let unsaved_seconds = uncounted(counted_until);
        let file = self.directories.sandbox_file(&instance_id);
        if let Err(error) = sandbox::forget(file).await {
            tracing::warn!("Failed to clean up after {instance_id}: {error:#}");
        }
        self.record_exit(&instance_id, uuid, unsaved_seconds).await;

        tokio::spawn(submit_play_time(engine, instance_id));

        let how = match status {
            Some(status) => status.to_string(),
            None => end.map_or("unknown".to_owned(), |end| format!("{end:?}")),
        };
        if let Err(e) = Process::append_to_log_file(
            log_file.as_deref(),
            &format!("\n# Process exited with status: {how}\n"),
        ) {
            tracing::warn!("Failed to write exit status to log file: {}", e);
        }
        drop(log_file);

        if !failed {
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
                    command.args(cmd).envs(post_exit_env).current_dir(
                        self.directories.instances_dir().join(&instance_path),
                    );
                    command.spawn().map_err(IOError::from)?;
                }
            }
        }

        Ok(())
    }

    /// Saves the play time since `counted_until`, and until when it is saved now.
    async fn count_play_time(
        &self,
        instance_id: &str,
        counted_until: i64,
    ) -> i64 {
        let now = Utc::now().timestamp();
        let seconds = u64::try_from(now - counted_until).unwrap_or(0);
        // Both or none, so that no minute counts twice.
        let counted = self.pool.with_transaction(async |tx| {
            ::instances::commands::add_instance_recent_playtime(
                instance_id,
                seconds,
                &mut *tx,
            )
            .await?;
            sqlx::query!(
                "UPDATE running_games SET counted_until = ? WHERE instance_id = ?",
                now,
                instance_id,
            )
            .execute(&mut *tx)
            .await?;
            Ok::<_, crate::Error>(())
        });
        if let Err(error) = counted.await {
            tracing::warn!(
                "Failed to save the play time of {instance_id}: {error}"
            );
            return counted_until;
        }
        changes::play(&self.pool);
        now
    }

    /// Whether the instance runs here, or may run since an earlier start of this program.
    pub fn is_running(&self, instance_id: &str) -> bool {
        self.unsure.contains(instance_id)
            || self
                .processes
                .iter()
                .any(|process| process.metadata.instance_id == instance_id)
    }

    /// Has the instance count as running, without a game.
    #[cfg(test)]
    pub(crate) fn pretend_running(&self, instance_id: &str) {
        self.unsure.insert(instance_id.to_owned());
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

    /// Starts a game that goes on when this program ends, and returns once Minecraft itself starts.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn insert_new_process(
        self: &Arc<Self>,
        engine: Weak<Engine>,
        instance_id: &str,
        instance_path: &str,
        instance_name: &str,
        sandbox_env: &SandboxEnv,
        sandboxed: bool,
        mc_command: MinecraftCommand,
        wrapper: Option<Vec<String>>,
        post_exit_command: Option<String>,
        post_exit_env: Vec<(String, String)>,
        xml_logging: bool,
        rpc_server: RpcServer,
        prepare_minecraft: impl AsyncFnOnce(
            &ProcessMetadata,
            &RpcServer,
        ) -> crate::Result<()>,
    ) -> crate::Result<ProcessMetadata> {
        let run_folder = self.directories.run_folder(instance_id);
        // The row of a game that may still run stays, or nobody would look for that game anymore.
        if Server::find(&run_folder)
            .await
            .context("looking for an earlier game")?
            .is_some()
        {
            bail!(ErrorKind::LauncherError(format!(
                "instance {instance_id} is already running"
            )));
        }
        if let Some(mut buf) = self.log_buffers.buffers.get_mut(instance_id) {
            buf.clear();
        }
        let start_time = Utc::now();
        let metadata = ProcessMetadata {
            uuid: Uuid::new_v4(),
            start_time,
            instance_id: instance_id.to_string(),
            instance_path: instance_path.to_string(),
            instance_name: instance_name.to_string(),
            // A game is asked over a connection that it makes to us. In a sandbox that takes the
            // network, except on Windows, where it is a pipe.
            stop: if !sandboxed || cfg!(windows) || mc_command.rules.internet {
                Stop::Ask
            } else {
                Stop::Force
            },
        };

        let mut command =
            copal_sandbox::minecraft::setup_minecraft_command(mc_command)
                .await
                .map_err(|error| anyhow::Error::from_boxed(error.into()))?;
        let synced_options_dir = self.directories.synced_options_dir();
        command.ensure_dirs_exist.push(synced_options_dir.clone());
        command.read_write_paths.push(synced_options_dir);
        #[cfg(windows)]
        crate::launcher::repair::repair_for(
            &mut command,
            &self.directories,
            self.directories.instances_dir().join(instance_path),
        );

        // Whoever asked for the game may be gone before Java runs, such as a page that closed. With only
        // half of this done, a game would run that nobody knows of.
        rsfx::uninterruptible(async {
            // Before it starts, so that no game ever runs that a later start does not look for.
            let started_at = start_time.timestamp();
            GameRow {
                instance_id: instance_id.to_owned(),
                started_at,
                counted_until: started_at,
                launched: false,
                xml_logging,
                can_ask: metadata.stop == Stop::Ask,
                post_exit_env: match &post_exit_command {
                    Some(_) => serde_json::to_string(&post_exit_env)?,
                    None => "[]".to_owned(),
                },
                post_exit_command: post_exit_command.clone(),
            }
            .insert(&self.pool)
            .await?;
            let _starting = Starting::new(&self.unsure, instance_id);

            info!("spawning Minecraft process using sandbox {sandbox_env:?}");
            let started = start_java(
                sandbox_env.clone(),
                command,
                sandboxed,
                wrapper,
                &run_folder,
            )
            .await;
            let (server, mut child) = match started {
                Ok(started) => started,
                Err(error) => {
                    GameRow::remove(&self.pool, instance_id).await;
                    return Err(error);
                }
            };
            self.dismiss_crash(instance_id);

            // Not before the start: Windows renames no folder with an open file in it, and a repair
            // may have to rename this one's.
            let log_file = self.open_log(instance_path, start_time);
            let ended = CancellationToken::new();
            let reader = self.read_output(
                instance_id,
                &run_folder,
                ended.clone(),
                log_file.clone(),
                xml_logging,
            );
            if let Err(error) = self
                .launch(&metadata, &rpc_server, &mut child, prepare_minecraft)
                .await
            {
                tracing::error!("Failed to launch Minecraft: {error:#}");
                let status = end_failed(&server, &mut child).await;
                // Otherwise the next start of this program tries it again.
                if let Err(error) = self.forget_unplayed(instance_id).await {
                    tracing::warn!(
                        "Failed to clean up after {instance_id}: {error:#}"
                    );
                }
                ended.cancel();
                read_the_rest(reader).await;
                if let Some(status) = status
                    && let Err(e) = Process::append_to_log_file(
                        log_file.as_deref(),
                        &format!("\n# Process exited with status: {status}\n"),
                    )
                {
                    tracing::warn!(
                        "Failed to write exit status to log file: {e}"
                    );
                }

                let (output, _) = self.get_log_buffer(instance_id);
                let output_tail = output[output
                    .len()
                    .saturating_sub(LAUNCH_FAILURE_OUTPUT_LINES)..]
                    .join("\n");
                if output_tail.is_empty() {
                    return Err(error);
                }
                return Err(ErrorKind::LauncherError(format!(
                    "{error}. Last output:\n{output_tail}"
                ))
                .into());
            }

            self.follow(
                Followed {
                    metadata: metadata.clone(),
                    child: Some(child),
                    rpc_server: Some(rpc_server),
                    reader,
                    ended,
                    log_file,
                    counted_until: started_at,
                    post_exit_command,
                    post_exit_env,
                    engine,
                },
                Arc::new(server),
            );
            Ok(metadata)
        })
        .await
    }

    /// Has the Java that waits for us start Minecraft.
    async fn launch(
        &self,
        metadata: &ProcessMetadata,
        rpc_server: &RpcServer,
        child: &mut SandboxChild,
        prepare_minecraft: impl AsyncFnOnce(
            &ProcessMetadata,
            &RpcServer,
        ) -> crate::Result<()>,
    ) -> crate::Result<()> {
        let rpc_address = rpc_server.address();
        let log_path = self
            .directories
            .instances_dir()
            .join(&metadata.instance_path)
            .join(PathBuf::from_iter(LAUNCHER_LOG_PATH));
        info!(
            %rpc_address,
            log_path = %log_path.display(),
            "waiting for Minecraft launcher RPC initialization"
        );
        // Before Minecraft starts, so that every world is in a game that the next start can look after.
        let file = self.directories.sandbox_file(&metadata.instance_id);
        match child.saved() {
            Some(saved) => sandbox::keep(saved, file)
                .await
                .context("keeping what the sandbox needs")?,
            // Of an earlier game, when it could not be deleted.
            None => sandbox::forget(file).await?,
        }
        let launching = async {
            prepare_minecraft(metadata, rpc_server).await?;
            sqlx::query!(
                "UPDATE running_games SET launched = TRUE WHERE instance_id = ?",
                metadata.instance_id,
            )
            .execute(&self.pool)
            .await?;
            rpc_server.call_method::<()>("launch").await
        };
        let exited = async {
            // TODO: it's not good that we're polling here. we should use `child.wait()`,
            // but that's not cancel-safe (bwrap's isnt cancel safe yet).
            loop {
                tokio::time::sleep(LOOK_EVERY).await;
                match child.try_wait() {
                    Ok(Some(status)) => {
                        break anyhow::Error::from(ErrorKind::LauncherError(
                            format!(
                                "Minecraft launcher exited with {status} before initializing; see {}",
                                log_path.display(),
                            ),
                        ));
                    }
                    Ok(None) => {}
                    Err(error) => {
                        break anyhow::Error::from_boxed(error.into());
                    }
                }
            }
        };
        tokio::select! {
            launched = launching => launched?,
            error = exited => return Err(error),
            () = tokio::time::sleep(LAUNCH_HANDSHAKE_TIMEOUT) => {
                bail!(ErrorKind::LauncherError(format!(
                    "Timed out waiting for Minecraft launcher initialization at {rpc_address}; see {}",
                    log_path.display(),
                )));
            }
        }
        info!(%rpc_address, "Minecraft launcher RPC initialization completed");
        Ok(())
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

    /// Asks the instance's game to save its world and close. `force` ends it without that, and is the
    /// only thing that does.
    pub async fn stop(
        self: &Arc<Self>,
        instance_id: &str,
        force: bool,
    ) -> crate::Result<()> {
        let running = self
            .processes
            .iter()
            .find(|process| process.metadata.instance_id == instance_id)
            .map(|process| {
                (process.metadata.clone(), Arc::clone(&process.server))
            });
        let Some((metadata, server)) = running else {
            if self.unsure.contains(instance_id) {
                bail!(ErrorKind::LauncherError(format!(
                    "the game of {instance_id} cannot be stopped yet, as it is still starting or nobody can tell whether it runs"
                )));
            }
            return Ok(());
        };
        let id = metadata.uuid;
        if force {
            self.killed.insert(id);
            self.kill(instance_id, &server).await?;
        } else if metadata.stop == Stop::Ask {
            self.set_stop(id, Stop::Asked);
            let manager = Arc::clone(self);
            tokio::spawn(async move {
                let force_from = tokio::time::Instant::now() + FORCE_STOP_AFTER;
                match tokio::time::timeout_at(force_from, server.stop()).await {
                    Ok(Ok(())) => tokio::time::sleep_until(force_from).await,
                    Ok(Err(error)) => tracing::warn!(
                        "Failed to ask {} to stop: {error}",
                        metadata.instance_id
                    ),
                    Err(_) => {}
                }
                manager.set_stop(id, Stop::Force);
            });
        }
        Ok(())
    }

    /// Ends a game at once, without saving.
    async fn kill(
        &self,
        instance_id: &str,
        server: &Server,
    ) -> crate::Result<()> {
        let file = self.directories.sandbox_file(instance_id);
        match sandbox::end(file).await {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(error) => tracing::warn!(
                "Failed to end the sandbox of {instance_id}: {error:#}"
            ),
        }
        Ok(server.kill().await.map_err(IOError::from)?)
    }

    /// Asks every game to save its world and close, and returns once all of them have ended. For where no
    /// game can go on without this program.
    pub async fn close_all(&self) {
        let mut asked = HashSet::new();
        let mut running = pin!(self.watch());
        loop {
            let games: Vec<_> = self
                .processes
                .iter()
                .map(|game| (*game.key(), Arc::clone(&game.server)))
                .collect();
            if games.is_empty() {
                return;
            }
            for (id, server) in games {
                if asked.contains(&id) {
                    continue;
                }
                match server.stop().await {
                    Ok(()) => _ = asked.insert(id),
                    // One that is still loading may not answer yet.
                    Err(error) => {
                        tracing::warn!(
                            "Failed to ask a game to close: {error}"
                        );
                    }
                }
            }
            let _ = tokio::time::timeout(ASK_AGAIN_EVERY, running.next()).await;
        }
    }

    fn set_stop(&self, id: Uuid, stop: Stop) {
        if let Some(mut process) = self.processes.get_mut(&id) {
            process.metadata.stop = stop;
        }
        self.publish();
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
pub struct ProcessMetadata {
    pub uuid: Uuid,
    pub instance_id: String,
    pub instance_path: String,
    pub instance_name: String,
    pub start_time: DateTime<Utc>,
    pub stop: Stop,
}

/// What stopping a game does now.
#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    /// Asks it to save its world and close.
    Ask,
    /// It was just asked, and nothing more happens.
    Asked,
    /// Ends it without saving: it cannot be asked, or did not close.
    Force,
}

struct Process {
    metadata: ProcessMetadata,
    server: Arc<Server>,
}

/// A game, and what is left to do when it ends.
struct Followed {
    metadata: ProcessMetadata,
    /// Of a game that this program started itself.
    child: Option<SandboxChild>,
    rpc_server: Option<RpcServer>,
    reader: JoinHandle<()>,
    /// Tells the reader to stop once it has read everything.
    ended: CancellationToken,
    log_file: Option<Arc<File>>,
    counted_until: i64,
    post_exit_command: Option<String>,
    post_exit_env: Vec<(String, String)>,
    engine: Weak<Engine>,
}

#[derive(Debug, Default, Serialize, Deserialize, Clone)]
pub struct Log4jEvent {
    pub timestamp_millis: Option<i64>,
    pub logger_name: Option<String>,
    pub level: Option<String>,
    pub thread_name: Option<String>,
    pub message: Option<String>,
    pub throwable: Option<String>,
}

impl Process {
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
}

#[cfg(test)]
mod outlives;

#[cfg(test)]
mod tests {
    use super::{GameLog, Printed, ProcessManager, ProcessMetadata, Stop};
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
            stop: Stop::Ask,
        };
        (uuid, metadata)
    }

    async fn crashed_instances(manager: &ProcessManager) -> Vec<String> {
        let crashes = manager.watch_crashes().next().await.unwrap();
        crashes.into_iter().map(|crash| crash.instance_id).collect()
    }

    #[tokio::test]
    async fn a_killed_game_is_no_crash() {
        let dir = tempfile::tempdir().unwrap();
        let engine =
            crate::state::tests::engine(dir.path().to_path_buf()).await;
        let manager = &engine.process_manager;
        let (killed, metadata) = game("survival");
        manager.killed.insert(killed);
        manager.note_crash(killed, metadata);
        assert!(crashed_instances(manager).await.is_empty());

        let (crashed, metadata) = game("survival");
        manager.note_crash(crashed, metadata);
        assert_eq!(crashed_instances(manager).await, ["survival"]);
    }

    #[tokio::test]
    async fn an_instance_keeps_its_latest_crash_until_dismissed() {
        let dir = tempfile::tempdir().unwrap();
        let engine =
            crate::state::tests::engine(dir.path().to_path_buf()).await;
        let manager = &engine.process_manager;
        for instance in ["survival", "creative", "survival"] {
            let (id, metadata) = game(instance);
            manager.note_crash(id, metadata);
        }
        assert_eq!(crashed_instances(manager).await, ["creative", "survival"]);

        manager.dismiss_crash("survival");
        assert_eq!(crashed_instances(manager).await, ["creative"]);
    }

    #[tokio::test]
    async fn an_instance_launches_once_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let engine =
            crate::state::tests::engine(dir.path().to_path_buf()).await;
        let manager = &engine.process_manager;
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

    fn read(log: &mut GameLog, printed: &str) -> Vec<String> {
        let mut read: Vec<_> =
            printed.lines().flat_map(|line| log.push(line)).collect();
        read.extend(log.rest());
        read.into_iter()
            .map(|printed| match printed {
                Printed::Line(line) => format!("line {line}"),
                Printed::Event(event) => format!(
                    "{} {} {}",
                    event.level.unwrap(),
                    event.message.unwrap(),
                    event.throwable.unwrap_or_default()
                ),
            })
            .collect()
    }

    #[test]
    fn a_message_whose_end_was_cut_off_holds_up_nothing() {
        let mut log = GameLog::new(true);
        let start = "  <log4j:Message><![CDATA[";
        let long = start.to_owned()
            + &"a".repeat(copal_run::Output::LINE_BYTES - start.len());
        log.push("<log4j:Event level=\"INFO\">");
        assert_eq!(log.push(&long).len(), 2);
        assert_eq!(read(&mut log, "a plain line"), ["line a plain line"]);
    }

    #[test]
    fn what_a_game_prints_does_not_fill_the_memory() {
        let line = "a".repeat(copal_run::Output::LINE_BYTES - 1);
        let mut log = GameLog::new(true);
        log.push("<log4j:Event level=\"INFO\">");
        log.push("  <log4j:Message><![CDATA[");
        let let_go = (0..100).any(|_| !log.push(&line).is_empty());
        assert!(let_go, "a message that never ends is kept");

        let buffers = super::LogBuffers::default();
        buffers.push("mine", ["first".to_owned()]);
        for _ in 0..1000 {
            buffers.push("mine", [line.clone()]);
        }
        buffers.push("mine", ["last".to_owned()]);
        let lines = buffers.buffers.get("mine").unwrap().get_all();
        assert!(lines.iter().map(String::len).sum::<usize>() < 10_000_000);
        assert!(lines[0].starts_with("[The start of this log is left out"));
        assert_eq!(lines.last().unwrap(), "last");
    }

    #[test]
    fn events_and_plain_lines_are_told_apart() {
        let printed = r#"  <log4j:Message><![CDATA[its start was not kept]]></log4j:Message>
</log4j:Event>
<log4j:Event logger="a" timestamp="1700000000000" level="INFO" thread="main">
  <log4j:Message><![CDATA[Hello <there>
</log4j:Event>
<log4j:Event level="FAKE">]]></log4j:Message>
</log4j:Event>
	at Foo.<init>(Foo.java:1) 5 < 6 <!
no line break<log4j:Event logger="a" timestamp="1" level="WARN" thread="main">
  <log4j:Message><![CDATA[Broken]]></log4j:Message>
  <log4j:Throwable><![CDATA[Error: why]]></log4j:Throwable>
</log4j:Event>
<log4j:Event logger="a" timestamp="1" level="INFO" thread="main">
  <log4j:Message><![CDATA[cut off]]></log4j:Message>
<log4j:Event logger="a" timestamp="1" level="INFO" thread="main">
  <log4j:Message><![CDATA[Bye]]></log4j:Message>
</log4j:Event>
"#;
        assert_eq!(
            read(&mut GameLog::new(true), printed),
            [
                "line   <log4j:Message><![CDATA[its start was not kept]]></log4j:Message>",
                "line </log4j:Event>",
                "INFO Hello <there>\n</log4j:Event>\n<log4j:Event level=\"FAKE\"> ",
                "line \tat Foo.<init>(Foo.java:1) 5 < 6 <!",
                "line no line break",
                "WARN Broken Error: why",
                "line <log4j:Event logger=\"a\" timestamp=\"1\" level=\"INFO\" thread=\"main\">",
                "line   <log4j:Message><![CDATA[cut off]]></log4j:Message>",
                "INFO Bye ",
            ]
        );
    }
}
