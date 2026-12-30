//! A server's console: its lines (`WatchConsole`), and one command at a time sent to it
//! (`SendCommand`). Minecraft hands the answer to a command to Core instead of printing it, so
//! Core adds it to the lines people watch.

use std::{
    collections::{HashMap, VecDeque},
    io,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use copal_run::{Output, RemoteError};
use futures::{Stream, StreamExt};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use rsfx::{Capacity, PubSub, Subscription};
use tokio::{sync::mpsc, time::MissedTickBehavior};

use super::{Core, busy, checked, die, fail, streams, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        SendCommand, SendCommandError, WatchConsole, WatchConsoleError,
    },
    servers::{ServerError, Servers},
};

rsfx::import!({ InvalidInput } from "@amberite/contracts/engine");
rsfx::import!({ Action, ConsoleLine } from "@amberite/contracts/core");

/// The longest command Core passes on.
const MAX_COMMAND: usize = 4096;
/// The lines a new watcher gets first.
const BACKLOG: usize = 200;
/// The lines a watcher may fall behind by before it misses the oldest.
const CAPACITY: usize = 256;
/// How often Core looks for new lines.
const EVERY: Duration = Duration::from_millis(250);
/// How long sending a command waits to hear that it failed. A frozen server runs it later.
const FAILS_WITHIN: Duration = Duration::from_secs(10);
/// How many of the last lines may already show the answer to a command.
const RECENT: usize = 50;

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    let builder = unary!(builder, core, [send_command]);
    streams!(builder, core, [watch_console])
}

impl Core {
    fn watch_console(
        &self,
        WatchConsole { server_id }: WatchConsole,
        call: RpcContext,
    ) -> impl Stream<Item = Result<ConsoleLine, Failure<WatchConsoleError>>>
    + Send
    + use<> {
        let core = self.clone();
        let id = server_id.clone();
        checked(
            {
                let core = self.clone();
                async move { core.on_server(&call, &server_id).await }
            },
            move |_| {
                let (feed, lines) = core.consoles.subscribe(&core.servers, &id);
                lines.map(move |line| {
                    // Held while watched, so the console is followed.
                    let _ = &feed;
                    Ok(line)
                })
            },
        )
    }

    async fn send_command(
        &self,
        SendCommand {
            server_id: id,
            command,
        }: SendCommand,
        call: RpcContext,
    ) -> Result<(), Failure<SendCommandError>> {
        let caller = self.on_server(&call, &id).await?;
        // A line break would run a second command the activity log never shows.
        if command.trim().is_empty()
            || command.len() > MAX_COMMAND
            || command.contains(['\n', '\r'])
        {
            return Err(fail(InvalidInput {
                message: format!(
                    "Send one line of at most {MAX_COMMAND} characters."
                ),
            }));
        }
        // On its own task, so a caller that goes away does not take back what it sent.
        let core = self.clone();
        let sent = tokio::spawn(async move {
            core.servers
                .console_decides(&id, &command)
                .await
                .map_err(die)?;
            let answer =
                core.servers.command(&id, &command, None).await.map_err(
                    |error| match error {
                        ServerError::Minecraft(RemoteError::Refused(
                            message,
                        )) => fail(InvalidInput { message }),
                        error => busy(&id, error),
                    },
                )?;
            core.consoles.answered(&id, answer);
            activity::log(
                &core.db,
                &caller,
                Some(&id),
                Action::ConsoleCommandExecuted { command },
            )
            .await;
            Ok(())
        });
        tokio::time::timeout(FAILS_WITHIN, sent)
            .await
            .map_or(Ok(()), |sent| sent.map_err(die)?)
    }
}

/// The consoles someone watches, each followed once however many watch it. One that nobody watches
/// anymore is followed until its server stops, so the answers in it are still there for who comes
/// back.
pub struct Consoles {
    feeds: Mutex<HashMap<String, Arc<Feed>>>,
    /// The next line's `seq`. It starts at the time in microseconds, so it grows across restarts.
    next: Arc<AtomicU64>,
}

impl Default for Consoles {
    fn default() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_micros();
        Self {
            feeds: Mutex::default(),
            next: Arc::new(AtomicU64::new(u64::try_from(now).unwrap_or(0))),
        }
    }
}

