//! The link: a WebSocket this Core holds to the backend while it is paired, so its owner's devices
//! can be introduced to it at any time (`Paths.linkCore` in `@amberite/contracts/backend`).
//!
//! Nobody reaches a Core at an address they looked up. For each device that wants to connect, the
//! backend sends an introduction; Core lets that device's addresses in, sends toward them so the
//! home router does too, and answers with where it can be reached itself. The connection that
//! follows is direct (`network::connect`). The link also brings the versions this Core is to drop,
//! and to copy from another once that one has them, and says when who may play on this Core's
//! servers changed. It costs the backend nothing while it waits.

use std::time::{Duration, Instant};

use bytes::Bytes;
use connect::{Introduction, Offer};
use futures::{SinkExt, StreamExt, channel::oneshot};
use reqwest::{
    StatusCode,
    header::{CONNECTION, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION, UPGRADE},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, handshake::client::generate_key, protocol::Role},
};
use tracing::{debug, info};

use super::sync::Sync;

rsfx::import!({
    BackendError, CoreMessage, Introduced, Paths
} from "@amberite/contracts/backend");

/// Ping this often, so nothing between here and the backend drops the link as idle. A link that
/// stays silent from one ping to the next is dead.
const PING: Duration = Duration::from_secs(30);
/// How long opening the link may take.
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);

/// The link as `core-cli doctor` reports it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Link {
    /// Not open yet since Core started or paired.
    #[default]
    Opening,
    Open,
    /// Why it last failed to open, or that it dropped.
    Down(String),
}

/// Wait before opening the link again after `failures` failures in a row: up to 5 seconds,
/// doubling, at most 5 minutes. Partly random, so Cores that all lost the backend at once do not
/// all come back at once. A Core without a link cannot be reached from outside its own network.
fn backoff(failures: u32) -> Duration {
    let most = (5u64 << failures.saturating_sub(1).min(6)).min(300);
    let least = if failures == 0 { 0.0 } else { 0.5 };
    Duration::from_secs(most).mul_f64(rand::random_range(least..=1.0))
}

/// Hold the link, opening it again whenever it drops. Returns once the backend says this Core
/// was removed from its account.
pub async fn hold(sync: &Sync, key: &str) {
    // A WebSocket upgrade needs HTTP/1.1, which the shared client would not offer over TLS.
    let http = crate::network::http()
        .http1_only()
        .build()
        .expect("a client with no custom TLS always builds");
    let set = |link| *sync.access.link.lock().expect("not poisoned") = link;
    set(Link::Opening);
    let mut failures = 0;
    loop {
        match tokio::time::timeout(OPEN_TIMEOUT, open(&http, sync, key)).await {
            Ok(Ok(socket)) => {
                info!("ready to be introduced to this Core's owner");
                set(Link::Open);
                // Whatever changed while the link was down was not said.
                sync.access.players.notify_one();
                let opened = Instant::now();
                serve(sync, socket).await;
                set(Link::Down("the connection dropped".into()));
                // A link that drops at once, as when another Core with this key replaces it,
                // is a failure: both would otherwise take turns forever.
                failures = if opened.elapsed() > PING {
                    0
                } else {
                    failures + 1
                };
            }
            Ok(Err(Refused::Removed)) => return,
            Ok(Err(Refused::Other(problem))) => {
                failures += 1;
                debug!(%problem, "could not open the link to the backend");
                set(Link::Down(problem));
            }
            Err(_) => {
                failures += 1;
                set(Link::Down(format!(
                    "no answer within {} seconds",
                    OPEN_TIMEOUT.as_secs()
                )));
            }
        }
        tokio::time::sleep(backoff(failures)).await;
    }
}

enum Refused {
    /// The backend no longer knows this Core.
    Removed,
    Other(String),
}

async fn open(
    http: &reqwest::Client,
    sync: &Sync,
    key: &str,
) -> Result<WebSocketStream<reqwest::Upgraded>, Refused> {
    let other = |error: reqwest::Error| Refused::Other(error.to_string());
    let response = http
        .get(format!(
            "{}{}",
            sync.backend_url.trim_end_matches('/'),
            Paths.link_core
        ))
        .bearer_auth(key)
        .header(CONNECTION, "upgrade")
        .header(UPGRADE, "websocket")
        .header(SEC_WEBSOCKET_VERSION, "13")
        .header(SEC_WEBSOCKET_KEY, generate_key())
        .send()
        .await
        .map_err(other)?;
    let status = response.status();
    if status != StatusCode::SWITCHING_PROTOCOLS {
        let body = response.bytes().await.unwrap_or_default();
        return Err(match serde_json::from_slice(&body) {
            Ok(BackendError::CoreRemoved(_)) => Refused::Removed,
            _ => Refused::Other(format!("the backend answered {status}")),
        });
    }
    let upgraded = response.upgrade().await.map_err(other)?;
    Ok(WebSocketStream::from_raw_socket(upgraded, Role::Client, None).await)
}

/// Answer introductions, and store what the backend says to, until the link drops.
async fn serve(sync: &Sync, mut socket: WebSocketStream<reqwest::Upgraded>) {
    let mut ping = tokio::time::interval(PING);
    ping.tick().await;
    let mut silent = false;
    loop {
        tokio::select! {
            message = socket.next() => {
                silent = false;
                let text = match message {
                    Some(Ok(Message::Text(text))) => text,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break,
                };
                let (request, dialer) = match serde_json::from_str(&text) {
                    Ok(CoreMessage::Introduction { request, dialer }) => {
                        (request, dialer)
                    }
                    Ok(CoreMessage::Store { drop, pull }) => {
                        sync.storage.follow_orders(drop, pull);
                        continue;
                    }
                    Ok(CoreMessage::PlayersChanged {}) => {
                        sync.access.players.notify_one();
                        continue;
                    }
                    Err(error) => {
                        debug!(%error, "the backend sent a message this Core cannot read");
                        continue;
                    }
                };
                let Ok(id) = dialer.id.0.parse() else {
                    debug!("the backend introduced a device with no usable id");
                    continue;
                };
                let candidates: Vec<_> = dialer
                    .candidates
                    .iter()
                    .filter_map(|candidate| candidate.parse().ok())
                    .collect();
                let (answer, told) = oneshot::channel();
                let introduction = Introduction {
                    dialer: Offer { id, candidates },
                    answer,
                };
                // Both fail only while Core stops.
                let _ = sync.introductions.unbounded_send(introduction);
                let Ok(candidates) = told.await else { break };
                let answer = Introduced {
                    candidates: candidates
                        .iter()
                        .map(ToString::to_string)
                        .collect(),
                    request,
                };
                let answer = serde_json::to_string(&answer).expect("serializes");
                if socket.send(Message::Text(answer.into())).await.is_err() {
                    break;
                }
            }
            _ = ping.tick() => {
                if silent || socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
                silent = true;
            }
        }
    }
    let _ = socket.close(None).await;
}
