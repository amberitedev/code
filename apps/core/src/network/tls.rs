//! The certificate the Core makes itself, and HTTPS with it for the store.
//!
//! There is no domain and no certificate authority. Everyone learns the certificate's SHA-256
//! fingerprint through the backend and trusts only that. The App reaches the API over Connect
//! (see `connect`) and the CLI over the local socket (see `access::local`), so this listener
//! answers only `/store/` to other computers: the pool's Apps and Cores still fetch over HTTPS.
//! This computer gets every route, which the dev fixtures use. There is no plain HTTP listener.

use std::{net::IpAddr, path::Path, sync::Arc, time::Duration};

use axum::{
    Extension, Router,
    extract::Request,
    http::{
        StatusCode,
        header::{HOST, ORIGIN},
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use color_eyre::eyre::{Result, WrapErr, eyre};
use rustls::{
    ServerConfig,
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
};
use sha2::{Digest, Sha256};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
};
use tokio_rustls::TlsAcceptor;
use tracing::{debug, warn};

use crate::{access::Peer, daemon::paths::Paths, util::write_private};

/// How long a new connection may take to finish the TLS handshake.
pub(super) const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Open connections at once, on this listener and on Connect each.
pub(super) const MAX_CONNECTIONS: usize = 256;

/// This Core's certificate: self-signed, made once on first start and never renewed.
pub struct Identity {
    config: Arc<ServerConfig>,
    /// SHA-256 of the certificate, lowercase hex. This is what the App pins.
    pub fingerprint: String,
    /// The same certificate, for Connect.
    pub connect: connect::Identity,
}

impl Identity {
    /// Load the certificate from `db/`, making it when there is none. A first start that was cut
    /// short can leave half of it, which is made again while nobody trusts it. Once this Core is
    /// `paired`, every App pins it, so anything wrong with it is an error, never a new identity.
    pub fn load_or_create(paths: &Paths, paired: bool) -> Result<Self> {
        let (cert, key) = (paths.tls_cert(), paths.tls_key());
        let found = match (read(&cert)?, read(&key)?) {
            (Some(cert), Some(key)) => Self::new(cert, key),
            (None, None) => return Self::make(paths),
            (Some(_), None) => Err(half_identity(&key)),
            (None, Some(_)) => Err(half_identity(&cert)),
        };
        match found {
            Err(error) if !paired => {
                warn!(%error, "making the Core certificate again");
                Self::make(paths)
            }
            found => found,
        }
    }

    fn make(paths: &Paths) -> Result<Self> {
        let made = rcgen::generate_simple_self_signed(vec![
            engine::CORE_PROTOCOL.server_name.to_string(),
        ])
        .wrap_err("could not make the Core certificate")?;
        let cert = made.cert.der().to_vec();
        let key = made.signing_key.serialize_der();
        for (path, contents) in
            [(paths.tls_key(), &key), (paths.tls_cert(), &cert)]
        {
            write_private(&path, contents, |_| Ok(())).wrap_err_with(|| {
                format!("could not write {}", path.display())
            })?;
        }
        Self::new(cert, key)
    }

    fn new(cert: Vec<u8>, key: Vec<u8>) -> Result<Self> {
        let fingerprint = hex::encode(Sha256::digest(&cert));
        let connect = connect::Identity::new(cert.clone(), key.clone());
        let config = ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|error| eyre!("TLS setup failed: {error}"))?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(cert)],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key)),
        )
        .map_err(|error| {
            eyre!("the stored Core certificate is unusable: {error}")
        })?;
        Ok(Self {
            config: Arc::new(config),
            fingerprint,
            connect,
        })
    }
}

/// The file's contents, or `None` when it does not exist.
fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error)
            .wrap_err_with(|| format!("could not read {}", path.display())),
    }
}

fn half_identity(missing: &Path) -> color_eyre::Report {
    eyre!(
        "{} is missing but the rest of Core's TLS identity is there. Restore it from a backup; \
         making a new identity would break every App that trusts this Core",
        missing.display()
    )
}

/// Serve `router` over HTTPS on `listener` until the process ends.
pub async fn serve(listener: TcpListener, router: Router, identity: &Identity) {
    let acceptor = TlsAcceptor::from(Arc::clone(&identity.config));
    let router = router.layer(middleware::from_fn(guard));
    let open = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let permit = Arc::clone(&open)
            .acquire_owned()
            .await
            .expect("never closed");
        let Ok((stream, peer)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let acceptor = acceptor.clone();
        let router = router.clone().layer(Extension(Peer(peer.ip())));
        tokio::spawn(async move {
            if let Err(error) = connection(stream, acceptor, router).await {
                debug!(%peer, %error, "connection closed");
            }
            drop(permit);
        });
    }
}

