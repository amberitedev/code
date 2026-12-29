use std::{io, sync::Arc};

use quinn::{ConnectionError, TransportErrorCode};

use crate::tls::WRONG_CERTIFICATE;

/// Why a program could not be connected to.
#[derive(Debug, Clone, thiserror::Error)]
pub enum DialError {
    /// Nothing answered in time: there is no direct path, or the other side is off.
    #[error("no address answered")]
    NoPath,
    /// Another program answered: it holds a certificate other than the one asked for.
    #[error("another program answered")]
    WrongPeer,
    /// The other side is there and turned this one away, as when it is full. One that turns away
    /// whoever it was not introduced to does so after the handshake, by closing the connection.
    #[error("the other side refused the connection")]
    Refused,
    /// The other side answered and the two could not agree on a connection.
    #[error("the handshake failed: {0}")]
    Handshake(String),
    #[error("could not open a socket: {0}")]
    Bind(#[source] Arc<io::Error>),
    /// Whoever owns the connections closed them all.
    #[error("the connections are closed")]
    Closed,
    #[error(transparent)]
    Introduce(#[from] IntroduceError),
}

/// Why nobody said where a program is.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum IntroduceError {
    /// Nobody has introduced the two.
    #[error("not introduced to the other side")]
    NotIntroduced,
    #[error("the introduction failed: {0}")]
    Failed(String),
}

impl DialError {
    /// Of two addresses' failures, the one that says more: any answer over silence.
    pub(crate) fn or(self, other: Self) -> Self {
        let says = |error: &Self| match error {
            Self::WrongPeer => 3,
            Self::Refused => 2,
            Self::Handshake(_) => 1,
            _ => 0,
        };
        if says(&other) > says(&self) {
            other
        } else {
            self
        }
    }
}

impl From<ConnectionError> for DialError {
    fn from(error: ConnectionError) -> Self {
        let wrong_certificate =
            TransportErrorCode::crypto(WRONG_CERTIFICATE.into());
        match error {
            ConnectionError::TransportError(problem)
                if problem.code == wrong_certificate =>
            {
                Self::WrongPeer
            }
            ConnectionError::ConnectionClosed(close)
                if close.error_code
                    == TransportErrorCode::CONNECTION_REFUSED =>
            {
                Self::Refused
            }
            ConnectionError::ApplicationClosed(_) => Self::Refused,
            ConnectionError::VersionMismatch
            | ConnectionError::TransportError(_)
            | ConnectionError::ConnectionClosed(_) => {
                Self::Handshake(error.to_string())
            }
            ConnectionError::Reset
            | ConnectionError::TimedOut
            | ConnectionError::LocallyClosed
            | ConnectionError::CidsExhausted => Self::NoPath,
        }
    }
}
