//! The backend's client. Every call is an Effect RPC of `@amberite/contracts/backend`, one POST to
//! `{base}/rpc` each; only sockets and the ticket keys stay plain HTTP (`Paths`).

use std::sync::LazyLock;
use std::time::Duration;

use rsfx::http::http::{Request, Response, StatusCode, Uri};
use rsfx::http::{Body, Bytes, HttpClient};
use rsfx::rpc::{Headers, Member, Rpc, RpcError, Unary};
use rsfx::{Cause, Exit};
use serde_json::{Value, json};

use crate::{BackendError, BackendRpcs, Paths};

/// The content type of a call or an answer with bytes beside its JSON.
const ATTACHED: &str = "application/octet-stream";

/// One connection pool for the process, so a call seldom opens a connection.
static CLIENT: LazyLock<HttpClient> = LazyLock::new(HttpClient::new);

/// The backend as one caller: its URL, and the session or Core key every call sends. Cheap to
/// clone: clones share one connection pool.
#[derive(Clone)]
pub struct Backend {
    uri: Uri,
    headers: Headers,
    base: String,
    timeout: Option<Duration>,
}

/// Why a call to the backend failed.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum BackendCallError {
    /// The backend refused the call with one of its typed errors.
    #[error("{}", message(.0))]
    Refused(BackendError),
    /// The backend could not be reached, or did not answer in time.
    #[error("the backend could not be reached: {0}")]
    Unreachable(String),
    /// The backend crashed, or answered with something this client cannot read.
    #[error("the backend failed: {0}")]
    Defect(String),
    /// The payload breaks the contract, so the call was never sent. Sending it again fails the
    /// same way.
    #[error("the call breaks the backend's contract: {0}")]
    Invalid(String),
}

impl Backend {
    /// A client for the backend at `base`, calling as `bearer` (a session or a Core's key) when
    /// given, with `user_agent`, which the backend records on the sessions it signs in.
    pub fn new(
        base: &str,
        bearer: Option<&str>,
        user_agent: &str,
    ) -> Result<Self, BackendCallError> {
        let mut headers = Headers::new();
        headers.set("user-agent", user_agent);
        if let Some(bearer) = bearer {
            headers.set("authorization", format!("Bearer {bearer}"));
        }
        Self::with_headers(base, headers)
    }

    /// [`Backend::new`] with every header given, such as the dev runner's secret.
    pub fn with_headers(
        base: &str,
        headers: Headers,
    ) -> Result<Self, BackendCallError> {
        let base = base.trim_end_matches('/').to_owned();
        let uri = format!("{base}{}", Paths.rpc).parse().map_err(
            |error: rsfx::http::http::uri::InvalidUri| {
                BackendCallError::Unreachable(error.to_string())
            },
        )?;
        Ok(Self {
            uri,
            headers,
            base,
            timeout: None,
        })
    }

    /// Every call fails as [`BackendCallError::Unreachable`] once `timeout` passes.
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    /// The backend's URL, without a trailing slash, for its plain HTTP paths.
    pub fn base(&self) -> &str {
        &self.base
    }

    pub async fn call<R>(
        &self,
        payload: R,
    ) -> Result<R::Success, BackendCallError>
    where
        R: Rpc<Kind = Unary> + Member<BackendRpcs>,
    {
        Ok(self.exchange(payload, None).await?.0)
    }

    /// [`Backend::call`] with `attachment` beside it, for a call whose contract says so. Answers
    /// the bytes beside the answer too. rsfx's own client has nowhere to put either.
    pub async fn exchange<R>(
        &self,
        payload: R,
        attachment: Option<Vec<u8>>,
    ) -> Result<(R::Success, Option<Bytes>), BackendCallError>
    where
        R: Rpc<Kind = Unary> + Member<BackendRpcs>,
    {
        // A contract type refuses to serialize what its schema rejects.
        let payload = serde_json::to_value(&payload)
            .map_err(|error| BackendCallError::Invalid(error.to_string()))?;
        let sent = self.send(R::TAG, payload, attachment);
        let (answer, attachment) = match self.timeout {
            Some(timeout) => {
                rsfx::clock::timeout(timeout, sent).await.map_err(|_| {
                    BackendCallError::Unreachable(
                        "it did not answer in time".into(),
                    )
                })?
            }
            None => sent.await,
        }?;
        let defect = |problem: String| BackendCallError::Defect(problem);
        let exit: Exit<Value, Value> = match answer["_tag"].as_str() {
            Some("Exit") => serde_json::from_value(answer["exit"].clone())
                .map_err(|error| defect(error.to_string()))?,
            _ => return Err(defect(answer["defect"].to_string())),
        };
        match exit {
            Exit::Success { value } => {
                let success = R::decode_success(value)
                    .map_err(|error| defect(error.to_string()))?;
                Ok((success, attachment))
            }
            Exit::Failure { cause } => Err(failure::<R>(cause)),
        }
    }

