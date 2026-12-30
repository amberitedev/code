//! Asking the home router to open ports, over PCP, NAT-PMP and UPnP.
//!
//! PCP and NAT-PMP are tried first because they are simpler and report clear errors; UPnP is the
//! most common and is tried last. Every mapping has a finite lease, so one that is never
//! removed (a crash) still goes away by itself. A [`Mapping`] is plain data that a host keeps
//! across restarts: a PCP router knows a mapping by the nonce it was made with, so only that nonce renews
//! or removes it.

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    num::NonZeroU16,
    time::Duration,
};

use crab_nat::{
    InternetProtocol, PortMappingOptions, PortMappingType, TimeoutConfig,
    natpmp, pcp,
};
use igd_next::{
    AddPortError, PortMappingProtocol, RemovePortError, SearchOptions,
    aio::Gateway,
    aio::tokio::{Tokio, search_gateway},
};
use serde::{Deserialize, Serialize};
use tokio::time::{error::Elapsed, timeout};

/// How long the router keeps a mapping without being asked again.
const LEASE_SECONDS: u32 = 3600;
/// PCP and NAT-PMP are UDP: about four seconds of retries before giving up.
const PMP_TIMEOUT: TimeoutConfig = TimeoutConfig {
    initial_timeout: Duration::from_millis(250),
    max_retries: 3,
    max_retry_timeout: None,
};
const UPNP_SEARCH_TIMEOUT: Duration = Duration::from_secs(3);
/// How long the router may take over one UPnP request, which has no limit of its own.
const UPNP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    Pcp,
    NatPmp,
    Upnp,
}

impl fmt::Display for Protocol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Pcp => "PCP",
            Self::NatPmp => "NAT-PMP",
            Self::Upnp => "UPnP",
        })
    }
}

/// A router that answered at least one forwarding protocol.
pub struct Router {
    local_ip: Ipv4Addr,
    /// Set when the gateway answered PCP or NAT-PMP.
    pmp: Option<(Ipv4Addr, Protocol)>,
    upnp: Option<Gateway<Tokio>>,
}

/// What a forwarded port carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Transport {
    Tcp,
    Udp,
}

impl Transport {
    fn pmp(self) -> InternetProtocol {
        match self {
            Self::Tcp => InternetProtocol::Tcp,
            Self::Udp => InternetProtocol::Udp,
        }
    }

    fn upnp(self) -> PortMappingProtocol {
        match self {
            Self::Tcp => PortMappingProtocol::TCP,
            Self::Udp => PortMappingProtocol::UDP,
        }
    }
}

/// One port the router agreed to forward to this machine, with what renewing or removing it
/// takes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mapping {
    pub internal: u16,
    pub external: u16,
    pub transport: Transport,
    via: Via,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "protocol", rename_all = "snake_case")]
enum Via {
    Pcp {
        gateway: Ipv4Addr,
        /// This machine, as the router saw it.
        client: IpAddr,
        nonce: pcp::Nonce,
        external_ip: IpAddr,
    },
    NatPmp {
        gateway: Ipv4Addr,
    },
    Upnp,
}

impl Mapping {
    fn granted(
        gateway: Ipv4Addr,
        internal: u16,
        transport: Transport,
        mapping: &crab_nat::PortMapping,
    ) -> Self {
        let via = match mapping.mapping_type() {
            PortMappingType::NatPmp => Via::NatPmp { gateway },
            PortMappingType::Pcp {
                client,
                nonce,
                external_ip,
            } => Via::Pcp {
                gateway,
                client,
                nonce,
                external_ip,
            },
        };
        Self {
            internal,
            external: mapping.external_port().get(),
            transport,
            via,
        }
    }

    /// Whether it is for `port` on this computer.
    pub fn is_for(&self, port: u16, transport: Transport) -> bool {
        self.internal == port && self.transport == transport
    }

    /// Whether only a router that was found can remove it. A UPnP mapping goes through the
    /// router's control endpoint; PCP and NAT-PMP ones carry their gateway.
    pub fn needs_router(&self) -> bool {
        self.via == Via::Upnp
    }

    /// What PCP and NAT-PMP are asked for: the same outside port, for another lease.
    fn options(&self) -> PortMappingOptions {
        PortMappingOptions {
            external_port: NonZeroU16::new(self.external),
            lifetime_seconds: Some(LEASE_SECONDS),
            timeout_config: Some(PMP_TIMEOUT),
        }
    }
}

