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
    Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::WaitForSingleObject,
};

use super::{
    localhost::{self, Protocol, listeners},
    lock,
};

/// How often we look whether the server listens.
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// What we still have this long after Minecraft listens belongs to something that is turned off.
const REST_LISTENS_WITHIN: Duration = Duration::from_mins(10);

#[derive(Debug, Error)]
#[error("another program has port {} at {}, or Windows keeps it", .0.port(), .0.ip())]
pub struct PortTaken(pub SocketAddr);

/// See [`keep`](Self::keep). Dropping it lets go of them.
#[derive(Debug, Default)]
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
    /// person about others. Never at 127.0.0.1, where the caller listens itself: see [`take_tcp`].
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
                let everywhere = has(protocol, |ip, at, _| {
                    at == *port && ip.is_unspecified()
                });
                if everywhere {
                    continue;
                }
                for address in &mut addresses {
                    address.set_port(*port);
                    let socket = match protocol {
                        Protocol::Tcp => {
                            take_tcp(*address).await?.map(Socket::Tcp)
                        }
                        Protocol::Udp => {
                            take_udp(*address).await?.map(Socket::Udp)
                        }
                    };
                    kept.extend(socket.map(|socket| Kept {
                        protocol,
                        port: *port,
                        _socket: socket,
                    }));
                }
            }
        }
        Ok(Self(kept))
    }

    /// Lets go of each port once `process` listens there on every address. Returns when that is all of
    /// them, or when it has ended.
    pub async fn hand_over(mut self, process: u32) {
        let Some(running) = lock::open(process) else {
            tracing::warn!(
                "no longer keeping the ports of process {process}: it has ended, or is closed to us"
            );
            return;
        };
        let tcp = |kept: &[Kept]| {
            kept.iter()
                .filter(|kept| kept.protocol == Protocol::Tcp)
                .count()
        };
        let all = tcp(&self.0);
        let mut until = None;
        while !self.0.is_empty()
            && until.is_none_or(|until| Instant::now() < until)
        {
            // SAFETY: the handle is open.
            let waited = unsafe {
                WaitForSingleObject(HANDLE(running.as_raw_handle()), 0)
            };
            if waited == WAIT_OBJECT_0 {
                return;
            }
            if waited != WAIT_TIMEOUT && until.is_none() {
                tracing::warn!(
                    "unable to see whether process {process} still runs: {}",
                    io::Error::last_os_error()
                );
                until = Some(Instant::now() + MODS_LISTEN_WITHIN);
            }
            self.0.retain(|kept| {
                !has(kept.protocol, |ip, port, by| {
                    by == process && port == kept.port && ip.is_unspecified()
                })
            });
            if all == 0 || tcp(&self.0) < all {
                until.get_or_insert(Instant::now() + REST_LISTENS_WITHIN);
            }
            sleep(LOOK_EVERY).await;
        }
    }
}

/// (Windows only) Takes `address` before a sandbox can, for this program to listen there later. `None`
/// when this program has it already.
///
/// # Errors
///
/// When another program has it.
pub async fn take_tcp(
    address: SocketAddr,
) -> Result<Option<TcpSocket>, PortTaken> {
    take(Protocol::Tcp, address, || {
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
    take(Protocol::Udp, address, || UdpSocket::bind(address)).await
}

async fn take<T>(
    protocol: Protocol,
    address: SocketAddr,
    bind: impl Fn() -> io::Result<T>,
) -> Result<Option<T>, PortTaken> {
    for tries in 0..20 {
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
        let ours = has(protocol, |ip, port, by| {
            ip == address.ip()
                && port == address.port()
                && by == std::process::id()
        });
        // What we had for the run before can still be closing, and Windows doesn't list a TCP port that
        // nobody listens on.
        if !ours && tries == 5 {
            return Err(PortTaken(address));
        }
        sleep(LOOK_EVERY).await;
    }
    Ok(None)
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
