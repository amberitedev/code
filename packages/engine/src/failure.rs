//! A call's failure: the typed error its contract declares, or a defect.

use std::fmt::Display;

use rsfx::rpc::Failure;
use rsfx::schema::Json;

/// The call's typed `error`.
pub(crate) fn fail<E: From<T>, T>(error: T) -> Failure<E> {
    Failure::Fail(error.into())
}

/// What went wrong underneath a typed error, for its `cause`.
pub(crate) fn cause(error: &impl Display) -> Json {
    Json(format!("{error:#}").into())
}

/// A failure the call has no typed error for.
pub(crate) fn die<E>(error: impl Display) -> Failure<E> {
    let message = error.to_string();
    tracing::warn!("{message}");
    Failure::die(message)
}

/// A failure no caller can act on, which the call does not declare.
pub(crate) fn defect<E>(error: impl Into<crate::Error>) -> Failure<E> {
    let error = error.into();
    tracing::warn!("{error:?}");
    Failure::die(format!("{error:#}"))
}
