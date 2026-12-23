//! The App's way to a Core against stand-in Cores over real connections.

use std::convert::Infallible;

use bytes::Bytes;
use futures::StreamExt as _;
use http_body_util::{BodyExt, Empty, StreamBody, combinators::BoxBody};
use hyper::{
    HeaderMap, Request, Response, StatusCode,
    body::{Frame, Incoming},
    header::{AUTHORIZATION, CONNECTION, CONTENT_DISPOSITION, UPGRADE},
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::mpsc,
};

use super::*;

/// The token of a session a stand-in Core ended.
const ENDED: &str = "ended-session";

/// What a stand-in Core saw of one request: its path and query, and its headers.
type Seen = (String, HeaderMap);

/// A Core on a random port that reports every request it gets, refusing every connection after
/// the first `connections`, as a Core on another network does once the backend's introduction
/// has run out. `/rpc` switches protocols and echoes what it is sent, unless it carries
/// [`ENDED`], a session that ended. A download breaks off after its first bytes. Returns its address, fingerprint, and the reports.
async fn core_admitting(
    connections: usize,
) -> (String, String, mpsc::UnboundedReceiver<Seen>) {
    let listener = connect::Endpoint::listener(
        (std::net::Ipv4Addr::LOCALHOST, 0).into(),
        connect::Identity::generate().unwrap(),
        &[connect::API],
        connect::Gate::IntroducedOrLocal,
    )
    .unwrap();
    let address = format!("https://{}", listener.local_addr().unwrap());
    let fingerprint = listener.id().to_string();
    let (seen, reports) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut admitted = 0;
        while let Some(incoming) = listener.accept().await {
            if admitted == connections {
                incoming.refuse();
                continue;
            }
            admitted += 1;
            let seen = seen.clone();
            tokio::spawn(async move {
                let connection = incoming.accept().await.unwrap();
                while let Some(stream) = connection.accept().await {
                    tokio::spawn(serve(stream, seen.clone()));
                }
            });
        }
    });
    (address, fingerprint, reports)
}

fn empty() -> BoxBody<Bytes, std::io::Error> {
    Empty::new().map_err(|never| match never {}).boxed()
}

/// One HTTP connection of a stand-in Core.
async fn serve(stream: connect::Stream, seen: mpsc::UnboundedSender<Seen>) {
    let service = service_fn(move |mut request: Request<Incoming>| {
        let seen = seen.clone();
        async move {
            seen.send((request.uri().to_string(), request.headers().clone()))
                .unwrap();
            if request
                .headers()
                .get(AUTHORIZATION)
                .is_some_and(|bearer| *bearer == format!("Bearer {ENDED}"))
            {
                return Ok(Response::builder()
                    .status(StatusCode::UNAUTHORIZED)
                    .body(empty())
                    .unwrap());
            }
            if request.uri().path().starts_with("/files/") {
                let first = Ok(Frame::data(Bytes::from_static(b"half")));
                let broken = futures::stream::iter([first]).chain(
                    futures::stream::once(async {
                        // hyper sends what it has only once the body makes it wait.
                        tokio::task::yield_now().await;
                        Err(std::io::Error::other("the Core went away"))
                    }),
                );
                return Ok(Response::builder()
                    .header(CONTENT_DISPOSITION, "attachment")
                    .body(BodyExt::boxed(StreamBody::new(broken)))
                    .unwrap());
            }
            let upgraded = hyper::upgrade::on(&mut request);
            tokio::spawn(async move {
                let mut socket = TokioIo::new(upgraded.await.unwrap());
                let mut buffer = [0; 4];
                socket.read_exact(&mut buffer).await.unwrap();
                socket.write_all(&buffer).await.unwrap();
            });
            Ok::<_, Infallible>(
                Response::builder()
                    .status(StatusCode::SWITCHING_PROTOCOLS)
                    .header(CONNECTION, "upgrade")
                    .header(UPGRADE, shared::RPC_PROTOCOL)
                    .body(empty())
                    .unwrap(),
            )
        }
    });
    let _ = hyper::server::conn::http1::Builder::new()
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades()
        .await;
}

