use super::social::Social;
use crate::accounts::state::ModrinthCredentials;
use crate::presence::Presence;
use crate::state::Desktop;
use async_tungstenite::tokio::{ConnectStream, connect_async};
use async_tungstenite::tungstenite::client::IntoClientRequest;
use async_tungstenite::tungstenite::{self, Message};
use async_tungstenite::{WebSocketReceiver, WebSocketSender, WebSocketStream};
use bytes::Bytes;
use chrono::Utc;
use engine::changes::ShareChange;
use futures::{SinkExt, StreamExt};
use rand::RngExt;
use reqwest::StatusCode;
use reqwest::header::{AUTHORIZATION, HeaderValue, USER_AGENT};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as SyncMutex};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock};

rsfx::import!({
    MainClientMessage, MainServerMessage, Paths
} from "@amberite/contracts/backend");

pub(super) type WriteSocket =
    Arc<RwLock<Option<WebSocketSender<ConnectStream>>>>;

/// How long opening the socket may take before the account is read without it.
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
/// The socket is pinged every 10 seconds and the backend answers each, so one this quiet is lost.
/// A network that just went away closes nothing.
const SILENCE: Duration = Duration::from_secs(35);
/// How old what the backend sent may be when the person comes back to the App.
const STALE: Duration = Duration::from_secs(15 * 60);

async fn open(
    request: impl IntoClientRequest + Unpin,
) -> Result<WebSocketStream<ConnectStream>, tungstenite::Error> {
    match tokio::time::timeout(OPEN_TIMEOUT, connect_async(request)).await {
        Ok(opened) => opened.map(|(socket, _)| socket),
        Err(_) => {
            Err(std::io::Error::from(std::io::ErrorKind::TimedOut).into())
        }
    }
}

/// The next message, or `None` once the socket is closed or lost.
async fn next_message(
    read: &mut WebSocketReceiver<ConnectStream>,
) -> Option<tungstenite::Result<Message>> {
    tokio::time::timeout(SILENCE, read.next())
        .await
        .ok()
        .flatten()
}

/// The App's one socket to the backend. All the backend says without being asked comes on it: the
/// account and what changes of it, shares, notifications and which friends are online.
pub struct MainSocket {
    write: WriteSocket,
    connection_lock: Mutex<()>,
    connection_generation: Arc<AtomicU64>,
    /// When the backend last sent the whole account, or was asked to.
    read: SyncMutex<Option<Instant>>,
    social: Social,
}

impl Default for MainSocket {
    fn default() -> Self {
        Self::new()
    }
}

impl MainSocket {
    pub fn new() -> Self {
        Self {
            write: Arc::new(RwLock::new(None)),
            connection_lock: Mutex::new(()),
            connection_generation: Arc::new(AtomicU64::new(0)),
            read: SyncMutex::new(None),
            social: Social::default(),
        }
    }

    /// Opens the socket, unless it is open. The backend sends the whole account on it. On a
    /// network that lets no socket through, a plain call reads the account instead.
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
            let playing = playing(state);
            // Sent as it opens, so friends hear once of an App that comes back to a running game.
            let query = playing.as_ref().map_or_else(String::new, |name| {
                format!("?playing={}", urlencoding::encode(name))
            });
            let mut request = format!(
                "{}{}{query}",
                socket_base.trim_end_matches('/'),
                Paths.main_socket,
            )
            .into_client_request()?;

            let headers = request.headers_mut();
            headers.insert(
                AUTHORIZATION,
                HeaderValue::from_str(&format!(
                    "Bearer {}",
                    credentials.session
                ))?,
            );
            headers.insert(
                USER_AGENT,
                HeaderValue::from_str(&crate::user_agent()).unwrap(),
            );