/// Why the router does not forward a port.
#[derive(Debug, thiserror::Error)]
pub enum MapError {
    /// Its refusal, or the lack of an answer, by protocol.
    #[error("{0}")]
    Refused(String),
    #[error("the router no longer answers UPnP")]
    Gone,
    #[error("port 0 cannot be forwarded")]
    NoPort,
}

/// The gateway this machine sends internet traffic through, if it can be found.
pub fn default_gateway() -> Option<Ipv4Addr> {
    netdev::get_default_gateway().ok()?.ipv4.into_iter().next()
}

impl Router {
    /// Look for a router that speaks any forwarding protocol. `None` when nothing answers.
    pub async fn discover(local_ip: Ipv4Addr) -> Option<Self> {
        let pmp = async {
            let gateway = default_gateway()?;
            match natpmp::external_address(gateway.into(), Some(PMP_TIMEOUT))
                .await
            {
                Ok(_) => Some((gateway, Protocol::NatPmp)),
                // A PCP-only router answers a NAT-PMP question with "wrong version".
                Err(natpmp::Failure::UnsupportedVersion(_)) => {
                    Some((gateway, Protocol::Pcp))
                }
                Err(_) => None,
            }
        };
        let upnp = async {
            search_gateway(SearchOptions {
                bind_addr: SocketAddr::new(IpAddr::V4(local_ip), 0),
                timeout: Some(UPNP_SEARCH_TIMEOUT),
                ..Default::default()
            })
            .await
            .ok()
        };
        let (pmp, upnp) = tokio::join!(pmp, upnp);
        (pmp.is_some() || upnp.is_some()).then_some(Self {
            local_ip,
            pmp,
            upnp,
        })
    }

    /// Whether `mapping` was made through this router, so renewing it here is the way to keep
    /// it, rather than asking for a new one.
    pub fn serves(&self, mapping: &Mapping) -> bool {
        match mapping.via {
            Via::Pcp { gateway, .. } | Via::NatPmp { gateway } => {
                self.pmp.is_some_and(|(found, _)| found == gateway)
            }
            Via::Upnp => self.upnp.is_some(),
        }
    }

    /// The protocols this router answered, for display.
    pub fn protocols(&self) -> String {
        let mut names = Vec::new();
        if let Some((_, protocol)) = self.pmp {
            names.push(protocol.to_string());
        }
        if self.upnp.is_some() {
            names.push(Protocol::Upnp.to_string());
        }
        names.join(" and ")
    }

    /// The address the router has on its internet side. A private or shared address here means
    /// the router is not the last hop to the internet.
    pub async fn wan_ip(&self) -> Option<IpAddr> {
        if let Some((gateway, Protocol::NatPmp)) = self.pmp
            && let Ok(ip) =
                natpmp::external_address(gateway.into(), Some(PMP_TIMEOUT))
                    .await
        {
            return Some(IpAddr::V4(ip));
        }
        match &self.upnp {
            Some(upnp) => timeout(UPNP_TIMEOUT, upnp.get_external_ip())
                .await
                .ok()?
                .ok(),
            None => None,
        }
    }

    /// Ask for `port` to be forwarded to the same one on this machine, as `description` in the
    /// router's own list. PCP and NAT-PMP treat the outside port as a wish and may grant another;
    /// the granted one is in the result.
    pub async fn map(
        &self,
        port: u16,
        transport: Transport,
        description: &str,
    ) -> Result<Mapping, MapError> {
        let wish = NonZeroU16::new(port).ok_or(MapError::NoPort)?;
        let mut refusals = Vec::new();
        if let Some((gateway, protocol)) = self.pmp {
            match crab_nat::PortMapping::new(
                gateway.into(),
                IpAddr::V4(self.local_ip),
                transport.pmp(),
                wish,
                PortMappingOptions {
                    external_port: Some(wish),
                    lifetime_seconds: Some(LEASE_SECONDS),
                    timeout_config: Some(PMP_TIMEOUT),
                },
            )
            .await
            {
                Ok(mapping) => {
                    return Ok(Mapping::granted(
                        gateway, port, transport, &mapping,
                    ));
                }
                Err(error) => refusals.push(format!("{protocol}: {error}")),
            }
        }
        if let Some(upnp) = &self.upnp {
            match self
                .upnp_add(upnp, port, port, transport, description)
                .await
            {
                Ok(()) => {
                    return Ok(Mapping {
                        internal: port,
                        external: port,
                        transport,
                        via: Via::Upnp,
                    });
                }
                Err(error) => refusals.push(format!("UPnP: {error}")),
            }
        }
        Err(MapError::Refused(refusals.join("; ")))
    }

