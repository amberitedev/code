//! Which of the known cases one port is in, from what was measured about it. Pure: it answers with
//! data, and the host says it in words.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use crate::ip::{is_private, is_shared_range};

/// Everything measured about one port.
#[derive(Debug, Clone)]
pub struct Facts {
    /// Whether something on this computer accepts connections on the port.
    pub listening: bool,
    /// This computer's firewall does not allow the port.
    pub firewall_blocks: bool,
    pub router: RouterFacts,
    pub outside: Outside,
}

#[derive(Debug, Clone)]
pub enum RouterFacts {
    /// The host does not ask the router.
    NotAsked,
    /// This computer's own address is a public one. There is nothing to forward.
    NoNat,
    /// Nothing answered PCP, NAT-PMP or UPnP.
    NoProtocol { gateway: Option<Ipv4Addr> },
    Found {
        /// Protocols the router answered, ready to print: `UPnP`.
        protocols: String,
        /// The router's address on its internet side.
        wan_ip: Option<IpAddr>,
        /// The outside port the router granted, or its refusal in words.
        mapping: Result<u16, String>,
    },
}

/// The result of a connection from the internet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outside {
    Reachable(SocketAddr),
    /// The connection was made to this address, and did not arrive.
    Failed {
        to: SocketAddr,
        how: String,
    },
    /// Nobody tested it. The reason is the host's.
    NotChecked(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Case {
    Reachable,
    /// Forwarded, but nobody could test it from the internet.
    Unverified,
    NotListening,
    Firewall,
    /// Nothing was asked of the router.
    NotAsked,
    /// The router supports no forwarding protocol, or has it switched off.
    NoProtocol,
    /// The router refused the mapping.
    Refused,
    /// Two routers in a row. `wan` is the inner one's address on the outer one's network.
    DoubleNat {
        wan: IpAddr,
    },
    /// The internet provider shares one address between customers: the router's is in the range
    /// for that, or is not the one the internet sees.
    SharedAddress {
        wan: IpAddr,
        seen: Option<IpAddr>,
    },
    /// The router forwards, but connections from the internet do not arrive.
    ProviderBlocks,
    /// A public address with something in front of it that blocks the port.
    PublicBlocked,
}

impl Case {
    /// Whether the port can be used from the internet as far as anyone can tell.
    pub fn usable(self) -> bool {
        matches!(self, Self::Reachable | Self::Unverified)
    }
}

/// Decide which case `facts` describe: the first thing in the way, from this computer outwards.
pub fn diagnose(facts: &Facts) -> Case {
    if !facts.listening {
        return Case::NotListening;
    }
    if matches!(facts.outside, Outside::Reachable(_)) {
        return Case::Reachable;
    }
    if facts.firewall_blocks {
        return Case::Firewall;
    }
    let seen = match &facts.outside {
        Outside::Failed { to, .. } => Some(to.ip()),
        _ => None,
    };
    let (wan_ip, mapping) = match &facts.router {
        RouterFacts::NotAsked => return Case::NotAsked,
        RouterFacts::NoNat if seen.is_some() => return Case::PublicBlocked,
        RouterFacts::NoNat => return Case::Unverified,
        RouterFacts::NoProtocol { .. } => return Case::NoProtocol,
        RouterFacts::Found {
            wan_ip, mapping, ..
        } => (*wan_ip, mapping),
    };
    match (wan_ip, seen) {
        (Some(wan), _) if is_shared_range(wan) => {
            Case::SharedAddress { wan, seen: None }
        }
        // Also when the inner router refused: the outer one is the real blocker.
        (Some(wan), _) if is_private(wan) => Case::DoubleNat { wan },
        (Some(wan), Some(seen)) if wan != seen => Case::SharedAddress {
            wan,
            seen: Some(seen),
        },
        _ if mapping.is_err() => Case::Refused,
        (_, Some(_)) => Case::ProviderBlocks,
        (_, None) => Case::Unverified,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HERE: &str = "203.0.113.9";

    fn untested() -> Outside {
        Outside::NotChecked("no test yet".into())
    }

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    fn found(wan: &str, mapping: Result<u16, String>) -> RouterFacts {
        RouterFacts::Found {
            protocols: "UPnP".into(),
            wan_ip: Some(ip(wan)),
            mapping,
        }
    }

    fn failed() -> Outside {
        Outside::Failed {
            to: SocketAddr::new(ip(HERE), 25565),
            how: "timed out".into(),
        }
    }

    fn facts(router: RouterFacts, outside: Outside) -> Facts {
        Facts {
            listening: true,
            firewall_blocks: false,
            router,
            outside,
        }
    }

    #[test]
    fn the_first_thing_in_the_way_is_named() {
        let silent = || RouterFacts::NoProtocol { gateway: None };
        let mut deaf = facts(silent(), failed());
        deaf.listening = false;
        assert_eq!(diagnose(&deaf), Case::NotListening);

        // An outside test that passes wins over every other finding.
        let mut blocked = facts(
            silent(),
            Outside::Reachable(SocketAddr::new(ip(HERE), 25565)),
        );
        blocked.firewall_blocks = true;
        assert_eq!(diagnose(&blocked), Case::Reachable);
        blocked.outside = failed();
        assert_eq!(diagnose(&blocked), Case::Firewall);
    }

    #[test]
    fn each_router_answer_has_its_case() {
        let refused = || Err("not authorized".to_owned());
        let private = ip("192.168.0.14");
        let shared = ip("100.72.3.4");
        let other = ip("198.51.100.7");
        for (router, outside, case) in [
            (RouterFacts::NotAsked, untested(), Case::NotAsked),
            (RouterFacts::NoNat, untested(), Case::Unverified),
            (RouterFacts::NoNat, failed(), Case::PublicBlocked),
            (
                RouterFacts::NoProtocol { gateway: None },
                untested(),
                Case::NoProtocol,
            ),
            (found(HERE, Ok(25565)), untested(), Case::Unverified),
            (found(HERE, Ok(25565)), failed(), Case::ProviderBlocks),
            (found(HERE, refused()), failed(), Case::Refused),
            (
                found("192.168.0.14", refused()),
                untested(),
                Case::DoubleNat { wan: private },
            ),
            (
                found("100.72.3.4", Ok(25565)),
                failed(),
                Case::SharedAddress {
                    wan: shared,
                    seen: None,
                },
            ),
            (
                found("198.51.100.7", Ok(25565)),
                failed(),
                Case::SharedAddress {
                    wan: other,
                    seen: Some(ip(HERE)),
                },
            ),
        ] {
            let facts = facts(router, outside);
            assert_eq!(diagnose(&facts), case, "{facts:?}");
        }
    }
}