    /// Posts one request, and answers its reply with the bytes beside it.
    async fn send(
        &self,
        tag: &str,
        payload: Value,
        attachment: Option<Vec<u8>>,
    ) -> Result<(Value, Option<Bytes>), BackendCallError> {
        let unreachable = |error: &dyn std::error::Error| -> BackendCallError {
            // hyper's error names only its kind; the reason, such as a refused certificate,
            // is below it.
            let mut message = error.to_string();
            let mut source = error.source();
            while let Some(cause) = source {
                message = format!("{message}: {cause}");
                source = cause.source();
            }
            BackendCallError::Unreachable(message)
        };
        let mut body = json!([{
            "_tag": "Request",
            "id": "0",
            "tag": tag,
            "payload": payload,
            "headers": [],
        }])
        .to_string()
        .into_bytes();
        let content_type = match attachment {
            Some(attachment) => {
                body.push(b'\n');
                body.extend(attachment);
                ATTACHED
            }
            None => "application/json",
        };
        let mut request =
            Request::post(&self.uri).header("content-type", content_type);
        for (name, value) in self.headers.iter() {
            request = request.header(name, value);
        }
        let request = request
            .body(Body::full(body))
            .map_err(|error| unreachable(&error))?;
        let response = CLIENT
            .execute(request)
            .await
            .map_err(|error| unreachable(&*error))?;
        let status = response.status();
        let attached = is_attached(&response);
        let body = response
            .into_body()
            .bytes()
            .await
            .map_err(|error| unreachable(&*error))?;
        let (answer, attachment) = split(&body, attached);
        match serde_json::from_slice::<Vec<Value>>(answer) {
            Ok(mut replies) if !replies.is_empty() => {
                Ok((replies.swap_remove(0), attachment))
            }
            _ if status == StatusCode::OK => Err(BackendCallError::Defect(
                "the backend's answer is not an RPC's".into(),
            )),
            _ => Err(BackendCallError::Unreachable(format!(
                "it answered {status}"
            ))),
        }
    }
}

fn is_attached<B>(message: &Response<B>) -> bool {
    message
        .headers()
        .get("content-type")
        .is_some_and(|kind| kind.as_bytes() == ATTACHED.as_bytes())
}

/// The JSON of `body`, and what follows its newline when it is `attached`.
fn split(body: &Bytes, attached: bool) -> (&[u8], Option<Bytes>) {
    let end = body.iter().position(|byte| *byte == b'\n');
    match end.filter(|_| attached) {
        Some(end) => (&body[..end], Some(body.slice(end + 1..))),
        None => (body, None),
    }
}

/// Why a call failed, by the most important reason of its cause.
fn failure<R: Member<BackendRpcs>>(cause: Cause<Value>) -> BackendCallError {
    match RpcError::from(cause) {
        RpcError::Failure(error) => match R::decode_failure(error) {
            Ok(error) => refused(&error),
            Err(error) => BackendCallError::Defect(error.to_string()),
        },
        RpcError::Defect(defect) => {
            BackendCallError::Defect(defect.to_string())
        }
        RpcError::Interrupted => {
            BackendCallError::Unreachable("the call was interrupted".into())
        }
        RpcError::Client(error) => {
            BackendCallError::Unreachable(error.to_string())
        }
    }
}

impl BackendCallError {
    /// The backend's typed error, when it refused the call.
    pub fn refused(&self) -> Option<&BackendError> {
        match self {
            Self::Refused(error) => Some(error),
            _ => None,
        }
    }
}

/// An RPC's own error as the union of every backend error. Each RPC's error is a subset of it, so
/// code matches one type whatever the backend adds to an RPC.
fn refused(error: &impl serde::Serialize) -> BackendCallError {
    let decoded = serde_json::to_value(error)
        .map_err(|error| error.to_string())
        .and_then(|value| {
            rsfx::schema::decode::<BackendError>(value)
                .map_err(|error| error.to_string())
        });
    match decoded {
        Ok(error) => BackendCallError::Refused(error),
        Err(problem) => BackendCallError::Defect(problem),
    }
}

