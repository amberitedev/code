//! A server's console: its lines for people (`WatchConsole`), and one command at a time sent to
//! it (`SendCommand`).

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use futures::{Stream, StreamExt};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use rsfx::{Capacity, PubSub, Subscription};
use tokio::sync::mpsc;

use super::{Core, busy, checked, fail, streams, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        SendCommand, SendCommandError, WatchConsole, WatchConsoleError,
    },
    servers::console,
};

rsfx::import!({ InvalidInput } from "@amberite/contracts/engine");
rsfx::import!({ Action } from "@amberite/contracts/core");

/// The longest command Core passes on.
const MAX_COMMAND: usize = 4096;
/// The lines a new watcher gets first.
const BACKLOG: usize = 200;
/// The lines a watcher may fall behind by before it misses the oldest.
const CAPACITY: usize = 256;
/// How often a console no one watches is checked for, to stop following it.
const IDLE_CHECK: Duration = Duration::from_secs(5);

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
    ) -> impl Stream<Item = Result<String, Failure<WatchConsoleError>>> + Send + use<>
    {
        let core = self.clone();
        let id = server_id.clone();
        checked(
            {
                let core = self.clone();
                async move { core.on_server(&call, &server_id).await }
            },
            move |_| {
                let path = core.servers.paths().console_log(&id);
                let (feed, lines) = core.consoles.subscribe(path, &id);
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
        self.servers
            .command(&id, &command)
            .await
            .map_err(|error| busy(&id, error))?;
        activity::log(
            &self.db,
            &caller,
            Some(&id),
            Action::ConsoleCommandExecuted { command },
        )
        .await;
        Ok(())
    }
}

/// The consoles someone watches, each followed once however many watch it.
#[derive(Default)]
pub struct Consoles(Mutex<HashMap<String, Arc<Feed>>>);

pub struct Feed {
    lines: PubSub<String>,
}

impl Consoles {
    /// The console's last lines for people, then each new one. Hold the feed while reading.
    fn subscribe(
        self: &Arc<Self>,
        path: PathBuf,
        server: &str,
    ) -> (Arc<Feed>, Subscription<String>) {
        let mut feeds = self.0.lock().expect("not poisoned");
        let feed = feeds
            .entry(server.to_owned())
            .or_insert_with(|| self.follow(path, server))
            .clone();
        let lines = feed.lines.subscribe();
        (feed, lines)
    }

    fn follow(self: &Arc<Self>, path: PathBuf, server: &str) -> Arc<Feed> {
        let (backlog, end) = console::tail(&path, BACKLOG).unwrap_or_default();
        let feed = Arc::new(Feed {
            lines: PubSub::sliding(Capacity {
                capacity: CAPACITY,
                replay: BACKLOG,
            }),
        });
        for line in backlog.into_iter().filter(|line| console::for_people(line))
        {
            feed.lines.try_publish(line);
        }
        let (sender, mut lines) = mpsc::channel(CAPACITY);
        console::follow(path, end, sender);
        let (consoles, server, followed) =
            (Arc::clone(self), server.to_owned(), Arc::clone(&feed));
        tokio::spawn(async move {
            let mut idle = tokio::time::interval(IDLE_CHECK);
            loop {
                tokio::select! {
                    line = lines.recv() => {
                        let Some(line) = line else { break };
                        if console::for_people(&line) {
                            followed.lines.try_publish(line);
                        }
                    }
                    _ = idle.tick() => {
                        let mut feeds = consoles.0.lock().expect("not poisoned");
                        // Only the map and this task hold it: no one watches.
                        if Arc::strong_count(&followed) <= 2 {
                            feeds.remove(&server);
                            break;
                        }
                    }
                }
            }
            let mut feeds = consoles.0.lock().expect("not poisoned");
            if feeds
                .get(&server)
                .is_some_and(|feed| Arc::ptr_eq(feed, &followed))
            {
                feeds.remove(&server);
            }
            followed.lines.shutdown();
        });
        feed
    }
}
