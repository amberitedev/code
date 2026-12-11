use super::TunnelSocket;
use super::tunnel::InternalTunnelSocket;
use crate::accounts::self_hosted::{backend, client};
use crate::accounts::state::ModrinthCredentials;
use crate::presence::Presence;
use crate::state::Desktop;
use anyhow::bail;
use async_tungstenite::WebSocketSender;
use async_tungstenite::tokio::{ConnectStream, connect_async};
use async_tungstenite::tungstenite::Message;
use async_tungstenite::tungstenite::client::IntoClientRequest;
use bytes::Bytes;
use chrono::Utc;
use contracts::rest::UserFriend;
use dashmap::DashMap;
use engine::LabrinthError;
use engine::{
    FetchSemaphore, ProcessManager, Sessions, fetch_advanced, fetch_json,
};
use tokio::sync::broadcast;

use crate::friends::{FriendPayload, FriendStatusPayload};
use crate::local_api::events::AppEvent;
use futures::{SinkExt, StreamExt};
use reqwest::Method;
use reqwest::header::HeaderValue;
use rsfx::schema::Uint8Array;
use std::net::SocketAddr;
use std::ops::Deref;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::OwnedReadHalf;
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

rsfx::import!({
    BackendError, BackendRpcs, FriendsClientMessage, FriendsServerMessage, Paths,
    UserFriend as BackendUserFriend, UserStatus
} from "@amberite/contracts/backend");

pub(super) type WriteSocket =
    Arc<RwLock<Option<WebSocketSender<ConnectStream>>>>;
pub(super) type TunnelSockets = Arc<DashMap<Uuid, Arc<InternalTunnelSocket>>>;

