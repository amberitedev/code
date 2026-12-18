//! Copying a version from another Core, as a pull ticket asks. The store reaches only the Core
//! the backend named, at a public address, through its [`StoreClient`](crate::client::StoreClient):
//! TLS pinned to that Core's certificate, no proxy and no redirect, so it cannot be turned into a
//! general downloader.

use connect::{CoreAddress, ip};
use shared::Hash;
use tokio_util::io::StreamReader;
use tracing::info;

use crate::{
    PullFailed, PullSource, Refusal, Store, StoreHost, invalid,
    objects::{self, ListExt, WriteError},
};

fn failed(description: impl std::fmt::Display) -> Refusal {
    Refusal::PullFailed(PullFailed {
        message: format!("Could not copy from the other Core: {description}"),
    })
}

/// Copy `root` from `source`. True when the version is now stored here whole.
pub(crate) async fn pull(
    store: &Store,
    root: &Hash,
    source: &PullSource,
) -> Result<bool, Refusal> {
    let ticket = &source.ticket;
    let host = &source.core;
    let core = StoreHost {
        id: host.id.clone(),
        // Its public address when it has one.
        address: address(
            host.public_address.as_deref().unwrap_or(&host.address),
            store.allow_private_sources,
        )?,
        public_address: None,
        cert_fingerprint: host.cert_fingerprint.clone(),
    };
    let list = store
        .client
        .version_list(&core, ticket, *root)
        .await
        .map_err(failed)?;
    let missing = store.begin(root, list.clone(), None).await?;
    info!(%root, objects = missing.len(), "pulling a version");
    for hash in missing {
        let size = list.size_of(&hash).expect("missing objects are listed");
        let body = store
            .client
            .object(&core, ticket, *root, hash, 0)
            .await
            .map_err(failed)?;
        objects::write_object(
            &store.layout,
            &hash,
            size,
            StreamReader::new(body),
        )
        .await
        .map_err(|error| match error {
            WriteError::Mismatch(description) => failed(description),
            WriteError::Io(error) => failed(error),
        })?;
    }
    Ok(store.finish(root).await?.is_empty())
}

/// `https://ip:port`, refused unless the IP is public or `allow_private` is set.
pub(crate) fn address(
    address: &str,
    allow_private: bool,
) -> Result<String, Refusal> {
    let address = CoreAddress::parse(address).map_err(|_| {
        invalid("The source Core's address must be https://ip:port.")
    })?;
    if !allow_private && !ip::is_public(address.socket().ip()) {
        return Err(invalid("The source Core's address is not public."));
    }
    Ok(address.to_string())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use rsfx::{
        http::{HttpServer, rustls},
        http_api::ClientError,
    };
    use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use tokio_rustls::TlsAcceptor;

    use super::*;
    use crate::{
        objects::{ObjectExt, list_of},
        server::tests::{Fixture, bearer, done, fixture},
        store_api::{PullVersionError, PullVersionHeaders, PullVersionParams},
        tickets::test_support::ticket,
    };

    #[test]
    fn only_public_https_addresses_are_sources() {
        assert!(
            address("https://203.0.113.1:16662", false).is_err(),
            "documentation range"
        );
        assert!(address("https://8.8.8.8:16662", false).is_ok());
        for refused in [
            "https://127.0.0.1:16662",
            "https://192.168.1.2:16662",
            "https://169.254.1.1:16662",
            "https://[::1]:16662",
            "https://example.com:16662",
            "http://8.8.8.8:16662",
        ] {
            assert!(address(refused, false).is_err(), "{refused}");
        }
        assert!(address("https://127.0.0.1:16662", true).is_ok());
    }

    /// `source` served over TLS on localhost with a self-signed certificate, as a Core serves
    /// it. Returns its address and certificate fingerprint.
    async fn serve(source: &Fixture) -> (String, String) {
        let made =
            rcgen::generate_simple_self_signed(vec!["amberite-core".into()])
                .unwrap();
        let fingerprint = hex::encode(Sha256::digest(made.cert.der()));
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![made.cert.der().clone()],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
                made.signing_key.serialize_der(),
            )),
        )
        .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("https://{}", listener.local_addr().unwrap());
        let app = source.app.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (acceptor, app) = (acceptor.clone(), app.clone());
                tokio::spawn(async move {
                    if let Ok(stream) = acceptor.accept(stream).await {
                        HttpServer::serve_connection(stream, app).await;
                    }
                });
            }
        });
        (address, fingerprint)
    }

    #[tokio::test]
    async fn a_pull_copies_from_the_pinned_source_only() {
        let source = fixture("source", 1 << 30, 1 << 30).await;
        let list = list_of(&[b"one", b"two"]);
        assert_eq!(
            source.upload(&list, &[b"one", b"two"], 100).await.unwrap(),
            done()
        );
        let root = list.root();
        let (address, fingerprint) = serve(&source).await;
        let fetch = source.ticket("fetch", &root, json!({}));
        // The replica trusts the same backend as the source.
        let replica = fixture("core", 1 << 30, 1 << 30).await;
        replica.store.keys.set(&source.signer.public_keys()).await;
        let pull = |fingerprint: &str| {
            let ticket = ticket(
                &source.signer,
                "pull",
                json!("core"),
                &root.to_string(),
                crate::now(),
                json!({ "source": {
                    "core": { "id": "source", "address": address, "publicAddress": null, "certFingerprint": fingerprint },
                    "ticket": fetch,
                } }),
            );
            replica.client.pull_version(
                PullVersionParams { root: root.into() },
                PullVersionHeaders {
                    authorization: bearer(&ticket),
                    x_forwarded_for: None,
                },
            )
        };

        assert!(matches!(
            pull(&"0".repeat(64)).await,
            Err(ClientError::Failure(PullVersionError::PullFailed(_)))
        ));
        assert!(!replica.store.is_stored(&root));

        assert!(pull(&fingerprint).await.unwrap().complete);
        assert!(replica.store.is_stored(&root));
        for entry in &list.objects {
            assert!(replica.store.layout.object(&entry.parsed()).exists());
        }
    }
}