/// The message every backend error carries.
fn message(error: &BackendError) -> String {
    serde_json::to_value(error)
        .ok()
        .and_then(|value| value.get("message")?.as_str().map(str::to_owned))
        .unwrap_or_else(|| format!("{error:?}"))
}

/// A local backend for tests. A server must handle every RPC of its group, so a test serves a
/// group of only the [`BackendRpcs`] RPCs it calls, declared with `rsfx::rpc::rpc_group!`, built
/// with [`FakeBackend::server`], and adds [`FakeBackend::handler`] for each.
#[cfg(any(test, feature = "testing"))]
pub mod fake {
    use std::collections::{HashMap, VecDeque};
    use std::future::{Ready, ready};
    use std::sync::{Arc, Mutex};

    use rsfx::http::http::{
        HeaderValue, Method, Request, Response, StatusCode,
    };
    use rsfx::http::{Body, Bytes, Handler, HttpRouter, HttpServer};
    use rsfx::rpc::{
        Failure, Rpc, RpcContext, RpcGroup, RpcMiddleware, RpcSerialization,
        RpcServer, RpcServerBuilder, Unary,
    };
    use serde_json::{Value, json};
    use shared::Hash;

    use super::{ATTACHED, BackendError, Paths, split};

    /// What each RPC answers, in turn, and every call it got.
    #[derive(Clone, Default)]
    pub struct FakeBackend {
        answers: Arc<Mutex<HashMap<&'static str, VecDeque<Answer>>>>,
        attachments: Arc<Mutex<HashMap<&'static str, VecDeque<Vec<u8>>>>>,
        calls: Arc<Mutex<Vec<Call>>>,
    }

    type Answer = Result<Value, BackendError>;

    /// One call: the RPC's tag, its payload as JSON, and its `authorization` header.
    #[derive(Clone, Debug, PartialEq)]
    pub struct Call {
        pub tag: &'static str,
        pub payload: Value,
        pub authorization: Option<String>,
        /// The bytes beside it.
        pub attachment: Option<Bytes>,
    }

    impl FakeBackend {
        /// The next call to `R` succeeds with `success`, given as its JSON.
        pub fn succeed<R: Rpc>(&self, success: Value) -> &Self {
            self.push(R::TAG, Ok(success))
        }

        /// The next call to `R` fails with `error`.
        pub fn fail<R: Rpc>(&self, error: BackendError) -> &Self {
            self.push(R::TAG, Err(error))
        }

        /// The next success of `R` goes with `attachment`.
        pub fn attach<R: Rpc>(&self, attachment: Vec<u8>) -> &Self {
            let mut attachments = self.attachments.lock().unwrap();
            attachments.entry(R::TAG).or_default().push_back(attachment);
            self
        }

        /// The next call to `R` answers a share of `me`'s whose latest version is `version`: a
        /// game version and loader, and no files.
        pub fn share<R: Rpc>(
            &self,
            version: i32,
            game_version: &str,
            loader: &str,
        ) -> &Self {
            let content = json!({
                "modrinthIds": [],
                "modpackId": null,
                "removedFiles": [],
                "gameVersion": game_version,
                "loader": loader,
                "loaderVersion": "",
            });
            self.share_of::<R>(true, version, content)
        }

        /// The same with the version's `VersionContent` given as its JSON, still uploading unless
        /// it is `ready`.
        pub fn share_of<R: Rpc>(
            &self,
            ready: bool,
            version: i32,
            content: Value,
        ) -> &Self {
            let manifest = json!({
                "content": content,
                "versionHash": Hash::version_root([]).to_string(),
                "externalFiles": [],
            });
            self.succeed::<R>(json!({
                "ownerId": "me",
                "name": "Friends",
                "icon": null,
                "iconConfig": null,
                "quarantine": false,
                "installedOnce": true,
                "joined": true,
                "linkedServer": null,
                "users": { "users": [], "tokens": 0, "links": [] },
                "latest": { "version": version, "ready": ready },
            }))
            .attach::<R>(manifest.to_string().into_bytes())
        }

        fn push(&self, tag: &'static str, answer: Answer) -> &Self {
            let mut answers = self.answers.lock().unwrap();
            answers.entry(tag).or_default().push_back(answer);
            self
        }

        fn next(&self, tag: &'static str) -> Option<Answer> {
            self.answers.lock().unwrap().get_mut(tag)?.pop_front()
        }

        pub fn calls(&self) -> Vec<Call> {
            self.calls.lock().unwrap().clone()
        }

        pub fn tags(&self) -> Vec<&'static str> {
            self.calls().into_iter().map(|call| call.tag).collect()
        }

