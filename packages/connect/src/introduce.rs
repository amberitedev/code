//! How two programs learn where the other might be. This crate says what each side needs and
//! never how it travels: that is the host's, as a backend both sides talk to.

use std::{future::Future, net::SocketAddr, time::Duration};

use futures::channel::oneshot;

use crate::{IntroduceError, PeerId};

/// A program, and where it might be reached.
#[derive(Debug, Clone)]
pub struct Offer {
    pub id: PeerId,
    pub candidates: Vec<SocketAddr>,
}

/// Where the program to dial might be, and how long it may take to answer there.
#[derive(Debug, Clone)]
pub struct Answer {
    pub candidates: Vec<SocketAddr>,
    pub within: Duration,
}

/// A dialer's way to be introduced: tells the other side about this one (its [`Dialer`] makes the
/// [`Offer`]), and answers with where it says it is.
///
/// [`Dialer`]: crate::Dialer
pub trait Introducer: Send + Sync + 'static {
    fn introduce(
        &self,
        to: PeerId,
    ) -> impl Future<Output = Result<Answer, IntroduceError>> + Send;
}

/// Someone who wants to connect to a listener ([`Endpoint::follow`](crate::Endpoint::follow)
/// takes a stream of these).
pub struct Introduction {
    pub dialer: Offer,
    /// Takes where the listener might be reached, for the dialer.
    pub answer: oneshot::Sender<Vec<SocketAddr>>,
}