    async fn upnp_add(
        &self,
        upnp: &Gateway<Tokio>,
        internal: u16,
        external: u16,
        transport: Transport,
        description: &str,
    ) -> Result<(), AddPortError> {
        let local = SocketAddr::new(IpAddr::V4(self.local_ip), internal);
        let add = |lease| {
            let asked = upnp.add_port(
                transport.upnp(),
                external,
                local,
                lease,
                description,
            );
            timeout(UPNP_TIMEOUT, asked)
        };
        let late = |late: Elapsed| Err(AddPortError::RequestError(late.into()));
        match add(LEASE_SECONDS).await.unwrap_or_else(late) {
            // Some routers only accept mappings that never expire. Those go when nobody wants the
            // port any more.
            Err(AddPortError::OnlyPermanentLeasesSupported) => {
                add(0).await.unwrap_or_else(late)
            }
            result => result,
        }
    }

    /// Extend a mapping's lease, also one from an earlier run. Also restores it when the
    /// router restarted and forgot it.
    pub async fn renew(
        &self,
        mapping: &mut Mapping,
        description: &str,
    ) -> Result<(), MapError> {
        let internal =
            NonZeroU16::new(mapping.internal).ok_or(MapError::NoPort)?;
        match mapping.via {
            Via::Pcp {
                gateway,
                client,
                nonce,
                external_ip,
            } => {
                let renewed = pcp::port_mapping(
                    pcp::BaseMapRequest::new(
                        gateway.into(),
                        client,
                        mapping.transport.pmp(),
                        internal,
                    ),
                    Some(nonce),
                    Some(external_ip),
                    mapping.options(),
                )
                .await
                .map_err(|error| MapError::Refused(format!("PCP: {error}")))?;
                *mapping = Mapping::granted(
                    gateway,
                    mapping.internal,
                    mapping.transport,
                    &renewed,
                );
            }
            Via::NatPmp { gateway } => {
                let renewed = natpmp::port_mapping(
                    gateway.into(),
                    mapping.transport.pmp(),
                    internal,
                    mapping.options(),
                )
                .await
                .map_err(|error| {
                    MapError::Refused(format!("NAT-PMP: {error}"))
                })?;
                *mapping = Mapping::granted(
                    gateway,
                    mapping.internal,
                    mapping.transport,
                    &renewed,
                );
            }
            Via::Upnp => match &self.upnp {
                Some(upnp) => self
                    .upnp_add(
                        upnp,
                        mapping.internal,
                        mapping.external,
                        mapping.transport,
                        description,
                    )
                    .await
                    .map_err(|error| {
                        MapError::Refused(format!("UPnP: {error}"))
                    })?,
                None => return Err(MapError::Gone),
            },
        }
        Ok(())
    }

    /// Ask the router to stop forwarding, and whether the mapping is gone or will go by itself.
    /// A PCP or NAT-PMP mapping ends with its lease once nobody renews it, so it counts as
    /// gone whatever the router answers. A UPnP one may never end (some routers take only
    /// permanent ones), so it is gone once the router removes it or says it has no such mapping,
    /// which takes `router`.
    pub async fn remove(router: Option<&Self>, mapping: &Mapping) -> bool {
        let internal = NonZeroU16::new(mapping.internal);
        match mapping.via {
            Via::Pcp {
                gateway,
                client,
                nonce,
                ..
            } => {
                if let Some(internal_port) = internal {
                    let _ = pcp::try_drop_mapping(
                        gateway.into(),
                        client,
                        nonce,
                        pcp::DropMappingRange::Single {
                            protocol: mapping.transport.pmp(),
                            internal_port,
                        },
                        Some(PMP_TIMEOUT),
                    )
                    .await;
                }
            }
            Via::NatPmp { gateway } => {
                if internal.is_some() {
                    let _ = natpmp::try_drop_mapping(
                        gateway.into(),
                        mapping.transport.pmp(),
                        internal,
                        Some(PMP_TIMEOUT),
                    )
                    .await;
                }
            }
            Via::Upnp => {
                let Some(upnp) = router.and_then(|router| router.upnp.as_ref())
                else {
                    return false;
                };
                return matches!(
                    timeout(
                        UPNP_TIMEOUT,
                        upnp.remove_port(
                            mapping.transport.upnp(),
                            mapping.external
                        )
                    )
                    .await,
                    Ok(Ok(()) | Err(RemovePortError::NoSuchPortMapping))
                );
            }
        }
        true
    }
}