pub struct Feed {
    lines: PubSub<ConsoleLine>,
    answers: mpsc::UnboundedSender<String>,
}

impl Consoles {
    /// The console's last lines, then each new one. Hold the feed while reading.
    fn subscribe(
        self: &Arc<Self>,
        servers: &Arc<Servers>,
        server: &str,
    ) -> (Arc<Feed>, Subscription<ConsoleLine>) {
        let mut feeds = self.feeds.lock().expect("not poisoned");
        let feed = feeds
            .entry(server.to_owned())
            .or_insert_with(|| self.follow(servers, server))
            .clone();
        let lines = feed.lines.subscribe();
        (feed, lines)
    }

    /// Show what Minecraft answered to a command, to whoever watches.
    pub(super) fn answered(&self, server: &str, answer: String) {
        let feeds = self.feeds.lock().expect("not poisoned");
        if let Some(feed) = feeds.get(server) {
            let _ = feed.answers.send(answer);
        }
    }

    fn follow(
        self: &Arc<Self>,
        servers: &Arc<Servers>,
        server: &str,
    ) -> Arc<Feed> {
        let (sender, mut answers) = mpsc::unbounded_channel();
        let feed = Arc::new(Feed {
            lines: PubSub::sliding(Capacity {
                capacity: CAPACITY,
                replay: BACKLOG,
            }),
            answers: sender,
        });
        let (consoles, servers) = (Arc::clone(self), Arc::clone(servers));
        let (server, followed) = (server.to_owned(), Arc::clone(&feed));
        tokio::spawn(async move {
            let run_folder = servers.paths().minecraft(&server);
            let mut output = None;
            let mut recent = VecDeque::with_capacity(RECENT);
            let publish = |text: String| {
                followed.lines.try_publish(ConsoleLine {
                    seq: consoles.next.fetch_add(1, Ordering::Relaxed),
                    text,
                });
            };
            let mut every = tokio::time::interval(EVERY);
            every.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                let answer = tokio::select! {
                    _ = every.tick() => None,
                    answer = answers.recv() => answer,
                };
                // Such as while a start replaces the file. The next look finds it.
                let lines =
                    printed(&run_folder, &mut output).await.unwrap_or_default();
                for line in lines {
                    if recent.len() == RECENT {
                        recent.pop_front();
                    }
                    recent.push_back(line.clone());
                    publish(line);
                }
                for line in answer.iter().flat_map(|answer| lines_of(answer)) {
                    // Minecraft also prints what a command changed, for its admins.
                    let printed = format!("[Rcon: {line}]");
                    if !recent.iter().any(|recent| recent.contains(&printed)) {
                        let time = chrono::Local::now().format("%H:%M:%S");
                        publish(format!(
                            "[{time}] [Server thread/INFO]: {line}"
                        ));
                    }
                }
                let mut feeds = consoles.feeds.lock().expect("not poisoned");
                // Only the map and this task hold it: no one watches.
                if Arc::strong_count(&followed) <= 2
                    && servers.phase(&server).is_none()
                {
                    feeds.remove(&server);
                    break;
                }
            }
            followed.lines.shutdown();
        });
        feed
    }
}

/// What the server printed since the last call, or with no `output` yet, its last lines.
async fn printed(
    run_folder: &Path,
    output: &mut Option<Output>,
) -> io::Result<Vec<String>> {
    let output = match output {
        Some(output) => output,
        None => output.insert(Output::last(run_folder, BACKLOG).await?),
    };
    let mut lines = Vec::new();
    loop {
        let more = output.read().await?;
        if more.is_empty() {
            return Ok(lines);
        }
        lines.extend(more);
    }
}

/// The lines of Minecraft's answer to a command, without the `§` codes plugins color them with.
fn lines_of(answer: &str) -> impl Iterator<Item = String> {
    answer
        .lines()
        .map(|line| {
            let (first, colored) = line.split_once('§').unwrap_or((line, ""));
            let mut plain = first.to_owned();
            for part in colored.split('§') {
                plain.extend(part.chars().skip(1));
            }
            plain
        })
        .filter(|line| !line.trim().is_empty())
}
