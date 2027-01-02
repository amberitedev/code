//! Keeps the ports of a server until it listens there.
//!
//! Java can share a port, so it starts to listen on every address also when another sandbox has the port
//! at one of them. That one then gets whoever connects there. The other way around Windows refuses it. So
//! we take all of them before Java starts, and never listen.

use std::{
    collections::BTreeSet,
    io::{self, ErrorKind},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket},
    os::windows::io::AsRawHandle,
    time::Duration,
};

use thiserror::Error;
use tokio::{
    net::TcpSocket,
    time::{Instant, sleep},
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::WaitForSingleObject,
};

use super::{
    localhost::{self, Protocol, listeners},
    lock,
};

/// How often we look whether the server listens.
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// What we or another one had for a run before can still be closing for this long.
const CLOSED_WITHIN: Duration = Duration::from_secs(1);
/// What nobody listens on for this long may belong to something that is turned off, so we look less often.
const OFTEN_WITHIN: Duration = Duration::from_mins(10);
const LOOK_LATER_EVERY: Duration = Duration::from_secs(5);

#[derive(Debug, Error)]
#[error("another program has port {} at {}, or Windows keeps it", .0.port(), .0.ip())]
pub struct PortTaken(pub SocketAddr);

/// See [`keep`](Self::keep). Dropping it lets go of them.
#[derive(Debug, Default)]
pub struct KeptPorts(Vec<Kept>);

#[derive(Debug)]
struct Kept {
    protocol: Protocol,
    address: SocketAddr,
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
    /// person about others. Of 127.0.0.1 only the TCP ports that are not `ours`, because the caller
    /// listens there itself at those and at all UDP ports: see [`take_tcp`].
    ///
    /// # Errors
    ///
    /// When another program has one of them, at one address or everywhere.
    pub async fn keep(
        tcp: &BTreeSet<u16>,
        udp: &BTreeSet<u16>,
        ours: &BTreeSet<u16>,
        networks: bool,
    ) -> Result<Self, PortTaken> {
        let mut addresses: Vec<SocketAddr> =
            [localhost::ITSELF, Ipv6Addr::LOCALHOST.into()]
                .map(|ip| SocketAddr::new(ip, 0))
                .into();
        if networks {
            addresses.extend(localhost::our_addresses());
        }
        addresses.retain(|address| address.ip() != Ipv4Addr::LOCALHOST);
        addresses.sort_unstable();
        addresses.dedup();

        let mut kept = Vec::new();
        for (protocol, ports) in [(Protocol::Tcp, tcp), (Protocol::Udp, udp)] {
            for port in ports {
                for address in &mut addresses {
                    address.set_port(*port);
                }
                if protocol == Protocol::Tcp && !ours.contains(port) {
                    let localhost = (Ipv4Addr::LOCALHOST, *port).into();
                    let all = [&addresses[..], &[localhost]].concat();
                    kept.extend(keep_one(protocol, *port, &all).await?);
                } else {
                    kept.extend(keep_one(protocol, *port, &addresses).await?);
                }
            }
        }
        Ok(Self(kept))
    }

    /// Lets go of each address once `process` listens there. Returns when that is all of them, or when it
    /// has ended. A Java that only uses IPv4 never listens at the others, so those stay with us.
    pub async fn hand_over(mut self, process: u32) {
        let Some(running) = lock::open(process) else {
            tracing::warn!(
                "no longer keeping the ports of process {process}: it has ended, or is closed to us"
            );
            return;
        };
        let often_until = Instant::now() + OFTEN_WITHIN;
        let mut next_look = Instant::now();
        let mut is_blind = false;
        while !self.0.is_empty() {
            // SAFETY: the handle is open.
            let waited = unsafe {
                WaitForSingleObject(HANDLE(running.as_raw_handle()), 0)
            };
            let now = Instant::now();
            if waited == WAIT_OBJECT_0 || (is_blind && now >= often_until) {
                return;
            }
            if waited != WAIT_TIMEOUT && !is_blind {
                tracing::warn!(
                    "unable to see whether process {process} still runs: {}",
                    io::Error::last_os_error()
                );
                is_blind = true;
            }
            if now >= next_look {
                self.0.retain(|kept| {
                    find(kept.protocol, |at, by| {
                        by == process
                            && at.port() == kept.address.port()
                            && at.ip().is_unspecified()
                            // Java has both kinds on one that says IPv6.
                            && (at.is_ipv6() || kept.address.is_ipv4())
                    })
                    .is_none()
                });
                if now >= often_until {
                    next_look = now + LOOK_LATER_EVERY;
                }
            }
            sleep(LOOK_EVERY).await;
        }
    }
}