/// Refuse what only a browser or a DNS rebinding attack sends: an `Origin` header, or a `Host`
/// that is a name instead of this Core's address. Another computer gets the store and nothing
/// else.
async fn guard(request: Request, next: Next) -> Response {
    let here = request
        .extensions()
        .get::<Peer>()
        .is_none_or(|Peer(ip)| ip.to_canonical().is_loopback());
    if !here && !request.uri().path().starts_with("/store/") {
        return refuse(StatusCode::NOT_FOUND, "Not found.");
    }
    if request.headers().contains_key(ORIGIN) {
        return refuse(StatusCode::FORBIDDEN, "Browsers cannot call a Core.");
    }
    let host = request
        .headers()
        .get(HOST)
        .and_then(|host| host.to_str().ok())
        .or_else(|| request.uri().host());
    if !host.is_some_and(host_allowed) {
        return refuse(
            StatusCode::BAD_REQUEST,
            "Reach this Core by its IP address.",
        );
    }
    next.run(request).await
}

fn refuse(status: StatusCode, reason: &'static str) -> Response {
    (status, reason).into_response()
}

/// An IP address or `localhost`, with or without a port.
fn host_allowed(host: &str) -> bool {
    let name = match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or_default(),
        None => host.rsplit_once(':').map_or(host, |(name, _)| name),
    };
    name.eq_ignore_ascii_case("localhost") || name.parse::<IpAddr>().is_ok()
}

async fn connection(
    stream: TcpStream,
    acceptor: TlsAcceptor,
    router: Router,
) -> Result<()> {
    let stream =
        tokio::time::timeout(HANDSHAKE_TIMEOUT, acceptor.accept(stream))
            .await??;
    crate::api::serve_connection(stream, router).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_are_allowed_hosts() {
        for host in [
            "192.168.1.2:16662",
            "203.0.113.5",
            "[::1]:16662",
            "localhost:1",
        ] {
            assert!(host_allowed(host), "{host}");
        }
        for host in [
            "evil.example:16662",
            "evil.example",
            "192.168.1.2.sslip.io",
            "",
        ] {
            assert!(!host_allowed(host), "{host}");
        }
    }

    #[tokio::test]
    async fn browsers_and_names_are_refused() {
        use axum::{body::Body, routing::get};
        use tower::ServiceExt;

        let router = Router::new()
            .route("/", get(|| async { "ok" }))
            .route("/store/{*rest}", get(|| async { "ok" }))
            .layer(middleware::from_fn(guard));
        let from = |peer: &str, path: &str| {
            let request = Request::builder()
                .uri(path)
                .header("host", "192.168.1.2:16662")
                .extension(Peer(peer.parse().unwrap()))
                .body(Body::empty())
                .unwrap();
            let router = router.clone();
            async move { router.oneshot(request).await.unwrap().status().as_u16() }
        };
        // Another computer reaches the store over HTTPS and nothing else; the API is on Connect.
        assert_eq!(from("203.0.113.5", "/").await, 404);
        assert_eq!(from("192.168.1.9", "/").await, 404);
        assert_eq!(from("203.0.113.5", "/store/v1/objects").await, 200);
        assert_eq!(from("127.0.0.1", "/").await, 200);
        assert_eq!(from("::ffff:127.0.0.1", "/").await, 200);

        let status = |headers: &[(&str, &str)]| {
            let mut request = Request::builder().uri("/");
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            let router = router.clone();
            async move {
                router
                    .oneshot(request.body(Body::empty()).unwrap())
                    .await
                    .unwrap()
                    .status()
                    .as_u16()
            }
        };
        assert_eq!(status(&[("host", "192.168.1.2:16662")]).await, 200);
        assert_eq!(status(&[("host", "evil.example")]).await, 400);
        assert_eq!(
            status(&[
                ("host", "192.168.1.2"),
                ("origin", "https://evil.example")
            ])
            .await,
            403
        );
    }

    fn paths() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        std::fs::create_dir_all(paths.tls_cert().parent().unwrap()).unwrap();
        (dir, paths)
    }

    #[test]
    fn the_identity_is_made_once_and_kept() {
        let (_dir, paths) = paths();
        let first = Identity::load_or_create(&paths, false).unwrap();
        for paired in [false, true] {
            let again = Identity::load_or_create(&paths, paired).unwrap();
            assert_eq!(first.fingerprint, again.fingerprint);
        }
    }

    /// What a cut-off first start or a power cut leaves: a file missing, empty, or from another pair.
    #[test]
    fn a_broken_identity_is_made_again_only_while_nobody_trusts_it() {
        let (_other, other) = paths();
        Identity::load_or_create(&other, false).unwrap();
        let another = std::fs::read(other.tls_cert()).unwrap();
        for file in [Paths::tls_cert, Paths::tls_key] {
            for left in [None, Some(&b""[..]), Some(another.as_slice())] {
                let (_dir, paths) = paths();
                Identity::load_or_create(&paths, false).unwrap();
                std::fs::remove_file(file(&paths)).unwrap();
                if let Some(left) = left {
                    std::fs::write(file(&paths), left).unwrap();
                }
                let before = [paths.tls_cert(), paths.tls_key()]
                    .map(|path| std::fs::read(path).ok());
                assert!(Identity::load_or_create(&paths, true).is_err());
                let after = [paths.tls_cert(), paths.tls_key()]
                    .map(|path| std::fs::read(path).ok());
                assert_eq!(before, after);

                let made = Identity::load_or_create(&paths, false).unwrap();
                let kept = Identity::load_or_create(&paths, true).unwrap();
                assert_eq!(made.fingerprint, kept.fingerprint);
            }
        }
    }
}
