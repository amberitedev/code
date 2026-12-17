use std::sync::{Arc, Mutex, MutexGuard};

use discord_rich_presence::{
    DiscordIpc, DiscordIpcClient,
    activity::{Activity, Assets},
};
use rsfx::sql_sqlite::SqliteClient;

use engine::ProcessManager;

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

    /// Shows the first running instance, or idling, on Discord; clears it when Discord presence
    /// is off in settings.
    pub async fn clear_to_default(
        &self,
        sql: &SqliteClient,
        process_manager: &ProcessManager,
    ) -> engine::Result<()> {
        let message =
            crate::settings::client(sql).await?.discord_rpc.then(|| {
                match process_manager.get_all().first() {
                    Some(child) => format!("Playing {}", child.instance_name),
                    None => "Idling...".to_owned(),
                }
            });
        let ipc = Arc::clone(&self.ipc);
        // Discord's IPC blocks on a named pipe for as long as Discord takes to answer. On a
        // runtime thread that stalls the tasks queued behind it, the database's included.
        tokio::task::spawn_blocking(move || lock(&ipc).show(message.as_deref()))
            .await?
    }
}

impl Ipc {
    /// The client's other calls panic if it never connected, so each one checks this first.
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

// A panic mid-call leaves the client as it was; the next call reconnects if it must.
fn lock(ipc: &Mutex<Ipc>) -> MutexGuard<'_, Ipc> {
    ipc.lock().unwrap_or_else(|poison| poison.into_inner())
}