/// Connects `cores` to the Core at `address` as "account", holding `token` there.
async fn connect_to(
    cores: &Cores,
    address: &str,
    fingerprint: &str,
    token: Option<&str>,
) -> CoreRoute {
    let key = Key {
        account: "account".into(),
        core_id: address.into(),
    };
    cores.sessions.cache(&key, token);
    cores
        .connect(ConnectCore {
            core_id: key.core_id,
            account: key.account,
            fingerprint: fingerprint.into(),
            address: address.into(),
            introduced: None,
        })
        .await
        .unwrap()
}

/// A Core on another network lets a device in only for a while after the backend introduces it,
/// so the RPC socket rides the connection the App already holds.
#[tokio::test]
async fn an_rpc_socket_carries_the_session_on_the_held_connection() {
    let (address, fingerprint, mut reports) = core_admitting(1).await;
    let cores = Cores::new();
    let route =
        connect_to(&cores, &address, &fingerprint, Some("core-session")).await;
    assert_eq!(route.reached, Some(Reached::Local));

    let mut socket =
        cores.open_rpc(&format!("account/{address}")).await.unwrap();
    let (path, headers) = reports.recv().await.unwrap();
    assert_eq!(path, "/rpc");
    assert_eq!(headers[AUTHORIZATION], "Bearer core-session");
    assert_eq!(headers[UPGRADE], shared::RPC_PROTOCOL);
    socket.write_all(b"ping").await.unwrap();
    let mut echoed = [0; 4];
    socket.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"ping");
}

#[tokio::test]
async fn without_a_session_no_socket_opens() {
    let (address, fingerprint, mut reports) = core_admitting(1).await;
    let cores = Cores::new();
    connect_to(&cores, &address, &fingerprint, None).await;
    assert!(cores.open_rpc(&format!("account/{address}")).await.is_err());
    assert!(reports.try_recv().is_err());
}

/// A session the Core ended is forgotten, so the WebView's sign-in check finds none and signs in
/// with a new ticket.
#[tokio::test]
async fn a_session_the_core_refuses_is_forgotten() {
    let (address, fingerprint, _reports) = core_admitting(1).await;
    let cores = Cores::new();
    connect_to(&cores, &address, &fingerprint, Some(ENDED)).await;
    let key = Key {
        account: "account".into(),
        core_id: address.clone(),
    };
    assert!(cores.open_rpc(&format!("account/{address}")).await.is_err());
    assert_eq!(cores.sessions.token(&key).await, None);
}

#[tokio::test]
async fn connecting_again_reuses_the_tunnel() {
    let (address, fingerprint, _reports) = core_admitting(1).await;
    let cores = Cores::new();
    for _ in 0..2 {
        let route = connect_to(&cores, &address, &fingerprint, None).await;
        assert_eq!(route.reached, Some(Reached::Local));
    }
    assert_eq!(cores.tunnels.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_download_that_breaks_off_keeps_the_file_it_would_replace() {
    let (address, fingerprint, _reports) = core_admitting(1).await;
    let cores = Cores::new();
    connect_to(&cores, &address, &fingerprint, Some("core-session")).await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("world.zip");
    std::fs::write(&path, "an earlier download").unwrap();

    let result = cores
        .download(DownloadCoreFile {
            core_id: address,
            account: "account".into(),
            file: CoreFile::World {
                server_id: "server".into(),
            },
            path: path.to_string_lossy().into_owned(),
        })
        .await;
    assert!(
        matches!(
            result,
            Err(Failure::Fail(DownloadCoreFileError::CoreUnanswered(_)))
        ),
        "{result:?}"
    );
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "an earlier download"
    );
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}
