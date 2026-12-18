//! The Rust caller of any [`Endpoint`]. [`request`] and [`response`] build and read a call for any
//! HTTP transport, such as a hyper connection on a local socket or a stream to a Core.

use std::fmt::Write;

use bytes::Bytes;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{ApiError, Auth, Empty, Endpoint, Json, Method, Raw};

#[derive(Debug, thiserror::Error)]
pub enum CallError {
    #[error("{} (HTTP {status})", error.description)]
    Api { status: u16, error: ApiError },
    #[error("the response (HTTP {status}) could not be read: {source}")]
    Decode {
        status: u16,
        source: serde_json::Error,
    },
    /// A path segment would be empty, `.` or `..`, which would send the call to another route.
    #[error("`{value}` is not a valid `{name}` for {path}")]
    Params {
        path: &'static str,
        name: String,
        value: String,
    },
    /// The transport could not deliver the call or read its answer.
    #[error("{0}")]
    Transport(String),
}

/// An [`ApiError`] is a code and a short description; a longer error body is refused unread.
const MAX_ERROR_BYTES: usize = 64 * 1024;

/// A request body sent whole, which any transport can carry.
pub trait Encode {
    type Input;
    /// Its content type, when it has a body, and its bytes.
    fn encode(input: Self::Input) -> (Option<String>, Bytes);
}

/// A response body read whole.
pub trait Reply {
    type Output;
    fn decode(
        status: u16,
        content_type: Option<&str>,
        bytes: Bytes,
    ) -> Result<Self::Output, CallError>;
}

/// A call to `E` for any HTTP transport: its method, `base` and the path and query, the bearer
/// when `E` sends one, and the body. The transport adds what it needs, such as `Host`.
pub fn request<E: Endpoint>(
    base: &str,
    params: &E::Params,
    query: &E::Query,
    body: <E::Body as Encode>::Input,
    bearer: Option<&str>,
) -> Result<http::Request<Bytes>, CallError>
where
    E::Body: Encode,
{
    let mut request = http::Request::builder()
        .method(method::<E>())
        .uri(target::<E>(base, params, query)?);
    if let Some(bearer) = bearer.filter(|_| E::AUTH != Auth::None) {
        request = request
            .header(http::header::AUTHORIZATION, format!("Bearer {bearer}"));
    }
    let (content_type, bytes) = E::Body::encode(body);
    if let Some(content_type) = content_type {
        request = request.header(http::header::CONTENT_TYPE, content_type);
    }
    Ok(request.body(bytes).expect("an Endpoint's request is valid"))
}

/// `E`'s answer, read from a response's status, content type and body.
pub fn response<E: Endpoint>(
    status: u16,
    content_type: Option<&str>,
    bytes: Bytes,
) -> Result<<E::Response as Reply>::Output, CallError>
where
    E::Response: Reply,
{
    if !(200..300).contains(&status) {
        return Err(failure(status, &bytes));
    }
    E::Response::decode(status, content_type, bytes)
}

/// An answer that is not a success, as its [`ApiError`].
fn failure(status: u16, bytes: &[u8]) -> CallError {
    if bytes.len() > MAX_ERROR_BYTES {
        return CallError::Decode {
            status,
            source: serde::de::Error::custom("the body is too long"),
        };
    }
    match serde_json::from_slice(bytes) {
        Ok(error) => CallError::Api { status, error },
        Err(source) => CallError::Decode { status, source },
    }
}

fn method<E: Endpoint>() -> http::Method {
    match E::METHOD {
        Method::Get => http::Method::GET,
        Method::Post => http::Method::POST,
        Method::Put => http::Method::PUT,
        Method::Patch => http::Method::PATCH,
        Method::Delete => http::Method::DELETE,
    }
}

/// [`url`] with the query, leaving out its absent fields.
fn target<E: Endpoint>(
    base: &str,
    params: &E::Params,
    query: &E::Query,
) -> Result<String, CallError> {
    let url = url::<E>(base, params)?;
    let query = serde_urlencoded::to_string(query)
        .expect("an Endpoint's query is flat");
    Ok(if query.is_empty() {
        url
    } else {
        format!("{url}?{query}")
    })
}

/// `base` and the Endpoint's path with each `{name}` (or `{*name}`, which may hold slashes) filled
/// from the matching field of `params`, percent-encoded.
pub fn url<E: Endpoint>(
    base: &str,
    params: &E::Params,
) -> Result<String, CallError> {
    let params = serde_json::to_value(params)
        .expect("an Endpoint's params serialize to JSON");
    let mut url = base.trim_end_matches('/').to_owned();
    for segment in E::PATH.split('/').skip(1) {
        url.push('/');
        let Some(name) =
            segment.strip_prefix('{').and_then(|s| s.strip_suffix('}'))
        else {
            url.push_str(segment);
            continue;
        };
        let (name, keep_slashes) = match name.strip_prefix('*') {
            Some(name) => (name, true),
            None => (name, false),
        };
        let value = match &params[name] {
            Value::String(value) => value.clone(),
            Value::Number(value) => value.to_string(),
            other => panic!("{} has no value for `{name}`: {other}", E::PATH),
        };
        // URL parsers resolve dot segments, even percent-encoded ones.
        let dot = |piece: &str| matches!(piece, "" | "." | "..");
        let invalid = if keep_slashes {
            value.split('/').any(dot)
        } else {
            dot(&value)
        };
        if invalid {
            return Err(CallError::Params {
                path: E::PATH,
                name: name.to_owned(),
                value,
            });
        }
        for byte in value.bytes() {
            if byte.is_ascii_alphanumeric()
                || b"-._~".contains(&byte)
                || (keep_slashes && byte == b'/')
            {
                url.push(byte as char);
            } else {
                let _ = write!(url, "%{byte:02X}");
            }
        }
    }
    Ok(url)
}

