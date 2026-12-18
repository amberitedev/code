//! One Core as one account reaches it: a direct connection (the `connect` crate) to the program
//! holding the certificate the App learned at pairing, with a stream per HTTP connection.

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use bytes::Bytes;
use connect::{
    API, Connection, Endpoint, Identity, PeerId, Stream, ip::is_private,
};
use contracts::RPC_PROTOCOL;
use http_body_util::Full;
use hyper::{
    Request, StatusCode,
    body::Body,
    client::conn::http1::SendRequest,
    header::{AUTHORIZATION, CONNECTION, HOST, HeaderValue, UPGRADE},
    upgrade::Upgraded,
};
use hyper_util::rt::TokioIo;
use rsfx::http::HttpClient;
use rsfx::http_api::HttpApiClient;
use rsfx::rpc::{RpcClient, RpcSerialization};
use rsfx::socket::Socket;
use tokio::sync::OnceCell;

use super::{CoreFilesApi, CoreRpcs, Reached, core_files_api, sessions::Key};

/// How long a call the App makes itself, such as sign-in, may take in all.
const CALL_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a Core on this computer or its network may take to answer where it last was.
const REDIAL_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a Core that did not answer is left alone, so requests to a Core that is off fail at
/// once instead of each waiting for it.
const REDIAL_REST: Duration = Duration::from_secs(5);

/// This App's endpoints, each bound on first use. The one for other computers is apart because
/// Windows asks about a program the first time it binds beyond loopback, and an App whose Core
/// is on the same computer never needs to.
pub struct Dialers {
    /// Made new on every start: a Core knows a device by its session, not by this.
    identity: Identity,
    loopback: OnceCell<Endpoint>,
    wide: OnceCell<Endpoint>,
}

impl Dialers {
    pub fn new() -> Self {
        Self {
            identity: Identity::generate()
                .expect("a certificate can always be made"),
            loopback: OnceCell::new(),
            wide: OnceCell::new(),
        }
    }

    /// The endpoint that reaches this computer, or the one that reaches every other.
    pub async fn toward(&self, loopback: bool) -> std::io::Result<&Endpoint> {
        let (cell, ip) = if loopback {
            (&self.loopback, Ipv4Addr::LOCALHOST)
        } else {
            (&self.wide, Ipv4Addr::UNSPECIFIED)
        };
        cell.get_or_try_init(|| async {
            Endpoint::dialer((ip, 0).into(), self.identity.clone())
        })
        .await
    }
}

/// Why a request did not get an answer.
pub enum Unanswered {
    /// There is no connection to the Core, and nothing was sent. Sending again once there is
    /// one is safe.
    Offline,
    /// The request may have reached the Core.
    Lost(String),
}

pub struct Tunnel {
    pub key: Key,
    pub core: PeerId,
    dialers: Arc<Dialers>,
    /// The last connection made. One that closed stays, for where the Core was.
    connection: Mutex<Option<Arc<Connection>>>,
    /// Held while dialing the Core on this computer or its network, so requests that fail
    /// together dial once. Holds where and when it last did not answer there.
    dialing_here: tokio::sync::Mutex<Option<(SocketAddr, Instant)>>,
}

impl Tunnel {
    pub fn new(key: Key, core: PeerId, dialers: Arc<Dialers>) -> Self {
        Self {
            key,
            core,
            dialers,
            connection: Mutex::default(),
            dialing_here: tokio::sync::Mutex::default(),
        }
    }

    fn connection(&self) -> Option<Arc<Connection>> {
        self.connection.lock().expect("not poisoned").clone()
    }

    /// How the Core is reached now, `None` while it is not.
    pub fn reached(&self) -> Option<Reached> {
        let connection = self.connection().filter(|held| held.is_open())?;
        Some(if is_private(connection.remote().ip()) {
            Reached::Local
        } else {
            Reached::Internet
        })
    }

    /// Connect to the Core at whichever of `candidates` answers first.
    pub async fn dial(
        &self,
        candidates: &[SocketAddr],
        within: Duration,
    ) -> bool {
        // Loopback candidates come alone: only a Core on this computer has one. The loopback
        // endpoint is IPv4; the other also takes IPv6.
        let loopback = !candidates.is_empty()
            && candidates.iter().all(
                |to| matches!(to.ip(), IpAddr::V4(ip) if ip.is_loopback()),
            );
        let Ok(endpoint) = self.dialers.toward(loopback).await else {
            return false;
        };
        match endpoint.dial(self.core, candidates, API, within).await {
            Ok(connection) => {
                *self.connection.lock().expect("not poisoned") =
                    Some(Arc::new(connection));
                true
            }
            Err(_) => false,
        }
    }

