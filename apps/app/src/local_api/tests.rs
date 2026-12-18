use axum::{
    Router,
    body::{Body, to_bytes},
    http::{
        Request, StatusCode,
        header::{
            ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_TYPE, HOST, ORIGIN, UPGRADE,
            VARY,
        },
    },
    response::Response,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;

use super::{
    EngineHandle, LocalServer,
    guard::{APP_ORIGINS, Guard},
};
use crate::presence::Presence;

struct Local {
    router: Router,
    secret: String,
    host: String,
}

fn local() -> Local {
    local_with(EngineHandle::default())
}

fn local_with(engine: EngineHandle) -> Local {
    let server = LocalServer::bind(None, None, None).unwrap();
    Local {
        router: server.router(
            engine::Feeds::new(),
            engine,
            Arc::new(Presence::init().unwrap()),
        ),
        secret: server.secret.clone(),
        host: format!("127.0.0.1:{}", server.port()),
    }
}

impl Local {
    /// A request to `/health` with a correct secret and Host, plus `headers`.
    async fn health(&self, headers: &[(&str, &str)]) -> Response {
        let mut request = Request::get(format!("/{}/health", self.secret))
            .header(HOST, &self.host);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        self.send(request.body(Body::empty()).unwrap()).await
    }

    /// A GET from the App's origin to `path` under the secret, plus `headers`.
    fn get(&self, path: &str, headers: &[(&str, &str)]) -> Request<Body> {
        let mut request = Request::get(format!("/{}/{path}", self.secret))
            .header(HOST, &self.host)
            .header(ORIGIN, "tauri://localhost");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        request.body(Body::empty()).unwrap()
    }

    async fn send(&self, request: Request<Body>) -> Response {
        self.router.clone().oneshot(request).await.unwrap()
    }
}

#[tokio::test]
async fn a_request_without_the_secret_is_not_found() {
    let local = local();
    let request = Request::get("/health")
        .header(HOST, &local.host)
        .body(Body::empty())
        .unwrap();
    assert_eq!(local.send(request).await.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_foreign_host_is_misdirected() {
    let local = local();
    let request = Request::get(format!("/{}/health", local.secret))
        .header(HOST, "attacker.example:80")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        local.send(request).await.status(),
        StatusCode::MISDIRECTED_REQUEST
    );
}

#[tokio::test]
async fn a_same_origin_request_is_refused() {
    let response = local().health(&[("sec-fetch-site", "same-origin")]).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_foreign_origin_is_refused() {
    let response = local()
        .health(&[(ORIGIN.as_str(), "https://example.com")])
        .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

/// Above all the Core proxy's, which serves other people's content.
#[tokio::test]
async fn another_loopback_port_is_refused() {
    let local = local();
    let response = local
        .health(&[(ORIGIN.as_str(), "http://127.0.0.1:1")])
        .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_websocket_upgrade_without_an_origin_is_refused() {
    let response = local().health(&[(UPGRADE.as_str(), "websocket")]).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_app_origin_gets_cors_headers() {
    let local = local();
    let response = local
        .health(&[(ORIGIN.as_str(), "tauri://localhost")])
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        response.headers()[ACCESS_CONTROL_ALLOW_ORIGIN],
        "tauri://localhost"
    );
    assert_eq!(response.headers()[VARY], "Origin");

    let response = local.health(&[]).await;
    assert!(!response.headers().contains_key(ACCESS_CONTROL_ALLOW_ORIGIN));
    assert_eq!(response.headers()[VARY], "Origin");

    let preflight = Request::options(format!("/{}/health", local.secret))
        .header(HOST, &local.host)
        .header(ORIGIN, "http://tauri.localhost")
        .header("access-control-request-method", "GET")
        .body(Body::empty())
        .unwrap();
    let response = local.send(preflight).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        response.headers()[ACCESS_CONTROL_ALLOW_ORIGIN],
        "http://tauri.localhost"
    );
}

#[test]
fn the_dev_origins_are_the_vite_port_on_loopback_names() {
    let guard = Guard::new(
        "secret".into(),
        1,
        Some(&"http://localhost:1420".parse().unwrap()),
    );
    let rows = [
        ("http://localhost:1420", true),
        ("http://scenario-2.localhost:1420", true),
        ("http://127.0.0.1:1420", true),
        ("https://scenario-2.localhost:1420", false),
        ("http://localhost:1421", false),
        ("http://localhost.example.com:1420", false),
        ("null", false),
    ];
    for (origin, allowed) in
        APP_ORIGINS.map(|origin| (origin, true)).iter().chain(&rows)
    {
        assert_eq!(guard.allows(origin), *allowed, "{origin}");
    }
}

/// No engine exists in this test: health answers as soon as the listener is bound.
#[tokio::test]
async fn health_answers_from_bind() {
    let server = LocalServer::bind(None, None, None).unwrap();
    let request = format!(
        "GET /{}/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        server.secret,
        server.port()
    );
    let address = server.listener.local_addr().unwrap();
    let router = server.router(
        engine::Feeds::new(),
        EngineHandle::default(),
        Arc::new(Presence::init().unwrap()),
    );
    tokio::spawn(server.serve(router));

    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    assert!(response.starts_with("HTTP/1.1 204"), "{response}");
}

#[tokio::test]
async fn a_failed_start_answers_engine_unavailable() {
    let handle = EngineHandle::default();
    handle.set(Err(anyhow::anyhow!("the data folder is in use")));
    let local = local_with(handle);
    for path in ["app/ops"] {
        let request = Request::get(format!("/{}/{path}", local.secret))
            .header(HOST, &local.host)
            .header(ORIGIN, "tauri://localhost")
            .body(Body::empty())
            .unwrap();
        let response = local.send(request).await;
        assert_eq!(
            response.status(),
            StatusCode::SERVICE_UNAVAILABLE,
            "{path}"
        );
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({ "error": "engine_unavailable", "description": "the data folder is in use" })
        );
    }
}

/// The page offers to retry or cancel a directory move only when it reads the move's own code.
#[tokio::test]
async fn a_failed_directory_move_keeps_its_code() {
    let handle = EngineHandle::default();
    handle.set(Err(anyhow::Error::new(engine::ErrorKind::NotEnoughSpace {
        required: 1,
    })
    .context(engine::ErrorKind::DirectoryMoveFailed)));
    let local = local_with(handle);
    let response = local
        .send(local.get("app/ops", &[]))
        .await;
    assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["error"], "directory_move_no_space");
}
