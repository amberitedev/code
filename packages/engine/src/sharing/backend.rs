//! The backend's client. Every call is an Effect RPC of `@amberite/contracts/backend`, one POST to
//! `{base}/rpc` each; only sockets and the ticket keys stay plain HTTP (`Paths`).

use std::time::Duration;

use rsfx::rpc::{
    Headers, Member, Rpc, RpcClient, RpcError, RpcSerialization, Unary,
};

use crate::{BackendError, BackendRpcs, Paths};

/// The backend as one caller: its URL, and the session or Core key every call sends. Cheap to
/// clone: clones share one connection pool.
#[derive(Clone)]
pub struct Backend {
    client: RpcClient<BackendRpcs>,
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
        let url = format!("{base}{}", Paths.rpc);
        let client =
            RpcClient::http_with_headers(&url, RpcSerialization::Json, headers)
                .map_err(|error| {
                    BackendCallError::Unreachable(error.to_string())
                })?;
        Ok(Self {
            client,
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
        // A contract type refuses to serialize what its schema rejects. The client does the same,
        // but reports it as a defect, as Effect's does, so it is caught here first.
        serde_json::to_value(&payload)
            .map_err(|error| BackendCallError::Invalid(error.to_string()))?;
        let call = self.client.call(payload);
        let result = match self.timeout {
            Some(timeout) => {
                rsfx::clock::timeout(timeout, call).await.map_err(|_| {
                    BackendCallError::Unreachable(
                        "it did not answer in time".into(),
                    )
                })?
            }
            None => call.await,
        };
        result.map_err(|error| match error {
            RpcError::Failure(error) => refused(&error),
            RpcError::Defect(defect) => {
                BackendCallError::Defect(defect.to_string())
            }
            RpcError::Interrupted => {
                BackendCallError::Unreachable("the call was interrupted".into())
            }
            RpcError::Client(error) => {
                BackendCallError::Unreachable(error.to_string())
            }
        })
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

    use rsfx::http::http::{Method, Request, Response, StatusCode};
    use rsfx::http::{Body, HttpRouter, HttpServer};
    use rsfx::rpc::{
        Failure, Rpc, RpcContext, RpcGroup, RpcMiddleware, RpcSerialization,
        RpcServer, RpcServerBuilder, Unary,
    };
    use serde_json::Value;

    use super::{BackendError, Paths};

    /// What each RPC answers, in turn, and every call it got.
    #[derive(Clone, Default)]
    pub struct FakeBackend {
        answers: Arc<Mutex<HashMap<&'static str, VecDeque<Answer>>>>,
        calls: Arc<Mutex<Vec<Call>>>,
    }

    type Answer = Result<Value, BackendError>;

    /// One call: the RPC's tag, its payload as JSON, and its `authorization` header.
    #[derive(Clone, Debug, PartialEq)]
    pub struct Call {
        pub tag: &'static str,
        pub payload: Value,
        pub authorization: Option<String>,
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

        /// Serves `server` on a free local port, and answers the backend's URL. Its friends socket
        /// refuses every session.
        pub async fn serve(server: RpcServer) -> String {
            let router = HttpRouter::new()
                .add(
                    Method::POST,
                    Paths.rpc,
                    server.http_handler(RpcSerialization::Json),
                )
                .and_then(|router| {
                    router.add(
                        Method::GET,
                        Paths.friends,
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