    /// Connect to the Core at `address` on this computer or its network, unless it did not
    /// answer at that address within the last [`REDIAL_REST`]. Calls made together dial once.
    pub async fn dial_here(
        &self,
        address: SocketAddr,
        within: Duration,
    ) -> bool {
        let mut unanswered = self.dialing_here.lock().await;
        if self.reached().is_some() {
            return true;
        }
        if unanswered.is_some_and(|(at, when)| {
            at == address && when.elapsed() < REDIAL_REST
        }) {
            return false;
        }
        let answered = self.dial(&[address], within).await;
        *unanswered = (!answered).then(|| (address, Instant::now()));
        answered
    }

    /// A new stream to the Core. When the connection is gone, a Core on this computer or its
    /// network is dialed again where it was, since it lets everyone there in. Any other needs a
    /// new introduction, which is the frontend's to ask for.
    async fn stream(&self) -> Option<Stream> {
        let held = self.connection()?;
        if let Ok(stream) = held.open().await {
            return Some(stream);
        }
        let was = held.remote();
        if !is_private(was.ip()) || !self.dial_here(was, REDIAL_TIMEOUT).await {
            return None;
        }
        self.connection()?.open().await.ok()
    }

    /// A new HTTP/1.1 connection to the Core, on a stream of its own. It runs until the sender
    /// is dropped, and supports upgrades, which the console and RPC sockets need.
    pub async fn open<B>(&self) -> Result<SendRequest<B>, Unanswered>
    where
        B: Body + Send + 'static,
        B::Data: Send,
        B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        let stream = self.stream().await.ok_or(Unanswered::Offline)?;
        let (sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream))
                .await
                .map_err(|error| Unanswered::Lost(error.to_string()))?;
        tokio::spawn(async move {
            let _ = connection.with_upgrades().await;
        });
        Ok(sender)
    }

    /// A socket of `CoreRpcs`: an upgrade ([`RPC_PROTOCOL`]) on a stream of the connection the
    /// API holds, so it needs no introduction of its own. Each call on it is `token`'s, when given.
    /// `None` when the Core refused `token` because its session ended.
    pub async fn rpc(
        &self,
        token: Option<&str>,
    ) -> Result<Option<TokioIo<Upgraded>>, Unanswered> {
        let lost = |error: hyper::Error| Unanswered::Lost(error.to_string());
        let open = async {
            let mut sender = self.open().await?;
            let mut request = Request::get("/rpc")
                .header(HOST, connect::tls::SERVER_NAME)
                .header(UPGRADE, RPC_PROTOCOL)
                .header(CONNECTION, "upgrade");
            if let Some(token) = token {
                request =
                    request.header(AUTHORIZATION, format!("Bearer {token}"));
            }
            let request = request
                .body(Full::<Bytes>::default())
                .map_err(|error| Unanswered::Lost(error.to_string()))?;
            let mut response =
                sender.send_request(request).await.map_err(lost)?;
            match response.status() {
                StatusCode::SWITCHING_PROTOCOLS => {
                    let upgraded = hyper::upgrade::on(&mut response)
                        .await
                        .map_err(lost)?;
                    Ok(Some(TokioIo::new(upgraded)))
                }
                StatusCode::UNAUTHORIZED if token.is_some() => Ok(None),
                status => {
                    Err(Unanswered::Lost(format!("the Core answered {status}")))
                }
            }
        };
        tokio::time::timeout(CALL_TIMEOUT, open)
            .await
            .map_err(|_| Unanswered::Lost("no answer in time".into()))?
    }

    /// A client of `CoreRpcs` on a socket of its own, for the calls the App makes itself.
    pub async fn client(
        &self,
        token: Option<&str>,
    ) -> Result<RpcClient<CoreRpcs>, Unanswered> {
        let socket = self.rpc(token).await?.ok_or_else(|| {
            Unanswered::Lost("the Core ended this session".into())
        })?;
        Ok(RpcClient::socket(
            Socket::from_stream(socket),
            RpcSerialization::Ndjson,
        ))
    }

    /// The Core's files, each request on a stream of its own.
    pub fn files(self: &Arc<Self>) -> core_files_api::Client {
        let tunnel = Arc::clone(self);
        let http =
            HttpClient::make(move |mut request: Request<rsfx::http::Body>| {
                let tunnel = Arc::clone(&tunnel);
                async move {
                    // A connection of its own takes the path alone.
                    let path = request
                        .uri()
                        .path_and_query()
                        .map_or("/", |path| path.as_str())
                        .to_owned();
                    *request.uri_mut() = path.parse()?;
                    request.headers_mut().insert(
                        HOST,
                        HeaderValue::from_static(connect::tls::SERVER_NAME),
                    );
                    let mut sender =
                        tunnel.open().await.map_err(|unanswered| {
                            match unanswered {
                                Unanswered::Offline => {
                                    "the Core is not connected".to_owned()
                                }
                                Unanswered::Lost(problem) => problem,
                            }
                        })?;
                    let response = sender.send_request(request).await?;
                    Ok(response.map(rsfx::http::Body::from))
                }
            });
        CoreFilesApi::client(HttpApiClient::with_http_client(
            format!("http://{}", connect::tls::SERVER_NAME),
            http,
        ))
    }
}
