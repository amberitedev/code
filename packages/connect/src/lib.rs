//! Direct connections between two programs with no port forwarded, and what goes with them:
//! which addresses are public, and TLS pinned to a certificate.
//!
//! Two programs behind home routers cannot simply connect: each router drops packets it did not
//! ask for. So someone both can reach tells each where the other might be (an introduction), and
//! they send toward each other at once. Each router then takes the other side's packets for
//! answers to its own, and lets them in. Every byte after that goes directly between the two;
//! nothing is ever relayed. Two routers that give every destination another port cannot be
//! connected this way, and [`Endpoint::dial`] then fails with [`DialError::NoPath`].
//!
//! - A program is known by its certificate ([`PeerId`]), never by an address. The connection is
//!   QUIC with TLS 1.3 both ways: the dialer accepts only the certificate it was told, and the
//!   listener learns the dialer's id from the one it shows.
//! - A listener is invisible to anyone it was not introduced to: its socket drops their packets
//!   before QUIC sees them (`socket`). This computer's own networks are the exception a host
//!   may allow ([`Gate`]).
//! - A connection carries a stream per request, of the one [`Protocol`] both sides speak.
//!
//! The host carries the introduction, which this crate only asks for: a dialer's [`Introducer`]
//! says where the other side is, and [`Endpoint::follow`] takes a listener's [`Introduction`]s.
//! [`Connections`] puts a dialer's side together.
//!
//! A program that does have ports to open can ask for that with the feature `forwarding`: `forward`
//! keeps the home router forwarding the ports a host wants, over `router`, `firewall` opens this
//! computer's own, and `diagnosis` says which known case a port that nobody reaches is in.

mod connections;
#[cfg(feature = "forwarding")]
pub mod diagnosis;
mod dialer;
mod endpoint;
mod error;
#[cfg(feature = "forwarding")]
pub mod firewall;
#[cfg(feature = "forwarding")]
pub mod forward;
mod introduce;
pub mod ip;
#[cfg(feature = "forwarding")]
pub mod public_ip;
#[cfg(feature = "forwarding")]
pub mod router;
mod socket;
pub mod stun;
pub mod tls;

pub use connections::{Connections, Keep, Lease, LeasedStream};
pub use dialer::Dialer;
pub use endpoint::{
    Connection, Endpoint, Incoming, MAX_CANDIDATES, Protocol, Stream,
    is_own_address, on_own_network,
};
pub use error::{DialError, IntroduceError};
pub use introduce::{Answer, Introducer, Introduction, Offer};
pub use socket::Gate;
pub use tls::{Identity, PeerId};

#[cfg(test)]
mod tests;