/// Takes `port` at all `addresses`, while nobody has it everywhere: that one could let go of it and take
/// one address just before the server listens.
async fn keep_one(
    protocol: Protocol,
    port: u16,
    addresses: &[SocketAddr],
) -> Result<Vec<Kept>, PortTaken> {
    let until = Instant::now() + CLOSED_WITHIN;
    loop {
        let mut taken = everywhere(protocol, port);
        // Not while another one has it, as that would take its packets.
        if taken.is_none() {
            let mut kept = Vec::new();
            for address in addresses {
                let socket = match protocol {
                    Protocol::Tcp => take_tcp(*address).await?.map(Socket::Tcp),
                    Protocol::Udp => take_udp(*address).await?.map(Socket::Udp),
                };
                kept.extend(socket.map(|socket| Kept {
                    protocol,
                    address: *address,
                    _socket: socket,
                }));
            }
            taken = everywhere(protocol, port);
            if taken.is_none() {
                return Ok(kept);
            }
        }
        if let Some(taken) = taken
            && Instant::now() >= until
        {
            return Err(PortTaken(taken));
        }
        sleep(LOOK_EVERY).await;
    }
}

/// Where somebody has `port` on every address.
fn everywhere(protocol: Protocol, port: u16) -> Option<SocketAddr> {
    find(protocol, |at, _| {
        at.port() == port && at.ip().is_unspecified()
    })
}

/// (Windows only) Takes `address` before a sandbox can, for this program to listen there later. `None`
/// when this computer does not have that address.
///
/// # Errors
///
/// When somebody has it, this program included.
pub async fn take_tcp(
    address: SocketAddr,
) -> Result<Option<TcpSocket>, PortTaken> {
    take(address, || {
        // Without listening, which would take the visitors, and which the firewall can ask about.
        let socket = if address.is_ipv4() {
            TcpSocket::new_v4()?
        } else {
            TcpSocket::new_v6()?
        };
        socket.bind(address)?;
        Ok(socket)
    })
    .await
}

/// (Windows only) [`take_tcp`] for UDP.
pub async fn take_udp(
    address: SocketAddr,
) -> Result<Option<UdpSocket>, PortTaken> {
    take(address, || UdpSocket::bind(address)).await
}

async fn take<T>(
    address: SocketAddr,
    bind: impl Fn() -> io::Result<T>,
) -> Result<Option<T>, PortTaken> {
    let until = Instant::now() + CLOSED_WITHIN;
    loop {
        let error = match bind() {
            Ok(socket) => return Ok(Some(socket)),
            Err(error) => error,
        };
        if !matches!(
            error.kind(),
            ErrorKind::AddrInUse | ErrorKind::PermissionDenied
        ) {
            // Such as IPv6 on a computer without it.
            tracing::debug!("unable to take {address}: {error}");
            return Ok(None);
        }
        if Instant::now() >= until {
            return Err(PortTaken(address));
        }
        sleep(LOOK_EVERY).await;
    }
}

/// The address of the first listener of whom `is` says yes to the address and the process.
fn find(
    protocol: Protocol,
    is: impl Fn(SocketAddr, u32) -> bool,
) -> Option<SocketAddr> {
    match listeners(protocol) {
        Ok(listeners) => listeners
            .iter()
            .find(|it| is(it.address, it.process))
            .map(|it| it.address),
        Err(error) => {
            tracing::warn!("unable to see who listens: {error}");
            None
        }
    }
}
