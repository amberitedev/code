//! The store's routes (`StoreApi`), which the Core forwards from its own port. Each takes a ticket.

use std::{
    io::{self, SeekFrom},
    net::{IpAddr, Ipv4Addr},
    sync::Arc,
};

use futures::StreamExt;
use rsfx::{
    http::RemoteAddress,
    http_api::{
        Body, ByteStream, HttpApiBuilder, HttpApp, Json, ServerRequest,
        WithHeaders,
    },
};
use shared::Hash;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::{ReaderStream, StreamReader};
use tracing::warn;

use crate::{
    EgressSpent, FetchTicket, MAX_VERSION_LIST_BYTES, PullTicket,
    PulledVersion, RangeNotSatisfiable, Refusal, Sha256, Store, StoreApi,
    StoreBusy, StoreFailed, StoreTicket, UploadStatus, VersionList, invalid,
    io_error, not_held, now,
    objects::{self, ListExt, WriteError},
    pull,
    store_api::{
        GetObject, GetObjectError, GetObjectSuccessHeaders, ListVersion,
        ListVersionError, MissingObjects, MissingObjectsError, PullVersion,
        PullVersionError, UploadVersion, UploadVersionError,
    },
    tar,
    tickets::{self, Ticket},
};

/// Each route's errors are a part of [`Refusal`]; one it cannot carry is the store's own failure.
macro_rules! route_errors {
    ($($error:ident { $($variant:ident),* })*) => {$(
        impl From<Refusal> for $error {
            fn from(refusal: Refusal) -> Self {
                match refusal {
                    $(Refusal::$variant(error) => error.into(),)*
                    #[allow(unreachable_patterns)]
                    other => {
                        warn!(?other, "a route refused with an error it does not declare");
                        StoreFailed {}.into()
                    }
                }
            }
        }
    )*};
}

route_errors! {
    ListVersionError { TicketRefused, StoreBusy, NotHeld, StoreFailed }
    UploadVersionError { TicketRefused, InvalidUpload, StoreFull, UploadAbandoned, StoreFailed }
    MissingObjectsError { TicketRefused, StoreFailed }
    GetObjectError { TicketRefused, StoreBusy, EgressSpent, NotHeld, RangeNotSatisfiable, StoreFailed }
    PullVersionError { TicketRefused, InvalidUpload, StoreFull, UploadAbandoned, PullFailed, StoreFailed }
}

/// The store's routes.
pub(crate) fn app(store: Arc<Store>) -> HttpApp {
    let (list, upload, have, object) = (
        Arc::clone(&store),
        Arc::clone(&store),
        Arc::clone(&store),
        Arc::clone(&store),
    );
    HttpApiBuilder::new(StoreApi::api())
        .handle(ListVersion, move |request: ServerRequest<ListVersion>| {
            let store = Arc::clone(&list);
            async move { Ok(Json(list_version(&store, request).await?)) }
        })
        .handle(
            UploadVersion,
            move |request: ServerRequest<UploadVersion>| {
                let store = Arc::clone(&upload);
                async move { Ok(Json(upload_version(&store, request).await?)) }
            },
        )
        .handle(
            MissingObjects,
            move |request: ServerRequest<MissingObjects>| {
                let store = Arc::clone(&have);
                async move { Ok(Json(missing_objects(&store, request).await?)) }
            },
        )
        .handle(GetObject, move |request: ServerRequest<GetObject>| {
            let store = Arc::clone(&object);
            async move { Ok(get_object(store, request).await?) }
        })
        .handle(PullVersion, move |request: ServerRequest<PullVersion>| {
            let store = Arc::clone(&store);
            async move { Ok(Json(pull_version(&store, request).await?)) }
        })
        // Every buffered payload is a version list or smaller; uploads stream with their own cap.
        .max_body_size(MAX_VERSION_LIST_BYTES as u64)
        .build()
        .expect("every route has a handler")
}

/// A hash the route's schema already checked.
fn hash(hash: &Sha256) -> Hash {
    Hash::try_from(hash).expect("the route's schema checks its hashes")
}

impl Store {
    async fn ticket<T: Ticket>(
        &self,
        authorization: Option<&str>,
        root: &Hash,
    ) -> Result<T, Refusal> {
        tickets::verify(&self.keys, authorization, &self.core_id, root, now())
            .await
            .map_err(Refusal::TicketRefused)
    }