pub struct FriendsSocket {
    write: WriteSocket,
    connection_lock: Mutex<()>,
    connection_generation: Arc<AtomicU64>,
    user_statuses: Arc<DashMap<String, UserStatus>>,
    tunnel_sockets: TunnelSockets,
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
            user_statuses: Arc::new(DashMap::new()),
            tunnel_sockets: Arc::new(DashMap::new()),
        }
    }

    #[tracing::instrument(skip_all)]
    pub async fn connect(
        &self,
        exec: impl sqlx::Executor<'_, Database = sqlx::Sqlite> + Copy,
        semaphore: &FetchSemaphore,
        sessions: &Sessions,
        process_manager: &ProcessManager,
        events: &broadcast::Sender<AppEvent>,
    ) -> engine::Result<()> {
        let _connection_guard = self.connection_lock.lock().await;
        if self.is_connected().await {
            return Ok(());
        }

        let credentials =
            ModrinthCredentials::get_and_refresh(exec, semaphore, sessions)
                .await?;

        if let Some(credentials) = credentials {
            let mut request = format!(
                "{}{}?code={}",
                engine::self_hosted::accounts::socket_base(sessions)
                    .trim_end_matches('/'),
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

                    if let Some(process) = process_manager.get_all().first() {
                        let _ = self
                            .update_status(Some(process.instance_name.clone()))
                            .await;
                    }

                    let write_handle = self.write.clone();
                    let connection_generation_handle =
                        self.connection_generation.clone();
                    let statuses = self.user_statuses.clone();
                    let sockets = self.tunnel_sockets.clone();
                    let events = events.clone();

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
                                            statuses.insert(status.user_id.clone(), status.clone());
                                            let _ = events.send(AppEvent::Friend(FriendPayload::StatusUpdate { user_status: FriendStatusPayload { user_id: status.user_id, profile_name: status.profile_name, last_update: status.last_update } }));
                                        },
                                        FriendsServerMessage::UserOffline { id } => {
                                            statuses.remove(&id);
                                            let _ = events.send(AppEvent::Friend(FriendPayload::UserOffline { id }));
                                        }
                                        FriendsServerMessage::FriendStatuses { statuses: new_statuses } => {
                                            statuses.clear();
                                            new_statuses.into_iter().for_each(|status| {
                                                statuses.insert(status.user_id.clone(), status);
                                            });
                                            let _ = events.send(AppEvent::Friend(FriendPayload::StatusSync));
                                        }
                                        FriendsServerMessage::FriendRequest { from } => {
                                            let _ = events.send(AppEvent::Friend(FriendPayload::FriendRequest { from }));
                                        }
                                        FriendsServerMessage::FriendRequestRejected { from } => {
                                            statuses.remove(&from);
                                            let _ = events.send(AppEvent::Friend(FriendPayload::FriendRequestRejected { from }));
                                        },

                                        FriendsServerMessage::FriendSocketListening { .. } => {}, // TODO
                                        FriendsServerMessage::FriendSocketStoppedListening { .. } => {}, // TODO

                                        FriendsServerMessage::SocketConnected { to_socket, new_socket } => {
                                            let (Ok(to_socket), Ok(new_socket)) = (Uuid::parse_str(&to_socket), Uuid::parse_str(&new_socket)) else {
                                                continue;
                                            };
                                            if let Some(connected_to) = sockets.get(&to_socket)
                                                && let InternalTunnelSocket::Listening(local_addr) = *connected_to.value().clone()
                                                    && let Ok(new_stream) = TcpStream::connect(local_addr).await {
                                                        let (read, write) = new_stream.into_split();
                                                        sockets.insert(new_socket, Arc::new(InternalTunnelSocket::Connected(Mutex::new(write))));
                                                        Self::socket_read_loop(write_handle.clone(), read, new_socket);
                                                        continue;
                                                    }
                                            let _ = Self::send_message(&write_handle, FriendsClientMessage::SocketClose { socket: new_socket.to_string() }).await;
                                        },
                                        FriendsServerMessage::SocketClosed { socket } => {
                                            if let Ok(socket) = Uuid::parse_str(&socket) {
                                                sockets.remove_if(&socket, |_, x| matches!(*x.clone(), InternalTunnelSocket::Connected(_)));
                                            }
                                        },
                                        FriendsServerMessage::SocketData { socket, data } => {
                                            if let Ok(socket) = Uuid::parse_str(&socket)
                                                && let Some(mut socket) = sockets.get_mut(&socket)
                                                && let InternalTunnelSocket::Connected(ref stream) = *socket.value_mut().clone() {
                                                    let _ = stream.lock().await.write_all(&data.0).await;
                                                }
                                        },
                                        FriendsServerMessage::Notified { notification } => {
                                            if let Ok(notification) = serde_json::to_value(notification) {
                                                let _ = events.send(AppEvent::Notification(notification));
                                            }
                                        }
                                        // The UI reads a share's change as a notification whose body names it.
                                        FriendsServerMessage::SharedInstanceChanged { shared_instance_id, list } => {
                                            let list = serde_json::to_value(list).unwrap_or_default();
                                            let _ = events.send(AppEvent::Notification(serde_json::json!({
                                                "body": {
                                                    "type": format!("shared_instance_{}", list.as_str().unwrap_or_default()),
                                                    "shared_instance_id": shared_instance_id,
                                                },
                                            })));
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
                            }
                        }
                    });
                }
                Err(e) => {
                    tracing::error!(
                        "Error connecting to friends socket: {e:?}"
                    );

                    return Err(engine::Error::from(e));
                }
            }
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
                    let _ = presence
                        .friends_socket
                        .connect(
                            state.db(),
                            &state.api_semaphore,
                            &state.sessions,
                            &state.process_manager,
                            state.app_events(),
                        )
                        .await;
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

    #[tracing::instrument(skip(self))]
    pub async fn disconnect(&self) -> engine::Result<()> {
        let _connection_guard = self.connection_lock.lock().await;
        self.connection_generation.fetch_add(1, Ordering::AcqRel);

        let mut write_lock = self.write.write().await;
        let write_half = write_lock.take();
        drop(write_lock);

        self.user_statuses.clear();
        self.tunnel_sockets.clear();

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

    #[tracing::instrument(skip_all)]
    pub async fn friends(
        semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> engine::Result<Vec<UserFriend>> {
        if let Some(session) = backend(sessions)? {
            let backend = client(&session.base_url, &session.bearer)?;
            let friends = backend.call(backend_rpcs::ListFriends).await?;
            return friends.into_iter().map(user_friend).collect();
        }
        fetch_json(
            Method::GET,
            concat!(env!("MODRINTH_API_URL_V3"), "friends"),
            None,
            None,
            Some("/v3/friends"),
            semaphore,
            sessions,
        )
        .await
    }

    #[tracing::instrument(skip(self))]
    pub fn friend_statuses(&self) -> Vec<UserStatus> {
        self.user_statuses
            .iter()
            .map(|x| x.value().clone())
            .collect()
    }

    #[tracing::instrument(skip(semaphore, sessions))]
    pub async fn add_friend(
        user_id: &str,
        semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> engine::Result<()> {
        if let Some(session) = backend(sessions)? {
            let backend = client(&session.base_url, &session.bearer)?;
            let id = user_id.to_owned();
            return match backend.call(backend_rpcs::AddFriend { id }).await {
                Err(error)
                    if matches!(
                        error.refused(),
                        Some(BackendError::NotFound(_))
                    ) =>
                {
                    bail!("no user found with username \"{user_id}\"")
                }
                result => Ok(result?),
            };
        }
        let result = fetch_advanced(
            Method::POST,
            &format!("{}friend/{user_id}", env!("MODRINTH_API_URL_V3")),
            None,
            None,
            None,
            None,
            None,
            Some("/v3/friend/:user_id"),
            semaphore,
            sessions,
        )
        .await;

        if let Err(ref e) = result
            && let Some(e) = e.downcast_ref::<LabrinthError>()
            && e.error == "not_found"
        {
            bail!("no user found with username \"{user_id}\"");
        }
        result?;

        Ok(())
    }

    #[tracing::instrument(skip(semaphore, sessions))]
    pub async fn remove_friend(
        user_id: &str,
        semaphore: &FetchSemaphore,
        sessions: &Sessions,
    ) -> engine::Result<()> {
        if let Some(session) = backend(sessions)? {
            let backend = client(&session.base_url, &session.bearer)?;
            let id = user_id.to_owned();
            backend.call(backend_rpcs::RemoveFriend { id }).await?;
            return Ok(());
        }
        fetch_advanced(
            Method::DELETE,
            &format!("{}friend/{user_id}", env!("MODRINTH_API_URL_V3")),
            None,
            None,
            None,
            None,
            None,
            Some("/v3/friend/:user_id"),
            semaphore,
            sessions,
        )
        .await?;

        Ok(())
    }

    #[tracing::instrument(skip(self))]
    pub async fn open_port(&self, port: u16) -> engine::Result<TunnelSocket> {
        let socket_id = Uuid::new_v4();
        let socket = self.tunnel_sockets.entry(socket_id).insert(Arc::new(
            InternalTunnelSocket::Listening(SocketAddr::new(
                "127.0.0.1".parse().unwrap(),
                port,
            )),
        ));
        Self::send_message(
            &self.write,
            FriendsClientMessage::SocketListen {
                socket: socket_id.to_string(),
            },
        )
        .await?;
        self.create_tunnel_socket(socket_id, socket)
    }

    pub async fn is_connected(&self) -> bool {
        self.write.read().await.is_some()
    }

    fn create_tunnel_socket(
        &self,
        socket_id: Uuid,
        socket: impl Deref<Target = Arc<InternalTunnelSocket>>,
    ) -> engine::Result<TunnelSocket> {
        Ok(TunnelSocket {
            socket_id,
            write: self.write.clone(),
            sockets: self.tunnel_sockets.clone(),
            internal: socket.clone(),
        })
    }

    fn socket_read_loop(
        write: WriteSocket,
        mut read_half: OwnedReadHalf,
        socket_id: Uuid,
    ) {
        tokio::spawn(async move {
            let mut read_buffer = [0u8; 8192];
            loop {
                match read_half.read(&mut read_buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let _ = Self::send_message(
                            &write,
                            FriendsClientMessage::SocketSend {
                                socket: socket_id.to_string(),
                                data: Uint8Array(read_buffer[..n].to_vec()),
                            },
                        )
                        .await;
                    }
                };
            }
        });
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

/// A friendship as the App's REST route carries it.
fn user_friend(friend: BackendUserFriend) -> engine::Result<UserFriend> {
    Ok(UserFriend {
        id: friend.id,
        friend_id: friend.friend_id,
        accepted: friend.accepted,
        created: chrono::DateTime::parse_from_rfc3339(&friend.created)?
            .with_timezone(&Utc),
    })
}