        /// A server of `G` that records every call and fails those whose next answer is an error.
        pub fn server<G: RpcGroup>(&self) -> RpcServerBuilder<G> {
            RpcServer::builder::<G>().middleware(self.clone())
        }

        /// Answers `R` with its next success, or with `null` (the success of an RPC with none)
        /// once they run out.
        pub fn handler<R>(
            &self,
        ) -> impl Fn(
            R,
            RpcContext,
        ) -> Ready<Result<R::Success, Failure<R::Error>>>
        + Send
        + Sync
        + 'static
        where
            R: Rpc<Kind = Unary>,
        {
            let fake = self.clone();
            move |_, _| {
                let success = match fake.next(R::TAG) {
                    Some(Ok(success)) => success,
                    Some(Err(_)) => {
                        unreachable!("the middleware answers errors")
                    }
                    None => Value::Null,
                };
                ready(Ok(serde_json::from_value(success)
                    .expect("the answer is the RPC's success")))
            }
        }

        /// Serves `server` on a free local port, and answers the backend's URL. Its main socket
        /// refuses every session.
        pub async fn serve(&self, server: RpcServer) -> String {
            let router = HttpRouter::new()
                .add(Method::POST, Paths.rpc, self.attaching(server))
                .and_then(|router| {
                    router.add(
                        Method::GET,
                        Paths.main_socket,
                        |_: Request<Body>| async {
                            Response::builder()
                                .status(StatusCode::UNAUTHORIZED)
                                .body(Body::empty())
                                .expect("a valid answer")
                        },
                    )
                })
                .expect("a valid route");
            let http = HttpServer::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", http.local_addr().unwrap());
            tokio::spawn(http.serve(router));
            url
        }

        /// `server`, which takes and sends the bytes beside its calls' JSON.
        fn attaching(&self, server: RpcServer) -> impl Handler {
            let (server, fake) = (Arc::new(server), self.clone());
            move |request: Request<Body>| {
                let (server, fake) = (Arc::clone(&server), fake.clone());
                async move {
                    let rpc = server.http_handler(RpcSerialization::Json);
                    let (parts, body) = request.into_parts();
                    let body = body.bytes().await.unwrap();
                    let attached = parts
                        .headers
                        .get("content-type")
                        .is_some_and(|kind| kind == ATTACHED);
                    let (call, received) = split(&body, attached);
                    let call = Bytes::copy_from_slice(call);
                    let request =
                        Request::from_parts(parts, Body::full(call.clone()));
                    let response = rpc.call(request).await;
                    let call: Value = serde_json::from_slice(&call).unwrap();
                    let tag = call[0]["tag"].as_str().unwrap();
                    if received.is_some()
                        && let Some(call) = (fake.calls.lock().unwrap())
                            .iter_mut()
                            .rfind(|call| call.tag == tag)
                    {
                        call.attachment = received;
                    }
                    let (mut parts, body) = response.into_parts();
                    let mut body = body.bytes().await.unwrap().to_vec();
                    let success = serde_json::from_slice::<Value>(&body)
                        .is_ok_and(|answer| {
                            answer[0]["exit"]["_tag"] == "Success"
                        });
                    let sent = fake
                        .attachments
                        .lock()
                        .unwrap()
                        .get_mut(tag)
                        .filter(|_| success)
                        .and_then(VecDeque::pop_front);
                    if let Some(sent) = sent {
                        body.push(b'\n');
                        body.extend(sent);
                        parts.headers.insert(
                            "content-type",
                            HeaderValue::from_static(ATTACHED),
                        );
                    }
                    rsfx::http::http::Response::from_parts(
                        parts,
                        Body::full(body),
                    )
                }
            }
        }
    }

    // Errors answer from middleware rather than the handler: a middleware error such as
    // `CoreAuth`'s `CoreRemoved` is not one of the RPC's own.
    impl RpcMiddleware for FakeBackend {
        type Error = BackendError;

        async fn call(
            &self,
            context: &mut RpcContext,
        ) -> Result<(), BackendError> {
            self.calls.lock().unwrap().push(Call {
                tag: context.tag(),
                payload: context.payload().clone(),
                authorization: context
                    .headers()
                    .get("authorization")
                    .map(str::to_owned),
                attachment: None,
            });
            let mut answers = self.answers.lock().unwrap();
            let queue = answers.entry(context.tag()).or_default();
            match queue.front() {
                Some(Err(_)) => Err(queue.pop_front().unwrap().unwrap_err()),
                _ => Ok(()),
            }
        }
    }
}