    /// The fetch ticket for `root`. Only a refused ticket counts against its address's rate, so
    /// members fetching with a valid one are never slowed; the egress cap and fetch slots bound
    /// what a valid ticket can take. Core forwards with `X-Forwarded-For` set to its caller;
    /// anything else reaching this port is local.
    async fn fetch_ticket(
        &self,
        authorization: Option<&str>,
        forwarded_for: Option<&str>,
        remote: Option<&RemoteAddress>,
        root: &Hash,
    ) -> Result<FetchTicket, Refusal> {
        let address = forwarded_for
            .and_then(|value| value.split(',').next())
            .and_then(|value| value.trim().parse::<IpAddr>().ok())
            .or_else(|| remote.map(|remote| remote.0.ip()))
            .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
        if self.limits.limited(address) {
            return Err(Refusal::StoreBusy(StoreBusy {
                message:
                    "Too many refused requests from this address. Wait a minute."
                        .into(),
            }));
        }
        self.ticket(authorization, root)
            .await
            .inspect_err(|_| self.limits.refused(address))
    }
}

async fn missing_objects(
    store: &Store,
    request: ServerRequest<MissingObjects>,
) -> Result<UploadStatus, Refusal> {
    let root = hash(&request.params.root);
    let authorization = request.headers.authorization.as_deref();
    store.ticket::<StoreTicket>(authorization, &root).await?;
    let Json(payload) = request.payload;
    let mut missing = Vec::new();
    for object in payload.objects {
        if !tokio::fs::try_exists(store.layout.object(&hash(&object)))
            .await
            .map_err(io_error)?
        {
            missing.push(object);
        }
    }
    Ok(UploadStatus {
        missing,
        complete: store.keep(&root),
        confirmed: None,
    })
}

fn bad_tar(error: io::Error) -> Refusal {
    if error.kind() == io::ErrorKind::InvalidData {
        invalid(error.to_string())
    } else {
        invalid(format!("The upload is not a whole tar ({error})."))
    }
}

fn wire(hashes: Vec<Hash>) -> Vec<Sha256> {
    hashes.into_iter().map(Into::into).collect()
}

async fn upload_version(
    store: &Store,
    request: ServerRequest<UploadVersion>,
) -> Result<UploadStatus, Refusal> {
    let root = hash(&request.params.root);
    let authorization = request.headers.authorization.as_deref();
    let claims: StoreTicket = store.ticket(authorization, &root).await?;
    if store.keep(&root) {
        return Ok(UploadStatus {
            complete: true,
            confirmed: None,
            missing: Vec::new(),
        });
    }
    let mut tar = tar::Reader::new(StreamReader::new(crate::client::chunks(
        request.payload.0,
    )));
    let first = tar.next().await.map_err(bad_tar)?;
    let first = first
        .filter(|entry| entry.name == "version.json")
        .ok_or_else(|| invalid("The upload must start with version.json."))?;
    if first.size > MAX_VERSION_LIST_BYTES as u64 {
        return Err(invalid("version.json is too large."));
    }
    let mut json = Vec::new();
    tar.body().read_to_end(&mut json).await.map_err(bad_tar)?;
    let list = objects::read_list(&json)
        .ok_or_else(|| invalid("version.json is unreadable."))?;
    store.begin(&root, list.clone(), Some(claims.bytes)).await?;
    while let Some(entry) = tar.next().await.map_err(bad_tar)? {
        let hash = Hash::parse(&entry.name).ok_or_else(|| {
            invalid("Every entry after version.json is named by its hash.")
        })?;
        let size = list.size_of(&hash).ok_or_else(|| {
            invalid("The upload holds an object its version does not list.")
        })?;
        if entry.size != size {
            return Err(invalid(
                "An object is not the size its version lists.",
            ));
        }
        if objects::holds(&store.layout, &hash, size)
            .await
            .map_err(io_error)?
        {
            continue;
        }
        objects::write_object(&store.layout, &hash, size, tar.body())
            .await
            .map_err(|error| match error {
                WriteError::Mismatch(message) => invalid(message),
                WriteError::Io(error) => io_error(error),
            })?;
    }
    let missing = store.finish(&root).await?;
    Ok(UploadStatus {
        complete: missing.is_empty(),
        confirmed: None,
        missing: wire(missing),
    })
}

