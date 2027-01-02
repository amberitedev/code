//! Keeps the ports of a server until it listens there.
//!
//! Java can share a port, so it starts to listen on every address also when another sandbox has the port
//! at one of them. That one then gets whoever connects there. The other way around Windows refuses it. So
//! we take all of them before Java starts, and never listen.

use std::{
    collections::BTreeSet,
    io::{self, ErrorKind},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket},
    os::windows::io::AsRawHandle,
    time::Duration,
};

use thiserror::Error;
use tokio::{
    net::TcpSocket,
    time::{Instant, sleep},
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_TIMEOUT},
    System::Threading::WaitForSingleObject,
};

use super::localhost::{self, Protocol, listeners};

/// How often we look whether the server listens.
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// What we still have this long after Minecraft listens belongs to a mod that is turned off.
const MODS_LISTEN_WITHIN: Duration = Duration::from_mins(10);

#[derive(Debug, Error)]
#[error("another program has port {} at {}", .0.port(), .0.ip())]
pub struct PortTaken(pub SocketAddr);

/// See [`keep`](Self::keep). Dropping it lets go of them.
#[derive(Debug)]
pub struct KeptPorts(Vec<Kept>);

#[derive(Debug)]
struct Kept {
    protocol: Protocol,
    port: u16,
    _socket: Socket,
}

#[derive(Debug)]
enum Socket {
    Tcp(#[expect(dead_code, reason = "has the port")] TcpSocket),
    Udp(#[expect(dead_code, reason = "has the port")] UdpSocket),
}

impl KeptPorts {
    /// (Windows only) Takes these ports for a program in a sandbox that will listen there on every
    /// address. Without `networks` only at the addresses for this computer alone, as Windows can ask the
    /// person about others.
    ///
    /// # Errors
    ///
    /// When another program has one of them at one address. One that has it everywhere is no error: then
    /// the program in the sandbox can't listen, and says so.
    pub async fn keep(
        tcp: &BTreeSet<u16>,
        udp: &BTreeSet<u16>,
        networks: bool,
    ) -> Result<Self, PortTaken> {
        let mut addresses: Vec<SocketAddr> = [
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            localhost::ITSELF,
            Ipv6Addr::LOCALHOST.into(),
        ]
        .map(|ip| SocketAddr::new(ip, 0))
        .into();
        if networks {
            addresses.extend(localhost::our_addresses());
        }
        addresses.sort_unstable();
        addresses.dedup();

        let mut kept = Vec::new();
        for (protocol, ports) in [(Protocol::Tcp, tcp), (Protocol::Udp, udp)] {
            for port in ports {
                let everywhere = has(protocol, |ip, at, _| {
                    at == *port && ip.is_unspecified()
                });
                if everywhere {
                    continue;
                }
                for address in &mut addresses {
                    address.set_port(*port);
                    if let Some(socket) = take(protocol, *address).await? {
                        kept.push(Kept {
                            protocol,
                            port: *port,
                            _socket: socket,
                        });
                    }
                }
            }
        }
        Ok(Self(kept))
    }

    /// Lets go of each port once `process` listens there on every address. Returns when that is all of
    /// them, or when it has ended.
    pub async fn hand_over(mut self, process: u32) {
        let Some(running) = localhost::look_at(process) else {
            return;
        };
        let mut until = None;
        while !self.0.is_empty()
            && until.is_none_or(|until| Instant::now() < until)
        {
            // SAFETY: the handle is open.
            let waited = unsafe {
                WaitForSingleObject(HANDLE(running.as_raw_handle()), 0)
            };
            if waited != WAIT_TIMEOUT {
                return;
            }
            self.0.retain(|kept| {
                !has(kept.protocol, |ip, port, by| {
                    by == process && port == kept.port && ip.is_unspecified()
                })
            });
            if !self.0.iter().any(|kept| kept.protocol == Protocol::Tcp) {
                until.get_or_insert(Instant::now() + MODS_LISTEN_WITHIN);
            }
            sleep(LOOK_EVERY).await;
        }
    }
}

/// `None` when this program has it already or nobody can have it.
async fn take(
    protocol: Protocol,
    address: SocketAddr,
) -> Result<Option<Socket>, PortTaken> {
    for _ in 0..20 {
        let error = match bind(protocol, address) {
            Ok(socket) => return Ok(Some(socket)),
            Err(error) => error,
        };
        if !matches!(
            error.kind(),
            ErrorKind::AddrInUse | ErrorKind::PermissionDenied
        ) {
            // Such as IPv6 on a computer without it.
            tracing::debug!("unable to keep {address}: {error}");
            return Ok(None);
        }
        let ours = has(protocol, |ip, port, by| {
            ip == address.ip()
                && port == address.port()
                && by == std::process::id()
        });
        if !ours {
            return Err(PortTaken(address));
        }
        // What we did for the run before can still be closing.
        sleep(LOOK_EVERY).await;
    }
    Ok(None)
}

/// Without listening, which would take the visitors, and which the firewall can ask about.
fn bind(protocol: Protocol, address: SocketAddr) -> io::Result<Socket> {
    Ok(match protocol {
        Protocol::Tcp => {
            let socket = if address.is_ipv4() {
                TcpSocket::new_v4()?
            } else {
                TcpSocket::new_v6()?
            };
            socket.bind(address)?;
            Socket::Tcp(socket)
        }
        Protocol::Udp => Socket::Udp(UdpSocket::bind(address)?),
    })
}

/// Whether somebody listens of whom `is` says yes to the address, the port and the process.
fn has(protocol: Protocol, is: impl Fn(IpAddr, u16, u32) -> bool) -> bool {
    match listeners(protocol) {
        Ok(listeners) => listeners
            .iter()
            .any(|it| is(it.address.ip(), it.address.port(), it.process)),
        Err(error) => {
            tracing::warn!("unable to see who listens: {error}");
            false
        }
    }
}