            match open(request).await {
                Ok(socket) => {
                    tracing::info!("Connected to main socket");
                    let (write, read) = socket.split();
                    let connection_generation = self
                        .connection_generation
                        .fetch_add(1, Ordering::AcqRel)
                        + 1;

                    {
                        let mut write_lock = self.write.write().await;
                        *write_lock = Some(write);
                    }

                    let opened = Instant::now();
                    *self.read.lock().expect("not poisoned") = Some(opened);
                    self.social.connected(true);
                    // Changes to shares made while the socket was closed were never told.
                    engine::changes::shares(state.engine());
                    // A game that started or ended while it opened.
                    let now_playing = self::playing(state);
                    if now_playing != playing {
                        let _ = self.update_status(now_playing).await;
                    }

                    let write_handle = self.write.clone();
                    let connection_generation_handle =
                        self.connection_generation.clone();
                    let social = self.social.clone();
                    let engine = std::sync::Arc::clone(state.engine());

                    tokio::spawn(async move {
                        let mut read_stream = read;
                        while let Some(msg_result) =
                            next_message(&mut read_stream).await
                        {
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
                                                MainServerMessage,
                                            >(
                                                &text
                                            ) {
                                                Ok(message) => message,
                                                Err(error) => {
                                                    tracing::warn!(
                                                        "Unreadable main socket message: {error}"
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
                                        MainServerMessage::StatusUpdate { status } => {
                                            social.set_status(status);
                                        },
                                        MainServerMessage::UserOffline { id } => {
                                            social.set_offline(&id);
                                        }
                                        MainServerMessage::FriendStatuses { statuses } => {
                                            social.set_online(statuses);
                                        }
                                        MainServerMessage::AccountChanged { account } => {
                                            for (share, change) in social.changed(account) {
                                                tell(&engine, &share, change).await;
                                            }
                                        }
                                        // The changed friends come beside these.
                                        MainServerMessage::FriendRequest { .. }
                                        | MainServerMessage::FriendRequestRejected { .. } => {}
                                        MainServerMessage::Notified { notification } => {
                                            social.notified(notification);
                                        }

                                        MainServerMessage::SharedInstanceChanged { shared_instance_id, list, summary } => {
                                            if let Some(summary) = &summary {
                                                social.share_changed(&shared_instance_id, summary.clone());
                                            }
                                            let change = ShareChange::of(&list, summary.flatten());
                                            tell(&engine, &shared_instance_id, change).await;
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
                                if opened.elapsed() > HELD {
                                    social.lost();
                                } else {
                                    social.connected(false);
                                }
                                engine::changes::shares_untold(&engine);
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
                    tracing::error!("Error connecting to main socket: {e:?}");
                    let read = self.social.refresh(sessions).await;
                    self.social.connected(false);
                    return read;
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
            let mut last_try = Utc::now();
            let mut last_ping = Utc::now();
            let mut tries = 0;
            let mut next_try = None;

            loop {
                let connected = presence.main_socket.is_connected().await;

                if !connected {
                    let at = *next_try
                        .get_or_insert_with(|| Utc::now() + retry_delay(tries));
                    if Utc::now() >= at {
                        let _ = presence.main_socket.connect(&state).await;
                        next_try = None;
                        tries += 1;
                        last_try = Utc::now();
                        last_ping = Utc::now();
                    }
                } else {
                    next_try = None;
                    // One that drops at once counts as a failure, or it would open forever.
                    let held = Utc::now().signed_duration_since(last_try);
                    if held.num_seconds() > HELD.as_secs() as i64 {
                        tries = 0;
                    }
                    if Utc::now().signed_duration_since(last_ping)
                        > chrono::Duration::seconds(10)
                    {
                        last_ping = Utc::now();
                        let mut write =
                            presence.main_socket.write.write().await;
                        if let Some(write) = write.as_mut() {
                            let _ =
                                write.send(Message::Ping(Bytes::new())).await;
                        }
                    }
                }

                tokio::time::sleep(Duration::from_secs(1)).await;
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
            MainClientMessage::StatusUpdate {
                profile_name: instance_name,
            },
        )
        .await
    }

    /// The person came back to the App: asks for the whole account again if it is old, in case a
    /// message was lost.
    pub async fn refresh(&self) {
        {
            let mut read = self.read.lock().expect("not poisoned");
            if !read.is_some_and(|at| at.elapsed() > STALE) {
                return;
            }
            *read = Some(Instant::now());
        }
        let _ = Self::send_message(&self.write, MainClientMessage::Refresh {})
            .await;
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
        message: MainClientMessage,
    ) -> engine::Result<()> {
        let serialized = Message::text(serde_json::to_string(&message)?);

        let mut write_lock = write.write().await;
        if let Some(ref mut write_half) = *write_lock {
            write_half.send(serialized).await?;
        }

        Ok(())
    }
}

/// The game friends see this App play: the first of those running.
fn playing(state: &Desktop) -> Option<String> {
    let games = state.process_manager.get_all();
    games.first().map(|game| game.instance_name.clone())
}

/// Tells the pages of `share` what the backend said changed of it.
async fn tell(engine: &engine::Engine, share: &str, change: ShareChange) {
    if let Err(error) = engine::changes::shared(engine, share, change).await {
        tracing::warn!(
            "Could not tell the share's pages it changed: {error:#}"
        );
    }
}

/// A socket open for this long is a good one.
const HELD: Duration = Duration::from_secs(30);

/// The wait before opening a lost socket again: up to 5 seconds at first, then up to 30 after a try
/// that did not hold, doubling, at most 5 minutes, so a backend that is down hears little from each
/// App. Partly random, so Apps that all lost the backend at once do not all come back at once.
fn retry_delay(tries: u32) -> chrono::Duration {
    let millis = match tries {
        0 => rand::rng().random_range(0..=5_000),
        tries => {
            let most = (30_000 << (tries - 1).min(4)).min(300_000);
            rand::rng().random_range(most / 2..=most)
        }
    };
    chrono::Duration::milliseconds(millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_socket_that_goes_silent_or_never_opens_is_given_up() {
        let listen = async || {
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("ws://{}", listener.local_addr().unwrap());
            (listener, url)
        };
        let (listener, url) = listen().await;
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            async_tungstenite::tokio::accept_async(stream)
                .await
                .unwrap()
        };
        let (socket, _silent) = tokio::join!(open(url.as_str()), server);
        let (_write, mut read) = socket.unwrap().split();
        tokio::time::pause();
        assert!(next_message(&mut read).await.is_none());

        // Nobody takes this one's connection, so its handshake is never answered.
        let (_unanswered, url) = listen().await;
        assert!(matches!(
            open(url.as_str()).await,
            Err(tungstenite::Error::Io(error))
                if error.kind() == std::io::ErrorKind::TimedOut
        ));
    }
}
