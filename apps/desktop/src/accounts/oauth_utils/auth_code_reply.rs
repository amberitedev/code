//! A minimal OAuth 2.0 authorization code grant flow redirection/reply loopback URI HTTP
//! server implementation, compliant with [RFC 6749]'s authorization code grant flow and
//! [RFC 8252]'s best current practices for OAuth 2.0 in native apps.
//!
//! This server is needed for the step 4 of the OAuth authentication dance represented in
//! figure 1 of [RFC 8252].
//!
//! Further reading: https://www.oauth.com/oauth2-servers/oauth-native-apps/redirect-urls-for-native-apps/
//!
//! [RFC 6749]: https://datatracker.ietf.org/doc/html/rfc6749
//! [RFC 8252]: https://datatracker.ietf.org/doc/html/rfc8252

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, anyhow, bail};
use engine::prelude::tcp_listen_any_loopback;
use hyper::header::{CONNECTION, HeaderValue};
use rsfx::http::Handler as _;
use rsfx::http_api::{
    HttpApiBuilder, HttpApp, HttpServer, ServerRequest, Text,
};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use url::Url;

rsfx::import!({ SignInReplyApi } from "@amberite/contracts/accounts");

const MAX_AUTH_PARAM_LEN: usize = 4096;
const REPLY_TIMEOUT: Duration = Duration::from_secs(5);

struct PendingAuth {
    nonce: String,
    deeplink_tx: Option<oneshot::Sender<String>>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static PENDING_AUTH: Mutex<Option<PendingAuth>> = Mutex::new(None);

pub struct AuthReplySession {
    nonce: String,
    socket_rx: Option<oneshot::Receiver<Result<SocketAddr, engine::Error>>>,
    listener: JoinHandle<Result<Option<String>, engine::Error>>,
    deeplink_rx: oneshot::Receiver<String>,
}

impl AuthReplySession {
    pub fn start(nonce: String) -> Self {
        let (socket_tx, socket_rx) = oneshot::channel();
        let (deeplink_tx, deeplink_rx) = oneshot::channel();
        let (cancel_tx, cancel_rx) = oneshot::channel();

        let previous = PENDING_AUTH.lock().unwrap().replace(PendingAuth {
            nonce: nonce.clone(),
            deeplink_tx: Some(deeplink_tx),
            cancel_tx: Some(cancel_tx),
        });
        if let Some(previous) = previous {
            previous.cancel();
        }

        let listener =
            tokio::spawn(listen(socket_tx, nonce.clone(), cancel_rx));

        Self {
            nonce,
            socket_rx: Some(socket_rx),
            listener,
            deeplink_rx,
        }
    }

    pub async fn socket_addr(&mut self) -> Result<SocketAddr, engine::Error> {
        let mut socket_rx =
            self.socket_rx.take().ok_or_else(auth_listener_stopped)?;

        tokio::select! {
            socket = &mut socket_rx => {
                socket.map_err(|_| auth_listener_stopped())?
            }
            _ = &mut self.deeplink_rx => Err(auth_listener_stopped()),
        }
    }

    pub async fn wait(&mut self) -> Result<Option<String>, engine::Error> {
        let result = tokio::select! {
            localhost_result = &mut self.listener => {
                localhost_result.context("auth code listener stopped")?
            }
            deeplink_result = &mut self.deeplink_rx => {
                self.listener.abort();
                Ok(deeplink_result.ok())
            }
        };

        clear_pending_auth(&self.nonce);
        result
    }
}

impl Drop for AuthReplySession {
    fn drop(&mut self) {
        clear_pending_auth(&self.nonce);
        self.listener.abort();
    }
}

impl PendingAuth {
    fn cancel(mut self) {
        if let Some(cancel_tx) = self.cancel_tx.take() {
            cancel_tx.send(()).ok();
        }
    }
}

/// cancels the currently active app authentication callback, if any
pub fn cancel_pending_auth() {
    if let Some(pending) = PENDING_AUTH.lock().unwrap().take() {
        pending.cancel();
    }
}

/// delivers a `modrinth://auth` callback to the in-flight protocol 2 sign-in.
/// returns false when no sign-in is waiting on this nonce
pub fn submit_deeplink(code: String, nonce: &str) -> bool {
    if code.len() > MAX_AUTH_PARAM_LEN || nonce.len() > MAX_AUTH_PARAM_LEN {
        return false;
    }

    let deeplink_tx = {
        let mut pending = PENDING_AUTH.lock().unwrap();
        pending
            .as_mut()
            .filter(|pending| pending.nonce == nonce)
            .and_then(|pending| pending.deeplink_tx.take())
    };

    deeplink_tx.is_some_and(|tx| tx.send(code).is_ok())
}

pub fn parse_auth_deeplink(command: &str) -> Option<(String, String)> {
    let url = Url::parse(command.trim()).ok()?;
    if url.scheme() != "modrinth" || url.host_str() != Some("auth") {
        return None;
    }

    parse_callback_query(url.query().unwrap_or(""))
}

fn parse_callback_query(query: &str) -> Option<(String, String)> {
    let mut code = None;
    let mut nonce = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if value.len() > MAX_AUTH_PARAM_LEN {
            return None;
        }

        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "nonce" => nonce = Some(value.into_owned()),
            _ => {}
        }
    }

    let code = code.filter(|code| !code.is_empty())?;
    let nonce = nonce.filter(|nonce| !nonce.is_empty())?;
    Some((code, nonce))
}

