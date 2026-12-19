use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use discord_rich_presence::{
    DiscordIpc, DiscordIpcClient,
    activity::{Activity, Assets},
};
use futures::{FutureExt, StreamExt, stream};

use crate::state::{Desktop, WeakDesktop};

/// How long Discord may take to answer before its status is reported as waiting on it.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);

pub struct DiscordGuard {
    ipc: Arc<Mutex<Ipc>>,
}

struct Ipc {
    client: DiscordIpcClient,
    connected: bool,
}

impl DiscordGuard {
    /// An unconnected client: it connects on first use, and again after a failed attempt.
    pub fn init() -> engine::Result<DiscordGuard> {
        Ok(DiscordGuard {
            ipc: Arc::new(Mutex::new(Ipc {
                client: DiscordIpcClient::new("1123683254248148992"),
                connected: false,
            })),
        })
    }

    /// Shows the first running instance, or idling, on Discord, and clears it while Discord
    /// presence is off in settings, following the running games and the settings. Nothing waits
    /// on it: a Discord that never answers holds up only its own status, and the changes made
    /// meanwhile reach it as one.
    pub fn follow(
        &self,
        engine: &Desktop,
    ) -> impl Future<Output = ()> + Send + 'static {
        let ipc = Arc::clone(&self.ipc);
        let changes = stream::select(
            engine.process_manager.watch().map(drop),
            crate::settings::watch_client(engine.pool()).map(drop),
        );
        let engine = engine.downgrade();
        async move {
            let mut changes = std::pin::pin!(changes);
            while changes.next().await.is_some() {
                while let Some(Some(())) = changes.next().now_or_never() {}
                let Some(message) = message(&engine).await else {
                    return;
                };
                let ipc = Arc::clone(&ipc);
                // Discord's IPC blocks on a named pipe, with no timeout, for as long as Discord
                // takes to answer.
                let mut shown = tokio::task::spawn_blocking(move || {
                    lock(&ipc).show(message.as_deref())
                });
                let shown = match tokio::time::timeout(
                    ANSWER_WITHIN,
                    &mut shown,
                )
                .await
                {
                    Ok(shown) => shown,
                    Err(_) => {
                        tracing::warn!(
                            "Discord has not answered in {ANSWER_WITHIN:?}; its status waits for it"
                        );
                        shown.await
                    }
                };
                match shown {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) => {
                        tracing::warn!("Failed to update Discord: {error}");
                    }
                    Err(error) => {
                        tracing::warn!("Failed to update Discord: {error}");
                    }
                }
            }
        }
    }
}

/// What Discord shows now: `None` clears it. `None` outside, once the App closed.
async fn message(engine: &WeakDesktop) -> Option<Option<String>> {
    let engine = engine.upgrade()?;
    let enabled = match crate::settings::client(engine.pool()).await {
        Ok(settings) => settings.discord_rpc,
        Err(error) => {
            tracing::warn!("Failed to read the Discord setting: {error}");
            false
        }
    };
    Some(
        enabled.then(|| match engine.process_manager.get_all().first() {
            Some(child) => format!("Playing {}", child.instance_name),
            None => "Idling...".to_owned(),
        }),
    )
}

impl Ipc {
    /// `reconnect` closes the connection first, which fails while unconnected, so a client that
    /// never connected connects here instead.
    fn ready(&mut self) -> bool {
        if !self.connected {
            self.connected = self.client.connect().is_ok();
        }
        self.connected
    }

    /// Sets the activity to `message`, or clears it, reconnecting once if the connection dropped.
    fn show(&mut self, message: Option<&str>) -> engine::Result<()> {
        if !self.ready() {
            return Ok(());
        }
        let send = |client: &mut DiscordIpcClient| match message {
            Some(message) => client.set_activity(
                Activity::new().state(message).assets(
                    Assets::new()
                        .large_image("modrinth_simple")
                        .large_text("Modrinth Logo"),
                ),
            ),
            None => client.clear_activity(),
        };
        if send(&mut self.client).is_err() {
            self.client.reconnect()?;
            send(&mut self.client)?;
        }
        Ok(())
    }
}

fn lock(ipc: &Mutex<Ipc>) -> MutexGuard<'_, Ipc> {
    ipc.lock().unwrap_or_else(|poison| poison.into_inner())
}
