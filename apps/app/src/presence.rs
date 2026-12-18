use crate::state::Desktop;
use engine::state::ProcessMetadata;
use std::sync::Arc;

use crate::discord::DiscordGuard;
use crate::friends::state::FriendsSocket;

/// Long-running social integrations.
pub struct Presence {
    pub discord_rpc: DiscordGuard,
    pub friends_socket: FriendsSocket,
}

impl Presence {
    pub(crate) fn init() -> engine::Result<Self> {
        Ok(Self {
            discord_rpc: DiscordGuard::init()?,
            friends_socket: FriendsSocket::new(),
        })
    }
}

/// Starts Discord following the running games, then connects the friends socket and keeps it
/// connected.
pub async fn start_presence(engine: Desktop, presence: Arc<Presence>) {
    tokio::spawn(presence.discord_rpc.follow(&engine));
    let _ = presence
        .friends_socket
        .connect(
            engine.db(),
            &engine.api_semaphore,
            &engine.sessions,
            &engine.process_manager,
        )
        .await;
    let _ = FriendsSocket::socket_loop(engine, presence).await;
}

/// Shows friends the first of the `running` games, or none.
pub async fn show_playing(presence: &Presence, running: &[ProcessMetadata]) {
    let playing = running.first().map(|game| game.instance_name.clone());
    let _ = presence.friends_socket.update_status(playing).await;
}
