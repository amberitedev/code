//! A Core as the App reaches it: a direct connection (the `connect` crate) to the program holding
//! the certificate the App learned at pairing, with a stream per HTTP connection.

use std::{sync::Arc, time::Duration};

use bytes::Bytes;
use connect::{Connections, PeerId};
use engine::CORE_PROTOCOL;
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
use shared::RPC_PROTOCOL;
use tracing::debug;

use super::{CoreFilesApi, CoreRpcs, core_files_api, nearby::Nearby};

/// How long a call the App makes itself, such as sign-in, may take in all.
const CALL_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a request did not get an answer.
pub enum Unanswered {
    /// There is no connection to the Core, and nothing was sent. Sending again once there is
    /// one is safe.
    Offline,
    /// The request may have reached the Core.
    Lost(String),
}

/// A Core, over the connection everything here that talks to it shares.
#[derive(Clone)]
pub struct Tunnel {
    pub core: PeerId,
    pub connections: Arc<Connections<Nearby>>,
}

impl Tunnel {
    /// A new HTTP/1.1 connection to the Core, on a stream of its own. It runs until the sender
    /// is dropped, and supports upgrades, which the console and RPC sockets need.
    pub async fn open<B>(&self) -> Result<SendRequest<B>, Unanswered>
    where
        B: Body + Send + 'static,
        B::Data: Send,
        B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        let stream =
            self.connections.open(self.core).await.map_err(|problem| {
                debug!(core = %self.core, %problem, "no connection to a Core");
                Unanswered::Offline
            })?;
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
                .header(HOST, CORE_PROTOCOL.server_name)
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
    pub fn files(&self) -> core_files_api::Client {
        let tunnel = self.clone();
        let http =
            HttpClient::make(move |mut request: Request<rsfx::http::Body>| {
                let tunnel = tunnel.clone();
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
                        HeaderValue::from_static(CORE_PROTOCOL.server_name),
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
            format!("http://{}", CORE_PROTOCOL.server_name),
            http,
        ))
    }
}
