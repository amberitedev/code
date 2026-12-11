//! Core's end of Connect (the `connect` crate): one UDP socket, on the API's port number, where
//! the owner's devices reach the API with no port forwarded.
//!
//! The socket answers nobody the backend did not introduce (`access::link`), except this
//! computer and its own networks, so the owner reaches a Core at home with the internet down. A
//! connection carries either the same API as the local socket, one request per stream, or the
//! engine's RPCs, one client per stream ([`connect::RPC`]). Every route and RPC still checks its
//! caller. Core also asks the router to forward this port (`forward`): a
//! forwarded port is reached from any network, while a path opened by both sides sending at once
//! needs the dialer's router to cooperate.

use std::{net::SocketAddr, sync::Arc};

use axum::{Extension, Router};
use color_eyre::eyre::{Result, WrapErr};
use connect::{Endpoint, Gate, Identity, PeerId};
use rsfx::rpc::{RpcSerialization, RpcServer, serve_socket_annotated};
use rsfx::socket::Socket;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    sync::Semaphore,
};
use tracing::debug;

use super::{
    forward::Network,
    tls::{HANDSHAKE_TIMEOUT, MAX_CONNECTIONS},
};
use crate::access::Peer;

pub struct Connect {
    endpoint: Endpoint,
    network: Arc<Network>,
}

impl Connect {
    /// Listen on `address`, as the Core `identity` names.
    pub fn open(
        address: SocketAddr,
        identity: Identity,
        network: Arc<Network>,
    ) -> Result<Self> {
        let endpoint = Endpoint::listener(
            address,
            identity,
            &[connect::API, connect::RPC],
            Gate::IntroducedOrLocal,
        )
        .wrap_err_with(|| format!("could not listen on UDP {address}"))?;
        Ok(Self { endpoint, network })
    }

    /// The device `id` at `dialer` was introduced: let it in and send toward it, then say where
    /// this Core might be reached, the port the router forwards first.
    pub async fn introduce(
        &self,
        id: PeerId,
        dialer: &[SocketAddr],
    ) -> Vec<SocketAddr> {
        self.endpoint.expect(id, dialer);
        let forwarded: Vec<u16> =
            self.network.connect_port().into_iter().collect();
        self.endpoint.candidates(&forwarded).await
    }

    /// Core is stopping: tell the connected Apps, so they need not wait to notice.
    pub async fn close(&self) {
        self.endpoint.close().await;
    }

    /// Serve `router`, or `rpc` to a connection that asks for it, to every connection until the
    /// process ends.
    pub async fn serve(&self, router: Router, rpc: RpcServer) {
        let open = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        while let Some(incoming) = self.endpoint.accept().await {
            let Ok(permit) = Arc::clone(&open).try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let router = router.clone();
            let rpc = rpc.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let Ok(Ok(connection)) =
                    tokio::time::timeout(HANDSHAKE_TIMEOUT, incoming.accept())
                        .await
                else {
                    return;
                };
                let peer = connection.remote();
                if connection.alpn().as_deref() == Some(connect::RPC) {
                    while let Some(stream) = connection.accept().await {
                        tokio::spawn(serve_rpc(rpc.clone(), stream));
                    }
                    return;
                }
                let router = router.layer(Extension(Peer(peer.ip())));
                while let Some(stream) = connection.accept().await {
                    let router = router.clone();
                    tokio::spawn(async move {
                        if let Err(error) =
                            crate::api::serve_connection(stream, router).await
                        {
                            debug!(%peer, %error, "stream closed");
                        }
                    });
                }
            });
        }
    }
}

/// Serve one RPC client on `stream`, once its first line names its session (see [`connect::RPC`]).
/// Every call still authenticates with it, as a request does.
pub(crate) async fn serve_rpc<S>(rpc: RpcServer, mut stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let Ok(Ok(Some(token))) =
        tokio::time::timeout(HANDSHAKE_TIMEOUT, first_line(&mut stream)).await
    else {
        return;
    };
    let mut annotations = rsfx::http::http::Extensions::new();
    annotations.insert(crate::access::SessionToken(token));
    serve_socket_annotated(
        rpc,
        Socket::from_stream(stream),
        RpcSerialization::Ndjson,
        annotations,
    )
    .await;
}

/// The stream's first line, read a byte at a time so nothing after it is taken. `None` past a
/// token's length.
async fn first_line(
    stream: &mut (impl AsyncRead + Unpin),
) -> std::io::Result<Option<String>> {
    const MAX: usize = 1024;
    let mut line = Vec::new();
    loop {
        let byte = stream.read_u8().await?;
        if byte == b'\n' {
            return Ok(String::from_utf8(line).ok());
        }
        if line.len() == MAX {
            return Ok(None);
        }
        line.push(byte);
    }
}