fn clear_pending_auth(nonce: &str) {
    let pending = {
        let mut current = PENDING_AUTH.lock().unwrap();
        if current
            .as_ref()
            .is_some_and(|pending| pending.nonce == nonce)
        {
            current.take()
        } else {
            None
        }
    };
    if let Some(pending) = pending {
        pending.cancel();
    }
}

fn auth_listener_stopped() -> engine::Error {
    anyhow!("auth code listener stopped")
}

pub fn normalize_deep_link_command(command: &str) -> String {
    let trimmed = command.trim();
    if let Ok(urls) = serde_json::from_str::<Vec<String>>(trimmed)
        && let Some(url) = urls.into_iter().next()
    {
        return url;
    }

    if let Ok(url) = serde_json::from_str::<String>(trimmed) {
        return url;
    }

    trimmed.to_string()
}

async fn listen(
    listen_socket_tx: oneshot::Sender<Result<SocketAddr, engine::Error>>,
    expected_nonce: String,
    mut cancel_rx: oneshot::Receiver<()>,
) -> Result<Option<String>, engine::Error> {
    let listener = match tcp_listen_any_loopback().await {
        Ok(listener) => {
            listen_socket_tx
                .send(
                    listener.local_addr().context(
                        "failed to get auth code reply socket address",
                    ),
                )
                .ok();

            listener
        }
        Err(error) => {
            let cause = error.to_string();
            listen_socket_tx
                .send(
                    Err(error).context("failed to bind auth code reply socket"),
                )
                .ok();

            bail!("failed to bind auth code reply socket: {cause}");
        }
    };

    let auth_code = Arc::new(Mutex::new(None));
    let app = reply_app(Arc::clone(&auth_code), expected_nonce);

    while auth_code.lock().unwrap().is_none() {
        let client_socket = tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                break;
            }
            conn_accept_result = listener.accept() => {
                match conn_accept_result {
                    Ok((socket, _)) => socket,
                    Err(e) => {
                        tracing::warn!("Failed to accept auth code reply: {e}");
                        continue;
                    }
                }
            }
        };
        // One connection at a time, so the browser has its page before the listener closes.
        let app = app.clone();
        let reply =
            HttpServer::serve_connection(client_socket, move |request| {
                let app = app.clone();
                async move {
                    let mut response = app.call(request).await;
                    response
                        .headers_mut()
                        .insert(CONNECTION, HeaderValue::from_static("close"));
                    response
                }
            });
        if tokio::time::timeout(REPLY_TIMEOUT, reply).await.is_err() {
            tracing::warn!("An auth code reply did not finish in time");
        }
    }

    Ok(auth_code.lock().unwrap().take())
}

/// Takes the code the browser brings back when its nonce is this sign-in's.
fn reply_app(
    auth_code: Arc<Mutex<Option<String>>>,
    expected_nonce: String,
) -> HttpApp {
    HttpApiBuilder::new(SignInReplyApi::api())
        .handle(sign_in_reply_api::Reply, move |request: ServerRequest<sign_in_reply_api::Reply>| {
            let sign_in_reply_api::ReplyQuery { code, nonce } = request.query;
            // RFC 6749 § 4.1.2 sends the code as `code`; protocol 2 adds the sign-in's nonce so a
            // stale callback cannot finish a later attempt.
            let accepted = code
                .zip(nonce)
                .filter(|(code, nonce)| {
                    !code.is_empty()
                        && code.len() <= MAX_AUTH_PARAM_LEN
                        && *nonce == expected_nonce
                })
                .map(|(code, _)| code);
            let page = if let Some(code) = accepted {
                *auth_code.lock().unwrap() = Some(code);
                reply_page("Success", "You have successfully signed in! You can close this page now.")
            } else {
                reply_page("Error", "Authorization code not found. Please try signing in again.")
            };
            async move { Ok(Text(page)) }
        })
        .build()
        .expect("a handler for the reply")
}

fn reply_page(title: &str, message: &str) -> String {
    include_str!("auth_code_reply/page.html")
        .replace("{{title}}", title)
        .replace("{{message}}", message)
}
