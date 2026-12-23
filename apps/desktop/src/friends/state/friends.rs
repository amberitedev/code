use super::social::Social;
use crate::accounts::state::ModrinthCredentials;
use crate::presence::Presence;
use crate::state::Desktop;
use async_tungstenite::WebSocketSender;
use async_tungstenite::tokio::{ConnectStream, connect_async};
use async_tungstenite::tungstenite::client::IntoClientRequest;
use async_tungstenite::tungstenite::{self, Message};
use bytes::Bytes;
use chrono::Utc;
use engine::Sessions;

use futures::{SinkExt, StreamExt};
use reqwest::StatusCode;
use reqwest::header::HeaderValue;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, RwLock};

rsfx::import!({
    FriendsClientMessage, FriendsServerMessage, Paths
} from "@amberite/contracts/backend");

pub(super) type WriteSocket =
    Arc<RwLock<Option<WebSocketSender<ConnectStream>>>>;

pub struct FriendsSocket {
    write: WriteSocket,
    connection_lock: Mutex<()>,
    connection_generation: Arc<AtomicU64>,
    social: Social,
}

impl Default for FriendsSocket {
    fn default() -> Self {
        Self::new()
    }
}

impl FriendsSocket {
    pub fn new() -> Self {
        Self {
            write: Arc::new(RwLock::new(None)),
            connection_lock: Mutex::new(()),
            connection_generation: Arc::new(AtomicU64::new(0)),
            social: Social::default(),
        }
    }

    #[tracing::instrument(skip_all)]
    pub async fn connect(&self, state: &Desktop) -> engine::Result<()> {
        let _connection_guard = self.connection_lock.lock().await;
        if self.is_connected().await {
            return Ok(());
        }
        let sessions = &state.sessions;

        let credentials =
            ModrinthCredentials::get_and_refresh(state.pool(), sessions)
                .await?;

        // Friends live only on our backend, so without one there is no socket.
        if let Some(credentials) = credentials
            && let Some(socket_base) =
                engine::self_hosted::accounts::socket_base(sessions)
            && let Some(account) = super::account(sessions).ok().flatten()
        {
            self.social.connecting(&account.user_id);
            let mut request = format!(
                "{}{}?code={}",
                socket_base.trim_end_matches('/'),
                Paths.friends,
                credentials.session
            )
            .into_client_request()?;

            request.headers_mut().insert(
                "User-Agent",
                HeaderValue::from_str(&crate::user_agent()).unwrap(),
            );

            let res = connect_async(request).await;

            match res {
                Ok((socket, _)) => {
                    tracing::info!("Connected to friends socket");
                    let (write, read) = socket.split();
                    let connection_generation = self
                        .connection_generation
                        .fetch_add(1, Ordering::AcqRel)
                        + 1;

                    {
                        let mut write_lock = self.write.write().await;
                        *write_lock = Some(write);
                    }

                    self.social.connected(true);
                    // Changes to shares made while the socket was closed were never told.
                    engine::changes::shares(state.engine());
                    if let Some(process) =
                        state.process_manager.get_all().first()
                    {
                        let _ = self
                            .update_status(Some(process.instance_name.clone()))
                            .await;
                    }

                    let write_handle = self.write.clone();
                    let connection_generation_handle =
                        self.connection_generation.clone();
                    let social = self.social.clone();
                    let sessions = sessions.clone();
                    let engine = std::sync::Arc::clone(state.engine());
                    tokio::spawn({
                        let (social, sessions) =
                            (social.clone(), sessions.clone());
                        async move {
                            refresh(&social, &sessions).await;
                        }
                    });

                    tokio::spawn(async move {
                        let mut read_stream = read;
                        while let Some(msg_result) = read_stream.next().await {
                            if connection_generation_handle
                                .load(Ordering::Acquire)
                                != connection_generation
                            {
                                break;
                            }

                            match msg_result {
                                Ok(msg) => {
                                    let server_message = match msg {
                                        Message::Text(text) => {
                                            match serde_json::from_str::<
                                                FriendsServerMessage,
                                            >(
                                                &text
                                            ) {
                                                Ok(message) => message,
                                                Err(error) => {
                                                    tracing::warn!(
                                                        "Unreadable friends socket message: {error}"
                                                    );
                                                    continue;
                                                }
                                            }
                                        }
                                        Message::Ping(bytes) => {
                                            if let Some(write) = write_handle
                                                .write()
                                                .await
                                                .as_mut()
                                            {
                                                let _ = write
                                                    .send(Message::Pong(bytes))
                                                    .await;
                                            }

                                            continue;
                                        }
                                        Message::Binary(_)
                                        | Message::Pong(_)
                                        | Message::Frame(_) => continue,
                                        Message::Close(_) => break,
                                    };

                                    match server_message {
                                        FriendsServerMessage::StatusUpdate { status } => {
                                            social.set_status(status);
                                        },
                                        FriendsServerMessage::UserOffline { id } => {
                                            social.set_offline(&id);
                                        }
                                        FriendsServerMessage::FriendStatuses { statuses } => {
                                            social.set_online(statuses);
                                        }
                                        // A request arrived, or one was accepted, declined or ended,
                                        // or this account changed its own friends or blocks.
                                        FriendsServerMessage::FriendRequest { .. }
                                        | FriendsServerMessage::FriendRequestRejected { .. }
                                        | FriendsServerMessage::FriendsChanged {} => {
                                            let (social, sessions) = (social.clone(), sessions.clone());
                                            tokio::spawn(async move {
                                                if let Err(error) = social.refresh_friends(&sessions).await {
                                                    tracing::warn!("Could not read the friends again: {error:#}");
                                                }
                                            });
                                        },
                                        FriendsServerMessage::Notified { notification } => {
                                            social.notified(notification);
                                        }

                                        FriendsServerMessage::SharedInstanceChanged { shared_instance_id, .. } => {
                                            let engine = std::sync::Arc::clone(&engine);
                                            tokio::spawn(async move {
                                                if let Err(error) = engine::changes::shared(&engine, &shared_instance_id).await {
                                                    tracing::warn!("Could not tell the share's pages it changed: {error:#}");
                                                }
                                            });
                                        }
                                    }
                                }
                                Err(e) => {
                                    tracing::error!(
                                        "Error handling message from websocket server: {:?}",
                                        e
                                    );
                                }
                            }
                        }

                        if connection_generation_handle.load(Ordering::Acquire)
                            == connection_generation
                        {
                            let mut write = write_handle.write().await;
                            if connection_generation_handle
                                .load(Ordering::Acquire)
                                == connection_generation
                            {
                                *write = None;
                                social.connected(false);
                            }
                        }
                    });
                }
                Err(e) => {
                    // The session ended somewhere else, such as by unlinking the Minecraft
                    // account it signed in with.
                    let refused = matches!(
                        &e,
                        tungstenite::Error::Http(answer)
                            if answer.status() == StatusCode::UNAUTHORIZED
                    );
                    if refused
                        && credentials
                            .renew(state.pool(), sessions)
                            .await?
                            .is_none()
                    {
                        self.social.forget();
                        return Ok(());
                    }
                    tracing::error!(
                        "Error connecting to friends socket: {e:?}"
                    );
                    self.social.connected(false);

                    return Err(engine::Error::from(e));
                }
            }
        } else {
            self.social.forget();
        }

        Ok(())
    }

