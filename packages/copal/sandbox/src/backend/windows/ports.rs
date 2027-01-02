//! Keeps the ports of a server until it listens there.
//!
//! Java can share a port, so it starts to listen on every address also when another sandbox has the port
//! at one of them. That one then gets whoever connects there. The other way around Windows refuses it. So
//! we take all of them before Java starts, and never listen.
//!
//! A server can load for minutes, and goes on when this program ends. So a process of ours has the ports
//! from when Java runs, like the one in `keeper`. It gets our sockets and takes none itself, which the
//! firewall could ask about.

use std::{
    collections::BTreeSet,
    io::{self, ErrorKind, Write},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket},
    os::windows::io::{
        AsRawHandle, AsRawSocket, FromRawSocket, IntoRawSocket, OwnedSocket,
        RawSocket,
    },
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::{
    net::TcpSocket,
    time::{Instant, sleep},
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Networking::WinSock::{
        FROM_PROTOCOL_INFO, SOCKET, WSA_FLAG_NO_HANDLE_INHERIT,
        WSA_FLAG_OVERLAPPED, WSADATA, WSADuplicateSocketW, WSAPROTOCOL_INFOW,
        WSASocketW, WSAStartup,
    },
    System::Threading::WaitForSingleObject,
};

use super::{
    keeper,
    localhost::{self, Protocol, listeners},
    lock,
};
use crate::{backend::run_on_spawn_thread, helper::MakeHelper};

pub(super) const HELPER: &str = "ports";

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
    socket: OwnedSocket,
}

/// What the process that keeps the ports is told.
#[derive(Deserialize, Serialize)]
struct Setup {
    process: u32,
    sockets: Vec<Passed>,
}

#[derive(Deserialize, Serialize)]
struct Passed {
    protocol: Protocol,
    address: SocketAddr,
    /// A `WSAPROTOCOL_INFOW` in hexadecimal, which only that process can open.
    socket: String,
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

    /// Lets go of each address once `process` listens there, or when it has ended. A copy of our program
    /// in `folder` does, also after this program ends, and this returns once it has the ports. Without
    /// that copy we do it ourselves, and this returns when there are none left.
    pub async fn hand_over(
        self,
        process: u32,
        make_helper: MakeHelper,
        folder: PathBuf,
    ) {
        if self.0.is_empty() {
            return;
        }
        let passed = run_on_spawn_thread(move || {
            let passed = self.pass_on(process, make_helper, &folder);
            (self, passed)
        })
        .await;
        match passed {
            Ok((_, Ok(()))) => {}
            Ok((kept, Err(err))) => {
                tracing::warn!(
                    "the ports of process {process} are only kept while this program runs: {err:#}"
                );
                kept.look_after(process).await;
            }
            Err(err) => tracing::error!(
                "no longer keeping the ports of process {process}: {err:#}"
            ),
        }
    }

    fn pass_on(
        &self,
        process: u32,
        make_helper: MakeHelper,
        folder: &Path,
    ) -> Result<()> {
        // No other process gets its id until the helper has opened it too.
        let _running = lock::open(process).context("it has ended")?;
        let mut helper = localhost::start_copy(
            make_helper,
            folder,
            &[HELPER],
            Stdio::piped,
        )?;
        let setup = Setup {
            process,
            sockets: self
                .0
                .iter()
                .map(|kept| kept.pass_to(helper.id()))
                .collect::<Result<_>>()?,
        };
        let input = helper.stdin.as_mut().context("it has no input")?;
        localhost::write_line(input, &setup)?;
        keeper::once_ready(helper, keeper::READY_WITHIN)?;
        Ok(())
    }

    /// Lets go of each address once `process` listens there. Returns when that is all of them, or when it
    /// has ended. A Java that only uses IPv4 never listens at the others, so those stay with us.
    pub(super) async fn look_after(mut self, process: u32) {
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

/// What the process that keeps them does.
pub(super) fn run() -> Result<()> {
    keep_passed().inspect_err(|err| _ = writeln!(io::stdout(), "{err:#}"))
}

fn keep_passed() -> Result<()> {
    let setup: Setup = localhost::read_line()?;
    let _running = lock::open(setup.process).context("it has ended")?;
    // SAFETY: it only fills in what it is given.
    let started = unsafe { WSAStartup(0x0202, &mut WSADATA::default()) };
    ensure!(started == 0, "no network: error {started}");
    let kept = setup
        .sockets
        .into_iter()
        .map(Passed::open)
        .collect::<Result<_>>()?;
    writeln!(io::stdout(), "{}", keeper::READY)?;
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(KeptPorts(kept).look_after(setup.process));
    Ok(())
}

impl Kept {
    /// Windows keeps the port until both processes have closed it.
    fn pass_to(&self, process: u32) -> Result<Passed> {
        let socket = SOCKET(self.socket.as_raw_socket() as usize);
        let mut info = WSAPROTOCOL_INFOW::default();
        // SAFETY: the socket is open, and there is room for the answer.
        let failed = unsafe { WSADuplicateSocketW(socket, process, &mut info) };
        ensure!(
            failed == 0,
            "passing on {}: {}",
            self.address,
            io::Error::last_os_error()
        );
        // SAFETY: it has only numbers, without space between them.
        let bytes = unsafe {
            std::slice::from_raw_parts(
                (&raw const info).cast::<u8>(),
                size_of_val(&info),
            )
        };
        Ok(Passed {
            protocol: self.protocol,
            address: self.address,
            socket: hex::encode(bytes),
        })
    }
}

impl Passed {
    fn open(self) -> Result<Kept> {
        let mut info = WSAPROTOCOL_INFOW::default();
        // SAFETY: it has only numbers, for which all bytes are fine.
        let bytes = unsafe {
            std::slice::from_raw_parts_mut(
                (&raw mut info).cast::<u8>(),
                size_of::<WSAPROTOCOL_INFOW>(),
            )
        };
        hex::decode_to_slice(&self.socket, bytes)?;
        // SAFETY: Windows checks the description, and the socket is ours alone.
        let socket = unsafe {
            let socket = WSASocketW(
                FROM_PROTOCOL_INFO,
                FROM_PROTOCOL_INFO,
                FROM_PROTOCOL_INFO,
                Some(&raw const info),
                0,
                WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT,
            )
            .with_context(|| format!("taking over {}", self.address))?;
            OwnedSocket::from_raw_socket(socket.0 as RawSocket)
        };
        Ok(Kept {
            protocol: self.protocol,
            address: self.address,
            socket,
        })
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
                    Protocol::Tcp => take_tcp(*address).await?.map(|it| {
                        // SAFETY: nobody else has it any more.
                        unsafe {
                            OwnedSocket::from_raw_socket(it.into_raw_socket())
                        }
                    }),
                    Protocol::Udp => {
                        take_udp(*address).await?.map(OwnedSocket::from)
                    }
                };
                kept.extend(socket.map(|socket| Kept {
                    protocol,
                    address: *address,
                    socket,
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
