use std::{
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use tokio::sync::OnceCell;

use crate::{
    Connection, DialError, Endpoint, Identity, Offer, PeerId, Protocol,
};

/// A program's endpoints for dialing, each bound on first use. The one for other computers is
/// apart because Windows asks about a program the first time it binds beyond loopback, and a
/// program that only reaches this computer never needs to.
pub struct Dialer {
    identity: Identity,
    protocol: Protocol,
    loopback: OnceCell<Endpoint>,
    wide: OnceCell<Endpoint>,
}

impl Dialer {
    pub fn new(identity: Identity, protocol: Protocol) -> Self {
        Self {
            identity,
            protocol,
            loopback: OnceCell::new(),
            wide: OnceCell::new(),
        }
    }

    async fn endpoint(&self, loopback: bool) -> io::Result<&Endpoint> {
        let (cell, ip) = if loopback {
            (&self.loopback, Ipv4Addr::LOCALHOST)
        } else {
            (&self.wide, Ipv4Addr::UNSPECIFIED)
        };
        cell.get_or_try_init(|| async {
            Endpoint::dialer(
                (ip, 0).into(),
                self.identity.clone(),
                self.protocol,
            )
        })
        .await
    }

    /// This program as someone introduces it to a listener on another computer.
    pub async fn offer(&self) -> io::Result<Offer> {
        let endpoint = self.endpoint(false).await?;
        Ok(Offer {
            id: endpoint.id(),
            candidates: endpoint.candidates(&[]).await,
        })
    }

    /// [`Endpoint::dial`], from the endpoint that reaches `candidates`.
    pub async fn dial(
        &self,
        peer: PeerId,
        candidates: &[SocketAddr],
        within: Duration,
    ) -> Result<Connection, DialError> {
        if candidates.is_empty() {
            return Err(DialError::NoPath);
        }
        // Loopback candidates come alone: only a program on this computer has one. The loopback
        // endpoint is IPv4; the other also takes IPv6.
        let loopback = candidates
            .iter()
            .all(|to| matches!(to.ip(), IpAddr::V4(ip) if ip.is_loopback()));
        self.endpoint(loopback)
            .await
            .map_err(|error| DialError::Bind(Arc::new(error)))?
            .dial(peer, candidates, within)
            .await
    }
}