    #[tracing::instrument(skip_all)]
    pub async fn socket_loop(
        state: Desktop,
        presence: Arc<Presence>,
    ) -> engine::Result<()> {
        tokio::task::spawn(async move {
            let mut last_connection = Utc::now();
            let mut last_ping = Utc::now();

            loop {
                let connected = presence.friends_socket.is_connected().await;

                if !connected
                    && Utc::now().signed_duration_since(last_connection)
                        > chrono::Duration::seconds(30)
                {
                    last_connection = Utc::now();
                    last_ping = Utc::now();
                    let _ = presence.friends_socket.connect(&state).await;
                } else if connected
                    && Utc::now().signed_duration_since(last_ping)
                        > chrono::Duration::seconds(10)
                {
                    last_ping = Utc::now();
                    let mut write = presence.friends_socket.write.write().await;
                    if let Some(write) = write.as_mut() {
                        let _ = write.send(Message::Ping(Bytes::new())).await;
                    }
                }

                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
        });

        Ok(())
    }

    /// Closes the socket and forgets the account, as on signing out.
    #[tracing::instrument(skip(self))]
    pub async fn disconnect(&self) -> engine::Result<()> {
        self.close().await?;
        self.social.forget();
        Ok(())
    }

    /// Closes the socket and opens it again, as the account now active.
    #[tracing::instrument(skip_all)]
    pub async fn reconnect(&self, state: &Desktop) -> engine::Result<()> {
        self.close().await?;
        self.connect(state).await
    }

    async fn close(&self) -> engine::Result<()> {
        let _connection_guard = self.connection_lock.lock().await;
        self.connection_generation.fetch_add(1, Ordering::AcqRel);

        let mut write_lock = self.write.write().await;
        let write_half = write_lock.take();
        drop(write_lock);

        self.social.connected(false);

        if let Some(mut write_half) = write_half {
            SinkExt::close(&mut write_half).await?;
        }

        Ok(())
    }

    #[tracing::instrument(skip(self))]
    pub async fn update_status(
        &self,
        instance_name: Option<String>,
    ) -> engine::Result<()> {
        Self::send_message(
            &self.write,
            FriendsClientMessage::StatusUpdate {
                profile_name: instance_name,
            },
        )
        .await
    }

    /// The friends list and unread notifications, live.
    pub fn social(&self) -> &Social {
        &self.social
    }

    pub async fn is_connected(&self) -> bool {
        self.write.read().await.is_some()
    }

    #[tracing::instrument(skip(write))]
    pub(super) async fn send_message(
        write: &WriteSocket,
        message: FriendsClientMessage,
    ) -> engine::Result<()> {
        let serialized = Message::text(serde_json::to_string(&message)?);

        let mut write_lock = write.write().await;
        if let Some(ref mut write_half) = *write_lock {
            write_half.send(serialized).await?;
        }

        Ok(())
    }
}

/// Reads the friends and the unread notifications again, as on connecting.
async fn refresh(social: &Social, sessions: &Sessions) {
    if let Err(error) = social.refresh_friends(sessions).await {
        tracing::warn!("Could not read the friends: {error:#}");
    }
    if let Err(error) = social.refresh_notifications(sessions).await {
        tracing::warn!("Could not read the notifications: {error:#}");
    }
}