impl<T: Serialize> Encode for Json<T> {
    type Input = Self;

    fn encode(input: Self) -> (Option<String>, Bytes) {
        let bytes = serde_json::to_vec(&input.0)
            .expect("an Endpoint's body serializes to JSON");
        (Some("application/json".into()), bytes.into())
    }
}

impl Encode for Empty {
    type Input = Self;

    fn encode(_: Self) -> (Option<String>, Bytes) {
        (None, Bytes::new())
    }
}

impl Encode for Raw {
    type Input = Self;

    fn encode(input: Self) -> (Option<String>, Bytes) {
        (Some(input.content_type), input.bytes)
    }
}

impl<T: DeserializeOwned> Reply for Json<T> {
    type Output = T;

    fn decode(
        status: u16,
        _: Option<&str>,
        bytes: Bytes,
    ) -> Result<T, CallError> {
        serde_json::from_slice(&bytes)
            .map_err(|source| CallError::Decode { status, source })
    }
}

impl Reply for Empty {
    type Output = ();

    fn decode(_: u16, _: Option<&str>, _: Bytes) -> Result<(), CallError> {
        Ok(())
    }
}

impl Reply for Raw {
    type Output = Raw;

    fn decode(
        _: u16,
        content_type: Option<&str>,
        bytes: Bytes,
    ) -> Result<Raw, CallError> {
        Ok(Raw {
            content_type: content_type
                .unwrap_or("application/octet-stream")
                .to_owned(),
            bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde::{Deserialize, Serialize};

    use super::{CallError, MAX_ERROR_BYTES, url};
    use crate::{Auth, Empty, Endpoint, ErrorCode, Json, Method};

    #[derive(Serialize, Deserialize)]
    struct File {
        id: String,
        path: String,
    }

    struct ReadFile;

    impl Endpoint for ReadFile {
        const METHOD: Method = Method::Get;
        const PATH: &'static str = "/v1/instances/{id}/files/{*path}";
        const AUTH: Auth = Auth::Session;
        type Params = File;
        type Query = ();
        type Body = Empty;
        type Response = Json<String>;
    }

    fn file(id: &str, path: &str) -> File {
        File {
            id: id.into(),
            path: path.into(),
        }
    }

    #[test]
    fn a_param_cannot_leave_its_route() {
        assert_eq!(
            url::<ReadFile>("", &file("a", "config/x.json")).unwrap(),
            "/v1/instances/a/files/config/x.json"
        );
        for (id, path) in
            [("..", "x"), ("", "x"), ("a", "config/../.."), ("a", "./x")]
        {
            assert!(matches!(
                url::<ReadFile>("", &file(id, path)),
                Err(CallError::Params { .. })
            ));
        }
    }

    #[derive(Serialize, Deserialize)]
    struct Ticket {
        ticket: String,
    }

    struct ReadWithTicket;

    impl Endpoint for ReadWithTicket {
        const METHOD: Method = Method::Get;
        const PATH: &'static str = "/v1/read";
        const AUTH: Auth = Auth::None;
        type Params = ();
        type Query = Ticket;
        type Body = Empty;
        type Response = Json<String>;
    }

    #[test]
    fn a_call_is_built_and_read_without_a_transport() {
        let request = super::request::<ReadFile>(
            "https://core",
            &file("a b", "x.json"),
            &(),
            Empty,
            Some("token"),
        )
        .unwrap();
        assert_eq!(request.method(), http::Method::GET);
        assert_eq!(
            request.uri(),
            "https://core/v1/instances/a%20b/files/x.json"
        );
        assert_eq!(request.headers()["authorization"], "Bearer token");

        let query = Ticket {
            ticket: "a&b".into(),
        };
        let request = super::request::<ReadWithTicket>(
            "",
            &(),
            &query,
            Empty,
            Some("token"),
        )
        .unwrap();
        assert_eq!(request.uri(), "/v1/read?ticket=a%26b");
        assert!(request.headers().get("authorization").is_none());

        let answer = super::response::<ReadFile>(200, None, "\"text\"".into());
        assert_eq!(answer.unwrap(), "text");
        let refused = super::response::<ReadFile>(
            404,
            None,
            r#"{"error":"not_found","description":"Gone."}"#.into(),
        );
        assert!(matches!(
            refused,
            Err(CallError::Api { status: 404, error }) if error.error == ErrorCode::NotFound
        ));
    }

    #[test]
    fn error_bodies_are_read_up_to_their_cap() {
        let unknown = super::response::<ReadFile>(
            404,
            None,
            r#"{"error":"from_the_future","description":"Gone."}"#.into(),
        );
        assert!(matches!(
            unknown,
            Err(CallError::Api { status: 404, error }) if error.error == ErrorCode::Unknown
        ));
        let not_json =
            super::response::<ReadFile>(502, None, "Bad Gateway".into());
        assert!(matches!(
            not_json,
            Err(CallError::Decode { status: 502, .. })
        ));
        let long = format!(
            "{{\"error\":\"not_found\",\"description\":\"Gone.\"}}{}",
            " ".repeat(MAX_ERROR_BYTES)
        );
        let long = super::response::<ReadFile>(404, None, long.into());
        assert!(matches!(long, Err(CallError::Decode { status: 404, .. })));
    }
}