async fn list_version(
    store: &Store,
    request: ServerRequest<ListVersion>,
) -> Result<VersionList, Refusal> {
    let root = hash(&request.params.root);
    store
        .fetch_ticket(
            request.headers.authorization.as_deref(),
            request.headers.x_forwarded_for.as_deref(),
            request.parts.extensions.get(),
            &root,
        )
        .await?;
    let list = store
        .index()
        .servable(&root)
        .ok_or_else(|| not_held("This Core does not hold that version."))?;
    Ok(list.as_ref().clone())
}

/// The first and last byte a `Range` of `bytes=<first>-[<last>]` names in `size` bytes, or why
/// it names none. The route's schema checks the spelling.
fn range(range: &str, size: u64) -> Result<(u64, u64), RangeNotSatisfiable> {
    let unsatisfiable = RangeNotSatisfiable { size };
    let (first, last) = range
        .trim_start_matches("bytes=")
        .split_once('-')
        .ok_or(unsatisfiable.clone())?;
    let first: u64 = first.parse().map_err(|_| unsatisfiable.clone())?;
    let last = match last {
        "" => size.saturating_sub(1),
        last => last
            .parse::<u64>()
            .map_err(|_| unsatisfiable.clone())?
            .min(size.saturating_sub(1)),
    };
    if first >= size || last < first {
        return Err(unsatisfiable);
    }
    Ok((first, last))
}

async fn get_object(
    store: Arc<Store>,
    request: ServerRequest<GetObject>,
) -> Result<WithHeaders<ByteStream<206>, GetObjectSuccessHeaders>, Refusal> {
    let root = hash(&request.params.root);
    let object = hash(&request.params.object);
    store
        .fetch_ticket(
            request.headers.authorization.as_deref(),
            request.headers.x_forwarded_for.as_deref(),
            request.parts.extensions.get(),
            &root,
        )
        .await?;
    let slot = store.limits.fetch_slot().ok_or_else(|| {
        Refusal::StoreBusy(StoreBusy {
            message: "This Core is serving as many downloads as it can. Try again shortly."
                .into(),
        })
    })?;
    let object_not_held = || not_held("That object is not in this version.");
    let list = store
        .index()
        .servable(&root)
        .ok_or_else(|| not_held("This Core does not hold that version."))?;
    list.size_of(&object).ok_or_else(object_not_held)?;
    if store.limits.egress_today() >= store.caps().egress_cap {
        return Err(Refusal::EgressSpent(EgressSpent {}));
    }
    let mut file =
        match tokio::fs::File::open(store.layout.object(&object)).await {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(object_not_held());
            }
            file => file.map_err(io_error)?,
        };
    let size = file.metadata().await.map_err(io_error)?.len();
    let (first, last) = range(&request.headers.range, size)
        .map_err(Refusal::RangeNotSatisfiable)?;
    file.seek(SeekFrom::Start(first)).await.map_err(io_error)?;
    let stream =
        ReaderStream::new(file.take(last - first + 1)).inspect(move |chunk| {
            // The slot is held for as long as the body streams.
            let _ = &slot;
            if let Ok(bytes) = chunk {
                store.limits.spend(bytes.len() as u64);
            }
        });
    Ok(WithHeaders {
        body: ByteStream(Body::stream(stream)),
        headers: GetObjectSuccessHeaders {
            content_range: format!("bytes {first}-{last}/{size}"),
        },
    })
}

async fn pull_version(
    store: &Store,
    request: ServerRequest<PullVersion>,
) -> Result<PulledVersion, Refusal> {
    let root = hash(&request.params.root);
    let authorization = request.headers.authorization.as_deref();
    let claims: PullTicket = store.ticket(authorization, &root).await?;
    if store.keep(&root) {
        return Ok(PulledVersion { complete: true });
    }
    let complete = pull::pull(store, &root, &claims.source).await?;
    Ok(PulledVersion { complete })
}

#[cfg(test)]
pub(crate) mod tests {
    use rsfx::{
        http::{Handler, HttpClient},
        http_api::{ClientError, HttpApiClient},
    };
    use serde_json::{Value, json};