#[cfg(test)]
impl Router {
    /// A router that speaks only NAT-PMP.
    pub(crate) fn nat_pmp(gateway: Ipv4Addr) -> Self {
        Self {
            local_ip: Ipv4Addr::LOCALHOST,
            pmp: Some((gateway, Protocol::NatPmp)),
            upnp: None,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    use tokio::net::UdpSocket;

    use super::*;

    /// A NAT-PMP router on this computer. It grants the outside port one above the one asked for,
    /// and records what is mapped: internal port to (outside port, times granted).
    pub(crate) async fn fake_router(
        at: Ipv4Addr,
    ) -> Arc<Mutex<HashMap<u16, (u16, u32)>>> {
        let socket = UdpSocket::bind((at, crab_nat::GATEWAY_PORT))
            .await
            .expect("port 5351 is free on this computer");
        let mapped = Arc::new(Mutex::new(HashMap::new()));
        let seen = Arc::clone(&mapped);
        tokio::spawn(async move {
            let mut request = [0u8; 64];
            loop {
                let Ok((_, from)) = socket.recv_from(&mut request).await else {
                    return;
                };
                let opcode = request[1];
                let mut reply = vec![0, 0x80 | opcode, 0, 0, 0, 0, 0, 1];
                if request[0] != 0 {
                    // PCP: answer the way a NAT-PMP-only router does, "unsupported version".
                    reply[3] = 1;
                } else if opcode == 0 {
                    reply.extend([203, 0, 113, 9]);
                } else {
                    let internal = u16::from_be_bytes([request[4], request[5]]);
                    let wanted = u16::from_be_bytes([request[6], request[7]]);
                    let lifetime = &request[8..12];
                    let external = if lifetime == [0; 4] {
                        seen.lock().unwrap().remove(&internal);
                        0
                    } else {
                        let mut seen = seen.lock().unwrap();
                        let entry =
                            seen.entry(internal).or_insert((wanted + 1, 0));
                        entry.1 += 1;
                        entry.0
                    };
                    reply.extend(internal.to_be_bytes());
                    reply.extend(external.to_be_bytes());
                    reply.extend(lifetime);
                }
                let _ = socket.send_to(&reply, from).await;
            }
        });
        mapped
    }

    #[tokio::test]
    async fn a_nat_pmp_router_grants_renews_and_removes_a_mapping() {
        let mapped = fake_router(Ipv4Addr::LOCALHOST).await;
        let router = Router::nat_pmp(Ipv4Addr::LOCALHOST);
        assert_eq!(router.protocols(), "NAT-PMP");
        assert_eq!(
            router.wan_ip().await,
            Some(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 9)))
        );

        // The router grants a different outside port than the one asked for, which is taken.
        let mapping = router.map(25565, Transport::Tcp, "test").await.unwrap();
        assert_eq!((mapping.internal, mapping.external), (25565, 25566));
        assert_eq!(mapped.lock().unwrap().get(&25565), Some(&(25566, 1)));

        // A host that restarted renews the mapping it saved, without finding the router first.
        let saved = serde_json::to_string(&mapping).unwrap();
        let mut mapping: Mapping = serde_json::from_str(&saved).unwrap();
        router.renew(&mut mapping, "test").await.unwrap();
        assert_eq!(mapping.external, 25566);
        assert_eq!(mapped.lock().unwrap().get(&25565), Some(&(25566, 2)));

        assert!(Router::remove(None, &mapping).await);
        assert!(mapped.lock().unwrap().is_empty());
    }
}