    use super::*;
    use crate::{
        HeldVersion, TicketProblem, keys,
        keys::test_support::Signer,
        local::Caps,
        objects::{GRACE_S, Layout, ObjectExt, list_of},
        store_api::{
            Client, GetObjectHeaders, GetObjectParams, ListVersionHeaders,
            ListVersionParams, MissingObjectsHeaders, MissingObjectsParams,
            MissingObjectsPayload, UploadVersionHeaders, UploadVersionParams,
        },
        tar::test_support::tar,
        tickets::test_support::ticket,
    };

    pub struct Fixture {
        pub core: String,
        pub dir: tempfile::TempDir,
        pub store: Arc<Store>,
        pub app: HttpApp,
        /// Calls `app` in memory.
        pub client: Client,
        pub signer: Signer,
    }

    /// A store for Core `core` with these caps, trusting a fresh signer.
    pub async fn fixture(core: &str, cap: u64, egress_cap: u64) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let signer = Signer::new("k1");
        let keys = keys::load_file(
            dir.path().join("keys.json"),
            HttpClient::new(),
            None,
        );
        keys.set(&signer.public_keys()).await;
        let store = Arc::new(
            Store::open(
                Layout::new(dir.path()),
                core.into(),
                keys,
                true,
                Caps { cap, egress_cap },
            )
            .unwrap(),
        );
        let app = app(Arc::clone(&store));
        let served = app.clone();
        let http = HttpClient::make(move |request| {
            let served = served.clone();
            async move { Ok(served.call(request).await) }
        });
        Fixture {
            core: core.into(),
            client: StoreApi::client(HttpApiClient::with_http_client(
                "http://store",
                http,
            )),
            app,
            dir,
            store,
            signer,
        }
    }

    pub fn bearer(ticket: &str) -> Option<String> {
        Some(format!("Bearer {ticket}"))
    }

    pub fn done() -> UploadStatus {
        UploadStatus {
            missing: Vec::new(),
            complete: true,
            confirmed: None,
        }
    }

    impl Fixture {
        pub fn ticket(&self, kind: &str, root: &Hash, extra: Value) -> String {
            ticket(
                &self.signer,
                kind,
                json!([self.core]),
                &root.to_string(),
                now(),
                extra,
            )
        }

        /// Upload the tar `body` as `root` with `ticket`.
        pub async fn upload_tar(
            &self,
            root: &Hash,
            ticket: &str,
            body: Vec<u8>,
        ) -> Result<UploadStatus, ClientError<UploadVersionError>> {
            self.client
                .upload_version(
                    UploadVersionParams {
                        root: (*root).into(),
                    },
                    UploadVersionHeaders {
                        authorization: bearer(ticket),
                        x_forwarded_for: None,
                    },
                    Body::full(body),
                )
                .await
        }

        /// Upload `objects` of `list` as its root with a ticket for `bytes`.
        pub async fn upload(
            &self,
            list: &VersionList,
            objects: &[&[u8]],
            bytes: u64,
        ) -> Result<UploadStatus, ClientError<UploadVersionError>> {
            let root = list.root();
            let json = serde_json::to_vec(list).unwrap();
            let names: Vec<String> = objects
                .iter()
                .map(|data| list_of(&[data]).objects[0].hash.0.clone())
                .collect();
            let mut entries: Vec<(&str, &[u8])> = vec![("version.json", &json)];
            entries.extend(
                names
                    .iter()
                    .map(String::as_str)
                    .zip(objects.iter().copied()),
            );
            let ticket = self.ticket("store", &root, json!({ "bytes": bytes }));
            self.upload_tar(&root, &ticket, tar(&entries, false)).await
        }

        pub async fn have(
            &self,
            list: &VersionList,
            ticket: &str,
        ) -> UploadStatus {
            self.client
                .missing_objects(
                    MissingObjectsParams {
                        root: list.root().into(),
                    },
                    MissingObjectsHeaders {
                        authorization: bearer(ticket),
                        x_forwarded_for: None,
                    },
                    MissingObjectsPayload {
                        objects: list
                            .objects
                            .iter()
                            .map(|entry| entry.hash.clone())
                            .collect(),
                    },
                )
                .await
                .unwrap()
        }

        pub async fn list(
            &self,
            root: &Hash,
            ticket: &str,
            forwarded_for: Option<&str>,
        ) -> Result<VersionList, ClientError<ListVersionError>> {
            self.client
                .list_version(
                    ListVersionParams {
                        root: (*root).into(),
                    },
                    ListVersionHeaders {
                        authorization: bearer(ticket),
                        x_forwarded_for: forwarded_for.map(str::to_owned),
                    },
                )
                .await
        }

        /// The bytes of `object` of `root` that `range` names, read whole, and their
        /// `Content-Range`.
        pub async fn object(
            &self,
            root: &Hash,
            object: &Hash,
            ticket: &str,
            range: &str,
        ) -> Result<(Vec<u8>, String), ClientError<GetObjectError>> {
            let WithHeaders { body, headers } = self
                .client
                .get_object(
                    GetObjectParams {
                        root: (*root).into(),
                        object: (*object).into(),
                    },
                    GetObjectHeaders {
                        authorization: bearer(ticket),
                        x_forwarded_for: None,
                        range: range.into(),
                    },
                )
                .await?;
            let bytes = body.bytes().await.map_err(ClientError::Transport)?;
            Ok((bytes.to_vec(), headers.content_range))
        }
    }

    async fn stored(f: &Fixture, objects: &[&[u8]]) -> VersionList {
        let list = list_of(objects);
        assert_eq!(f.upload(&list, objects, 1 << 20).await.unwrap(), done());
        list
    }

    #[tokio::test]
    async fn an_upload_resumes_and_completes() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let list = list_of(&[b"one", b"two", b"three"]);
        let root = list.root();
        let store_ticket = f.ticket("store", &root, json!({ "bytes": 100 }));
        let have = f.have(&list, &store_ticket).await;
        assert!(!have.complete);
        assert_eq!(have.missing.len(), 3);

        let first = f.upload(&list, &[b"one"], 100).await.unwrap();
        assert!(!first.complete);
        assert_eq!(first.missing.len(), 2);
        // The retry sends the rest, and something already there.
        let second = f
            .upload(&list, &[b"one", b"two", b"three"], 100)
            .await
            .unwrap();
        assert_eq!(second, done());
        assert!(f.dir.path().join(format!("versions/{root}.json")).exists());

        let fetch = f.ticket("fetch", &root, json!({}));
        assert_eq!(f.list(&root, &fetch, None).await.unwrap(), list);
        assert_eq!(f.have(&list, &store_ticket).await, done());
        let status = f.store.status().unwrap();
        assert_eq!(status.used, 11);
        assert_eq!(
            status.versions,
            [HeldVersion {
                root: root.into(),
                bytes: 11
            }]
        );
    }

    fn invalid_upload(
        result: Result<UploadStatus, ClientError<UploadVersionError>>,
    ) -> bool {
        matches!(
            result,
            Err(ClientError::Failure(UploadVersionError::InvalidUpload(_)))
        )
    }

    #[tokio::test]
    async fn wrong_bytes_and_wrong_lists_are_refused() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let list = list_of(&[b"one"]);
        let root = list.root();
        // An entry whose bytes do not match its name.
        let json = serde_json::to_vec(&list).unwrap();
        let name = list.objects[0].hash.0.clone();
        let ticket = f.ticket("store", &root, json!({ "bytes": 100 }));
        let body = tar(&[("version.json", &json), (&name, b"two")], true);
        assert!(invalid_upload(f.upload_tar(&root, &ticket, body).await));
        let folder = f.store.layout.object(&list.objects[0].parsed());
        assert!(!folder.exists());
        assert_eq!(
            std::fs::read_dir(folder.parent().unwrap()).unwrap().count(),
            0,
            "no part file is left"
        );
        // A list that does not hash to the ticket's root.
        let other = serde_json::to_vec(&list_of(&[b"two"])).unwrap();
        let body = tar(&[("version.json", &other)], false);
        assert!(invalid_upload(f.upload_tar(&root, &ticket, body).await));
        // version.json must come first.
        let body = tar(&[(&name, b"one"), ("version.json", &json)], false);
        assert!(invalid_upload(f.upload_tar(&root, &ticket, body).await));
        // Larger than the ticket's bytes.
        assert!(invalid_upload(f.upload(&list, &[b"one"], 2).await));
        // A list whose hash is not one.
        let bad = br#"{"objects":[{"hash":"nope","size":3}]}"#;
        let body = tar(&[("version.json", bad)], false);
        assert!(invalid_upload(f.upload_tar(&root, &ticket, body).await));
    }

    #[tokio::test]
    async fn a_payload_past_a_version_list_is_too_large() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let root = list_of(&[b"one"]).root();
        let request = rsfx::http::http::Request::post(format!(
            "http://store/store/versions/{root}/have"
        ))
        .header("content-type", "application/json")
        .header("content-length", MAX_VERSION_LIST_BYTES as u64 + 1)
        .body(Body::empty())
        .unwrap();
        let response = f.app.call(request).await;
        assert_eq!(response.status(), 413);
    }

    #[tokio::test]
    async fn an_upload_over_the_cap_is_full() {
        let f = fixture("core", 6, 1 << 30).await;
        f.upload(&list_of(&[b"one", b"two"]), &[], 100)
            .await
            .unwrap();
        assert!(matches!(
            f.upload(&list_of(&[b"three"]), &[], 100).await,
            Err(ClientError::Failure(UploadVersionError::StoreFull(_)))
        ));
    }

    #[tokio::test]
    async fn fetches_resume_and_check_their_tickets() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let list = stored(&f, &[b"hello world"]).await;
        let root = list.root();
        let object = list.objects[0].parsed();
        let fetch = f.ticket("fetch", &root, json!({}));
        let part =
            |range: &'static str| f.object(&root, &object, &fetch, range);
        assert_eq!(
            part("bytes=0-").await.unwrap(),
            (b"hello world".to_vec(), "bytes 0-10/11".into())
        );
        assert_eq!(
            part("bytes=6-").await.unwrap(),
            (b"world".to_vec(), "bytes 6-10/11".into())
        );
        assert_eq!(
            part("bytes=0-4").await.unwrap(),
            (b"hello".to_vec(), "bytes 0-4/11".into())
        );
        assert_eq!(
            part("bytes=6-99").await.unwrap(),
            (b"world".to_vec(), "bytes 6-10/11".into())
        );
        for unsatisfiable in ["bytes=11-", "bytes=4-2"] {
            assert!(matches!(
                part(unsatisfiable).await,
                Err(ClientError::Failure(GetObjectError::RangeNotSatisfiable(
                    RangeNotSatisfiable { size: 11 }
                )))
            ));
        }

        let problem = |result: Result<
            (Vec<u8>, String),
            ClientError<GetObjectError>,
        >| match result {
            Err(ClientError::Failure(GetObjectError::TicketRefused(
                refused,
            ))) => refused.problem,
            other => panic!("{other:?}"),
        };
        let store = f.ticket("store", &root, json!({ "bytes": 1 }));
        assert_eq!(
            problem(f.object(&root, &object, &store, "bytes=0-").await),
            TicketProblem::WrongKind
        );
        let old = ticket(
            &f.signer,
            "fetch",
            json!(["core"]),
            &root.to_string(),
            now() - 7200,
            json!({}),
        );
        assert_eq!(
            problem(f.object(&root, &object, &old, "bytes=0-").await),
            TicketProblem::Expired
        );
        let elsewhere = ticket(
            &f.signer,
            "fetch",
            json!(["other"]),
            &root.to_string(),
            now(),
            json!({}),
        );
        assert_eq!(
            problem(f.object(&root, &object, &elsewhere, "bytes=0-").await),
            TicketProblem::WrongCore
        );
        assert_eq!(
            problem(f.object(&root, &object, "nonsense", "bytes=0-").await),
            TicketProblem::Invalid
        );
        // An object of another version is not served under this one.
        let other = stored(&f, &[b"other"]).await;
        assert!(matches!(
            f.object(&root, &other.objects[0].parsed(), &fetch, "bytes=0-")
                .await,
            Err(ClientError::Failure(GetObjectError::NotHeld(_)))
        ));
    }

    #[tokio::test]
    async fn the_egress_cap_stops_fetches_for_the_day() {
        let f = fixture("core", 1 << 30, 10).await;
        let list = stored(&f, &[b"hello world"]).await;
        let root = list.root();
        let object = list.objects[0].parsed();
        let fetch = f.ticket("fetch", &root, json!({}));
        f.object(&root, &object, &fetch, "bytes=0-").await.unwrap();
        assert!(matches!(
            f.object(&root, &object, &fetch, "bytes=0-").await,
            Err(ClientError::Failure(GetObjectError::EgressSpent(_)))
        ));
        assert_eq!(f.store.status().unwrap().egress_today, 11);
        f.store.set_caps(Caps {
            cap: 1 << 30,
            egress_cap: 100,
        });
        f.object(&root, &object, &fetch, "bytes=0-").await.unwrap();
    }

    #[tokio::test]
    async fn an_object_already_here_counts_as_large_as_it_is() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        stored(&f, &[b"a large mod"]).await;
        let mut list = list_of(&[b"a large mod"]);
        list.objects[0].size = 1;
        let status = f.upload(&list, &[], 1).await.unwrap();
        assert!(!status.complete);
        assert!(f.upload(&list, &[b"a large mod"], 1).await.is_err());
        assert_eq!(f.store.status().unwrap().versions.len(), 1);
    }

    #[tokio::test]
    async fn a_dropped_version_serves_through_the_grace_then_goes() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let kept = stored(&f, &[b"shared", b"kept"]).await;
        let dropped = stored(&f, &[b"shared", b"gone"]).await;
        let root = dropped.root();
        let drop = || f.store.drop_versions(std::slice::from_ref(&root));
        f.store.index().came.clear();
        // A push that finds the version here counts on it, whatever was ordered before.
        let ticket = f.ticket("store", &root, json!({ "bytes": 1 }));
        assert!(f.have(&dropped, &ticket).await.complete);
        assert!(drop().unwrap().spared);
        assert_eq!(f.store.status().unwrap().versions.len(), 2);
        f.store.index().came.clear();
        assert!(!drop().unwrap().spared);
        assert_eq!(f.store.status().unwrap().versions.len(), 1);
        let gone = list_of(&[b"gone"]).objects[0].parsed();
        let fetch = f.ticket("fetch", &root, json!({}));
        assert!(
            f.object(&root, &gone, &fetch, "bytes=0-").await.is_ok(),
            "served within the grace"
        );

        let layout = f.store.layout.clone();
        // Within the grace, and as if the objects were written long ago.
        objects::collect_garbage(&layout, &f.store.index, now()).unwrap();
        assert!(layout.object(&gone).exists());
        let old =
            std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        for entry in kept.objects.iter().chain(&dropped.objects) {
            let file = std::fs::File::options()
                .write(true)
                .open(layout.object(&entry.parsed()))
                .unwrap();
            file.set_modified(old).unwrap();
        }
        objects::collect_garbage(&layout, &f.store.index, now() + GRACE_S)
            .unwrap();
        assert!(!layout.object(&gone).exists());
        for entry in &kept.objects {
            assert!(
                layout.object(&entry.parsed()).exists(),
                "a kept list's objects stay"
            );
        }
        assert!(matches!(
            f.object(&root, &gone, &fetch, "bytes=0-").await,
            Err(ClientError::Failure(GetObjectError::NotHeld(_)))
        ));
        assert_eq!(f.store.status().unwrap().used, 10);
    }

    #[tokio::test]
    async fn only_refused_requests_count_against_an_address() {
        let f = fixture("core", 1 << 30, 1 << 30).await;
        let list = stored(&f, &[b"x"]).await;
        let root = list.root();
        let fetch = f.ticket("fetch", &root, json!({}));
        let limit = crate::limits::REFUSALS_PER_MINUTE;
        for _ in 0..=limit {
            f.list(&root, &fetch, Some("203.0.113.9")).await.unwrap();
        }
        for _ in 0..limit {
            assert!(matches!(
                f.list(&root, "not a ticket", Some("203.0.113.10")).await,
                Err(ClientError::Failure(ListVersionError::TicketRefused(_)))
            ));
        }
        assert!(matches!(
            f.list(&root, &fetch, Some("203.0.113.10")).await,
            Err(ClientError::Failure(ListVersionError::StoreBusy(_)))
        ));
        f.list(&root, &fetch, Some("203.0.113.9")).await.unwrap();
    }
}
