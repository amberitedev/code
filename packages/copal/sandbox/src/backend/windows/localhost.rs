//! Lets Java in a sandbox connect to the programs on this computer, which Windows only allows with an
//! administrator. Our Java agent asks a process of ours about each connection, over a pipe that only
//! this sandbox can open, and that process carries it. `Localhost.java` is the other end.
//!
//! It is a process of its own beside the sandbox, so that connections stay when the launcher ends. It
//! decides everything itself: mods run in the same Java as the agent, so what the agent says is not
//! to be trusted.

use std::{
    ffi::{OsStr, OsString, c_void},
    io::{self, BufRead, ErrorKind, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6},
    os::windows::{
        io::{AsRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{ChildStdin, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, UdpSocket},
    sync::{Notify, Semaphore},
    time::Instant,
};
use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, HANDLE, NO_ERROR},
        NetworkManagement::IpHelper::{
            FreeMibTable, GetExtendedTcpTable, GetExtendedUdpTable,
            GetUnicastIpAddressTable, MIB_TCP6ROW_OWNER_PID,
            MIB_TCPROW_OWNER_PID, MIB_UDP6ROW_OWNER_PID, MIB_UDPROW_OWNER_PID,
            MIB_UNICASTIPADDRESS_ROW, TCP_TABLE_OWNER_PID_LISTENER,
            UDP_TABLE_OWNER_PID,
        },
        Networking::WinSock::{
            ADDRESS_FAMILY, AF_INET, AF_INET6, AF_UNSPEC, IpDadStateDeprecated,
            IpDadStatePreferred,
        },
        System::Threading::{
            CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW, INFINITE, OpenProcess,
            PROCESS_CREATION_FLAGS, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            WaitForSingleObject,
        },
    },
    core::PWSTR,
};

use super::{
    acl::{ProcessIdentity, paths_equal},
    appcontainer::strip_verbatim_prefix,
    blocked::BlockedPrograms,
    lock::{has_capability, is_sandboxed},
    relay::{self, Relay, SavedRelay, Target},
    sid::Sid,
};
use crate::{
    blocked::{BlockedBy, BlockedProgram},
    helper::MakeHelper,
};

pub(super) const HELPER: &str = "localhost";

/// Of each protocol. More than any game has at once, and few enough to never use up what one process
/// can open.
const MAX_CONNECTIONS: usize = 256;
/// Something listens there, so it only takes long when that is stuck.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

/// Java reaches itself here also when another program has the same port at 127.0.0.1.
pub(super) const ITSELF: IpAddr = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2));

/// A carried packet can go to a closed program that took the port for this long at most.
const DECIDE_AGAIN: Duration = Duration::from_secs(1);
/// Longer than anything waits that still uses its socket, such as voice chat.
const QUIET: Duration = Duration::from_secs(60);
const LARGEST_PACKET: usize = u16::MAX as usize;

// What the agent asks for.
const TCP: u8 = 6;
const UDP: u8 = 17;

// What the agent is told.
const REFUSED: u8 = 0;
const CONNECT_YOURSELF: u8 = 1;
const CARRIED: u8 = 2;

#[derive(Deserialize, Serialize)]
struct Setup {
    relay: SavedRelay,
    run: String,
    rules: Rules,
}

/// What the helper goes by, which no sandbox can change.
#[derive(Deserialize, Serialize)]
pub(super) struct Rules {
    /// Otherwise it carries nothing, and only keeps what it refused.
    this_computer: bool,
    closed_programs: Vec<PathBuf>,
    blocked_file: Option<PathBuf>,
}

impl Rules {
    pub(super) fn new(
        this_computer: bool,
        closed_programs: &[PathBuf],
        blocked_file: Option<PathBuf>,
    ) -> Self {
        Self {
            this_computer,
            closed_programs: closed_programs
                .iter()
                .map(|program| full_path(program))
                .collect(),
            blocked_file,
        }
    }
}

/// The process that carries a sandbox's connections. It ends when this is dropped before it knows
/// which process to look after.
pub(super) struct Helper {
    input: ChildStdin,
}

/// Starts it, from a copy in `folder`. The options are for Java, and the second one is secret.
pub(super) fn start(
    make_helper: MakeHelper,
    folder: &Path,
    run: &str,
    rules: Rules,
) -> Result<(Helper, OsString, OsString)> {
    let setup = Setup {
        relay: SavedRelay::new(),
        run: run.to_owned(),
        rules,
    };
    let mut started = start_copy(make_helper, folder, &[HELPER], Stdio::null)?;
    let mut input = started.stdin.take().context("it has no input")?;
    write_line(&mut input, &setup)?;
    Ok((
        Helper { input },
        setup.relay.pipe_option("localhost"),
        setup.relay.token_option("localhost"),
    ))
}

/// Starts a copy of our own program in `folder`, which goes on when this one ends. It reads from us.
pub(super) fn start_copy(
    make_helper: MakeHelper,
    folder: &Path,
    arguments: &[&str],
    output: fn() -> Stdio,
) -> Result<std::process::Child> {
    let helper = make_helper();
    let ours = Path::new(helper.get_program());
    let program = copy(ours, folder)?;
    run_copy(&program, &helper, folder, arguments, output).or_else(|err| {
        // Something damaged the copy, and every later start would find the same one.
        tracing::warn!("making our helper again: {err:#}");
        std::fs::remove_file(&program).map_err(|_| err)?;
        let program = copy(ours, folder)?;
        run_copy(&program, &helper, folder, arguments, output)
    })
}

fn run_copy(
    program: &Path,
    helper: &std::process::Command,
    folder: &Path,
    arguments: &[&str],
    output: fn() -> Stdio,
) -> Result<std::process::Child> {
    let mut command = std::process::Command::new(program);
    command
        .args(helper.get_args())
        .args(arguments)
        .current_dir(folder)
        .stdin(Stdio::piped())
        .stdout(output())
        .stderr(Stdio::null());
    let mut start = |flags: PROCESS_CREATION_FLAGS| {
        command.creation_flags((CREATE_NO_WINDOW | flags).0).spawn()
    };
    // Like the sandbox itself: a job that this program is in may end the helper with it.
    start(CREATE_BREAKAWAY_FROM_JOB)
        .or_else(|_| start(PROCESS_CREATION_FLAGS(0)))
        .with_context(|| format!("starting {program:?}"))
}

impl Helper {
    /// From here on it ends with that process, and not with this one.
    pub(super) fn look_after(mut self, process: ProcessIdentity) -> Result<()> {
        write_line(&mut self.input, &process)
    }
}

fn write_line(to: &mut impl Write, line: &impl Serialize) -> Result<()> {
    let mut line = serde_json::to_vec(line)?;
    line.push(b'\n');
    to.write_all(&line)?;
    Ok(())
}

fn read_line<T: serde::de::DeserializeOwned>() -> Result<T> {
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    Ok(serde_json::from_str(&line)?)
}

/// Windows can't replace a program that runs, so without a copy the launcher could not be updated
/// during a game. Each version of the launcher has one.
fn copy(program: &Path, folder: &Path) -> Result<PathBuf> {
    let about = std::fs::metadata(program)
        .with_context(|| format!("looking at {program:?}"))?;
    let changed = about.modified()?.duration_since(UNIX_EPOCH)?.as_nanos();
    let copy = folder.join(format!("{:x}-{changed:x}.exe", about.len()));
    if copy.is_file() {
        return Ok(copy);
    }
    std::fs::create_dir_all(folder)?;
    for old in std::fs::read_dir(folder)?.flatten() {
        // Fails for one that runs.
        if old.path().extension() == Some("exe".as_ref()) {
            _ = std::fs::remove_file(old.path());
        }
    }
    let mut unfinished = tempfile::NamedTempFile::new_in(folder)?;
    io::copy(&mut std::fs::File::open(program)?, &mut unfinished)?;
    // Or the computer losing power can leave one that is empty inside.
    unfinished.as_file().sync_all()?;
    match unfinished.into_temp_path().persist(&copy) {
        Ok(()) => Ok(copy),
        // Another start was first.
        Err(_) if copy.is_file() => Ok(copy),
        Err(err) => Err(err.error).context("copying our own program"),
    }
}

/// What the helper process does, until the sandbox ends.
pub(super) fn run_helper() -> Result<()> {
    let setup: Setup = read_line()?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let first = setup.relay.listen(&setup.run)?;
        let relay = Relay {
            saved: setup.relay,
            run: setup.run.clone(),
            target: Target::ThisComputer(Arc::new(ThisComputer {
                run: setup.run,
                this_computer: setup.rules.this_computer,
                closed_programs: setup.rules.closed_programs,
                blocked: BlockedPrograms::new(setup.rules.blocked_file),
                tcp: Semaphore::new(MAX_CONNECTIONS),
                udp: Semaphore::new(MAX_CONNECTIONS),
            })),
        };
        let ended = tokio::task::spawn_blocking(|| -> Result<()> {
            let process: ProcessIdentity = read_line()?;
            if let Some(process) = process.open()? {
                unsafe {
                    WaitForSingleObject(
                        HANDLE(process.as_raw_handle()),
                        INFINITE,
                    )
                };
            }
            Ok(())
        });
        tokio::select! {
            ended = ended => ended?,
            () = relay.run(first) => Ok(()),
        }
    })
}

pub(super) struct ThisComputer {
    /// The capability of this one sandbox.
    run: String,
    this_computer: bool,
    closed_programs: Vec<PathBuf>,
    blocked: BlockedPrograms,
    tcp: Semaphore,
    /// Its own, because nothing says when Java is done with one.
    udp: Semaphore,
}

impl ThisComputer {
    /// Answers one question of the agent, and carries what it asks for if that is the answer.
    pub(super) async fn answer(
        &self,
        mut sandbox: impl AsyncRead + AsyncWrite + Unpin,
    ) -> io::Result<()> {
        let question = read_question(&mut sandbox);
        let (protocol, asked) =
            tokio::time::timeout(relay::PROVE_TIMEOUT, question).await??;
        // Looked up for each connection: a program can come back on another port.
        let decision = self.decide(protocol, asked)?;
        if let Decision::ConnectYourself(ip) = decision {
            sandbox.write_u8(CONNECT_YOURSELF).await?;
            write_ip(&mut sandbox, ip).await?;
            return sandbox.flush().await;
        }
        let connections = match protocol {
            Protocol::Tcp => &self.tcp,
            Protocol::Udp => &self.udp,
        };
        let permit = connections.try_acquire().ok();
        if let (Protocol::Udp, Decision::Carry(to)) = (protocol, &decision) {
            // Without an answer, the agent keeps to what it knows.
            let _permit = permit.ok_or(ErrorKind::ResourceBusy)?;
            let decide = || self.decide(protocol, asked);
            return carry_packets(*to, decide, DECIDE_AGAIN, sandbox).await;
        }
        let program = match (&decision, &permit) {
            (Decision::Carry(to), Some(_)) => {
                tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(to))
                    .await
                    .ok()
                    .and_then(Result::ok)
            }
            _ => None,
        };
        // A closed program can have taken the port since.
        let program = match program {
            Some(program) if self.decide(protocol, asked)? == decision => {
                Some(program)
            }
            _ => None,
        };
        let Some(program) = program else {
            sandbox.write_u8(REFUSED).await?;
            return sandbox.flush().await;
        };
        sandbox.write_u8(CARRIED).await?;
        sandbox.flush().await?;
        relay::carry(sandbox, program).await
    }

    fn decide(
        &self,
        protocol: Protocol,
        asked: SocketAddr,
    ) -> io::Result<Decision> {
        let decide = match protocol {
            Protocol::Tcp => decide,
            Protocol::Udp => decide_udp,
        };
        let owner = |process| self.owner(process);
        let listeners = listeners(protocol)?;
        let decision = decide(asked, &listeners, &is_ours, &owner);
        let (by, blocked) = match decision {
            Decision::Blocked => (BlockedBy::ClosedProgram, Owner::Closed),
            Decision::Carry(_) if !self.this_computer => {
                (BlockedBy::ThisComputer, Owner::Other)
            }
            _ => return Ok(decision),
        };
        self.blocked.add(|| BlockedProgram {
            address: SocketAddr::new(asked.ip().to_canonical(), asked.port()),
            name: who_listens(asked, &listeners)
                .into_iter()
                .flatten()
                .find(|process| owner(*process) == blocked)
                .and_then(name_of),
            by,
        });
        Ok(Decision::Blocked)
    }

    fn owner(&self, process: u32) -> Owner {
        // A service of Windows or another user can't be looked at, and is nothing of ours.
        let Some(process) = look_at(process) else {
            return Owner::Other;
        };
        let handle = HANDLE(process.as_raw_handle());
        let ours = Sid::parse(&self.run)
            .and_then(|run| has_capability(handle, &run))
            .unwrap_or(false);
        if ours || is_sandboxed(handle).unwrap_or(false) {
            return if ours { Owner::Itself } else { Owner::Sandbox };
        }
        let closed = program_of(handle).map_or(true, |program| {
            let program = full_path(Path::new(&program));
            self.closed_programs.iter().any(|closed| {
                paths_equal(
                    &closed.to_string_lossy(),
                    &program.to_string_lossy(),
                )
            })
        });
        if closed { Owner::Closed } else { Owner::Other }
    }
}

/// What one socket in the sandbox sends to one address, and the answers, until there are none for a
/// while. A packet that is refused is lost, which is all that UDP says about it. Each packet
/// on the pipe comes after its length.
async fn carry_packets(
    to: SocketAddr,
    decide: impl Fn() -> io::Result<Decision>,
    decide_again: Duration,
    mut sandbox: impl AsyncRead + AsyncWrite + Unpin,
) -> io::Result<()> {
    let program = UdpSocket::bind((here_like(to.ip()), 0)).await?;
    program.connect(to).await?;
    sandbox.write_u8(CARRIED).await?;
    sandbox.flush().await?;

    let (mut from_sandbox, mut to_sandbox) = tokio::io::split(sandbox);
    let used = Notify::new();
    let decided = Mutex::new((Instant::now(), true));
    // Asked for both ways: a closed program can go on talking to a sandbox that only listens.
    let is_carried = || {
        let mut decided = decided.lock().unwrap();
        if decided.0.elapsed() >= decide_again {
            let carries = match decide()? {
                Decision::Carry(_) => true,
                Decision::Refused | Decision::Blocked => false,
                // The agent asks again, and hears it then.
                Decision::ConnectYourself(_) => {
                    return Err(ErrorKind::ConnectionAborted.into());
                }
            };
            *decided = (Instant::now(), carries);
        }
        io::Result::Ok(decided.1)
    };
    let send = async {
        let mut packet = vec![0; LARGEST_PACKET];
        loop {
            let length = usize::from(from_sandbox.read_u16().await?);
            from_sandbox.read_exact(&mut packet[..length]).await?;
            used.notify_one();
            if is_carried()? {
                // An error is about an earlier packet.
                _ = program.send(&packet[..length]).await;
            }
        }
    };
    let answer = async {
        let mut packet = vec![0; 2 + LARGEST_PACKET];
        loop {
            let length = match program.recv(&mut packet[2..]).await {
                Ok(length) => length,
                // Nobody listened there for one of the packets.
                Err(err) if err.kind() == ErrorKind::ConnectionReset => {
                    continue;
                }
                Err(err) => break Err(err),
            };
            if !is_carried()? {
                continue;
            }
            used.notify_one();
            packet[..2].copy_from_slice(&(length as u16).to_be_bytes());
            to_sandbox.write_all(&packet[..2 + length]).await?;
            to_sandbox.flush().await?;
        }
    };
    let quiet = async {
        while tokio::time::timeout(QUIET, used.notified()).await.is_ok() {}
    };
    tokio::select! {
        ended = send => ended,
        ended = answer => ended,
        () = quiet => Ok(()),
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Protocol {
    Tcp,
    Udp,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Owner {
    /// The sandbox that asks.
    Itself,
    Sandbox,
    Closed,
    Other,
}

#[derive(Debug, PartialEq)]
enum Decision {
    /// Nobody listens there.
    Refused,
    /// Somebody does, and it may not.
    Blocked,
    /// Windows allows it, or it is not for us.
    ConnectYourself(IpAddr),
    Carry(SocketAddr),
}

pub(super) struct Listener {
    pub address: SocketAddr,
    pub process: u32,
}

/// The processes that get what is sent there. Windows gives it to who listens at exactly this address,
/// then to who listens everywhere, so the first of these that is not empty.
fn who_listens(asked: SocketAddr, listeners: &[Listener]) -> [Vec<u32>; 3] {
    let ip = asked.ip().to_canonical();
    let all = |fits: &dyn Fn(IpAddr) -> bool| {
        listeners
            .iter()
            .filter(|it| it.address.port() == asked.port())
            .filter(|it| fits(it.address.ip()))
            .map(|it| it.process)
            .collect()
    };
    [
        all(&|at| at == ip),
        all(&|at| at.is_unspecified() && at.is_ipv4() == ip.is_ipv4()),
        // Java listens for both like this.
        all(&|at| at.is_unspecified() && at.is_ipv6() && ip.is_ipv4()),
    ]
}

fn decide(
    asked: SocketAddr,
    listeners: &[Listener],
    is_ours: &dyn Fn(IpAddr) -> bool,
    owner: &dyn Fn(u32) -> Owner,
) -> Decision {
    let ip = asked.ip().to_canonical();
    // No address of a program, and every listener would fit it.
    if ip.is_unspecified() {
        return Decision::Refused;
    }
    // Never on to another computer.
    if !ip.is_loopback() && !is_ours(ip) {
        return Decision::ConnectYourself(ip);
    }
    let owners = who_listens(asked, listeners)
        .map(|processes| processes.into_iter().map(owner).collect::<Vec<_>>());
    let Some(first) = owners.iter().find(|owners| !owners.is_empty()) else {
        return Decision::Refused;
    };
    let is_first = |wanted| first.contains(&wanted);
    if is_first(Owner::Itself) || is_first(Owner::Sandbox) {
        Decision::ConnectYourself(ip)
    } else if ip.is_loopback() && owners.concat().contains(&Owner::Itself) {
        Decision::ConnectYourself(ITSELF)
    } else if is_first(Owner::Closed) {
        Decision::Blocked
    } else {
        Decision::Carry(SocketAddr::new(ip, asked.port()))
    }
}

/// For UDP, which is carried to [`here`] instead. So only to a program that listens there as well.
fn decide_udp(
    asked: SocketAddr,
    listeners: &[Listener],
    is_ours: &dyn Fn(IpAddr) -> bool,
    owner: &dyn Fn(u32) -> Owner,
) -> Decision {
    match decide(asked, listeners, is_ours, owner) {
        Decision::Carry(to) if to != here(asked) => {
            // Another program can be the one that gets it here.
            let first = |to| {
                let mut processes = who_listens(to, listeners).into_iter();
                processes.find(|processes| !processes.is_empty())
            };
            match decide(here(asked), listeners, is_ours, owner) {
                carry @ Decision::Carry(_)
                    if first(here(asked)) == first(to) =>
                {
                    carry
                }
                _ => Decision::Refused,
            }
        }
        decision => decision,
    }
}

/// The same port at an address that only this computer can reach. UDP is carried to no other, as the
/// firewall can ask the player about a socket that has one.
fn here(asked: SocketAddr) -> SocketAddr {
    let ip = asked.ip().to_canonical();
    let ip = if ip.is_loopback() { ip } else { here_like(ip) };
    SocketAddr::new(ip, asked.port())
}

fn here_like(ip: IpAddr) -> IpAddr {
    if ip.to_canonical().is_ipv4() {
        Ipv4Addr::LOCALHOST.into()
    } else {
        Ipv6Addr::LOCALHOST.into()
    }
}

/// Without short names and links, so that two paths can be compared.
fn full_path(program: &Path) -> PathBuf {
    let full = program.canonicalize();
    strip_verbatim_prefix(&full.unwrap_or(program.to_owned()))
}

/// Whether this computer has the address. Only listening at it says so too, but Windows can ask the
/// player about that.
fn is_ours(ip: IpAddr) -> bool {
    our_addresses().iter().any(|address| address.ip() == ip)
}

/// Every address that this computer has, with port 0.
pub(super) fn our_addresses() -> Vec<SocketAddr> {
    let mut table = std::ptr::null_mut();
    // SAFETY: Windows makes the table, and it is freed once.
    unsafe {
        if GetUnicastIpAddressTable(AF_UNSPEC, &mut table) != NO_ERROR {
            return Vec::new();
        }
        let table = scopeguard::guard(table, |table| {
            FreeMibTable(table.cast_const().cast());
        });
        let rows =
            (&raw const (**table).Table).cast::<MIB_UNICASTIPADDRESS_ROW>();
        std::slice::from_raw_parts(rows, (**table).NumEntries as usize)
            .iter()
            // Others can belong to another computer, such as those of a cable that is not plugged in.
            .filter(|row| {
                [IpDadStatePreferred, IpDadStateDeprecated]
                    .contains(&row.DadState)
            })
            .filter_map(|row| match row.Address.si_family {
                AF_INET => {
                    let ip = Ipv4Addr::from(row.Address.Ipv4.sin_addr);
                    Some((ip, 0).into())
                }
                AF_INET6 => {
                    let ip = Ipv6Addr::from(row.Address.Ipv6.sin6_addr);
                    // Only these need to say which network.
                    let scope = if ip.is_unicast_link_local() {
                        row.InterfaceIndex
                    } else {
                        0
                    };
                    Some(SocketAddrV6::new(ip, 0, 0, scope).into())
                }
                _ => None,
            })
            .collect()
    }
}

async fn read_question(
    from: &mut (impl AsyncRead + Unpin),
) -> io::Result<(Protocol, SocketAddr)> {
    let protocol = match from.read_u8().await? {
        TCP => Protocol::Tcp,
        UDP => Protocol::Udp,
        _ => return Err(io::ErrorKind::InvalidData.into()),
    };
    let ip = match from.read_u8().await? {
        4 => {
            let mut ip = [0; 4];
            from.read_exact(&mut ip).await?;
            ip.into()
        }
        16 => {
            let mut ip = [0; 16];
            from.read_exact(&mut ip).await?;
            ip.into()
        }
        _ => return Err(io::ErrorKind::InvalidData.into()),
    };
    Ok((protocol, SocketAddr::new(ip, from.read_u16().await?)))
}

async fn write_ip(
    to: &mut (impl AsyncWrite + Unpin),
    ip: IpAddr,
) -> io::Result<()> {
    match ip {
        IpAddr::V4(ip) => {
            to.write_u8(4).await?;
            to.write_all(&ip.octets()).await
        }
        IpAddr::V6(ip) => {
            to.write_u8(16).await?;
            to.write_all(&ip.octets()).await
        }
    }
}

pub(super) fn listeners(protocol: Protocol) -> io::Result<Vec<Listener>> {
    let get = |family: ADDRESS_FAMILY| {
        let family = u32::from(family.0);
        table(|table, size| {
            let table = Some(table);
            // SAFETY: `size` is how much of `table` can be written to.
            unsafe {
                match protocol {
                    Protocol::Tcp => GetExtendedTcpTable(
                        table,
                        size,
                        false,
                        family,
                        TCP_TABLE_OWNER_PID_LISTENER,
                        0,
                    ),
                    Protocol::Udp => GetExtendedUdpTable(
                        table,
                        size,
                        false,
                        family,
                        UDP_TABLE_OWNER_PID,
                        0,
                    ),
                }
            }
        })
    };
    let at = |ip: IpAddr, port: u32, process| Listener {
        address: (ip, u16::from_be(port as u16)).into(),
        process,
    };
    let v4 = |ip: u32, port, process| {
        at(Ipv4Addr::from(ip.to_ne_bytes()).into(), port, process)
    };
    let v6 = |ip: [u8; 16], port, process| {
        at(IpAddr::from(ip).to_canonical(), port, process)
    };
    let (four, six) = (get(AF_INET)?, get(AF_INET6)?);
    // SAFETY: Windows filled the tables with these rows.
    Ok(unsafe {
        match protocol {
            Protocol::Tcp => rows::<MIB_TCPROW_OWNER_PID>(&four)
                .iter()
                .map(|it| v4(it.dwLocalAddr, it.dwLocalPort, it.dwOwningPid))
                .chain(rows::<MIB_TCP6ROW_OWNER_PID>(&six).iter().map(|it| {
                    v6(it.ucLocalAddr, it.dwLocalPort, it.dwOwningPid)
                }))
                .collect(),
            Protocol::Udp => rows::<MIB_UDPROW_OWNER_PID>(&four)
                .iter()
                .map(|it| v4(it.dwLocalAddr, it.dwLocalPort, it.dwOwningPid))
                .chain(rows::<MIB_UDP6ROW_OWNER_PID>(&six).iter().map(|it| {
                    v6(it.ucLocalAddr, it.dwLocalPort, it.dwOwningPid)
                }))
                .collect(),
        }
    })
}

/// # Safety
///
/// The table has to hold a number, and then that many of these rows.
unsafe fn rows<T>(table: &[u32]) -> &[T] {
    const { assert!(align_of::<T>() == align_of::<u32>()) };
    // SAFETY: the caller says so.
    unsafe {
        std::slice::from_raw_parts(
            table[1..].as_ptr().cast(),
            table[0] as usize,
        )
    }
}

fn table(get: impl Fn(*mut c_void, &mut u32) -> u32) -> io::Result<Vec<u32>> {
    let mut table = vec![0_u32; 2048];
    loop {
        let mut size = size_of_val(table.as_slice()) as u32;
        let result = get(table.as_mut_ptr().cast(), &mut size);
        if result == NO_ERROR.0 {
            return Ok(table);
        }
        if result != ERROR_INSUFFICIENT_BUFFER.0 {
            return Err(io::Error::from_raw_os_error(result as i32));
        }
        // More can have come since.
        table.resize((size as usize).div_ceil(size_of::<u32>()) + 512, 0);
    }
}

pub(super) fn look_at(process: u32) -> Option<OwnedHandle> {
    let process = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process)
    };
    super::to_owned_handle(process.ok()?).ok()
}

fn name_of(process: u32) -> Option<String> {
    let process = look_at(process)?;
    let program = program_of(HANDLE(process.as_raw_handle())).ok()?;
    let name = Path::new(&program).file_name()?;
    Some(name.to_string_lossy().into_owned())
}

pub(super) fn program_of(process: HANDLE) -> Result<String> {
    let mut name = vec![0_u16; 32768];
    let mut length = name.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(name.as_mut_ptr()),
            &mut length,
        )?;
    }
    Ok(String::from_utf16_lossy(&name[..length as usize]))
}

/// Only for the arguments that [`start`] gives.
pub(super) fn is_for_us(arguments: &[OsString]) -> bool {
    arguments == [OsStr::new(HELPER)]
}

/// The sandbox could make the helper anything it likes if it could write there.
pub(super) fn check_folder(
    folder: &Path,
    can_write: impl Fn(PathBuf) -> bool,
) -> Result<()> {
    ensure!(
        !folder.as_os_str().is_empty(),
        "this sandbox needs a folder for our helper"
    );
    ensure!(
        !can_write(folder.to_owned()),
        "a sandbox may not write to {folder:?}"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    const LAN: &str = "192.168.1.5:80";

    fn asked(to: &str, listeners: &[(&str, Owner)]) -> Decision {
        let all = listeners
            .iter()
            .enumerate()
            .map(|(at, (address, _))| Listener {
                address: address.parse().unwrap(),
                process: at as u32,
            })
            .collect::<Vec<_>>();
        decide(
            to.parse().unwrap(),
            &all,
            &|ip| ip.to_string() == "192.168.1.5",
            &|process| listeners[process as usize].1,
        )
    }

    fn carried(to: &str) -> Decision {
        Decision::Carry(to.parse().unwrap())
    }

    fn itself(ip: &str) -> Decision {
        Decision::ConnectYourself(ip.parse().unwrap())
    }

    #[test]
    fn only_who_listens_on_this_computer_is_reached() {
        use Owner::Other;
        let here = "127.0.0.1:80";
        assert_eq!(asked(here, &[]), Decision::Refused);
        assert_eq!(asked(here, &[("127.0.0.1:81", Other)]), Decision::Refused);
        assert_eq!(asked(here, &[(LAN, Other)]), Decision::Refused);
        for listener in [here, "0.0.0.0:80", "[::]:80"] {
            assert_eq!(asked(here, &[(listener, Other)]), carried(here));
        }
        assert_eq!(
            asked("[::1]:80", &[("0.0.0.0:80", Other)]),
            Decision::Refused
        );
        assert_eq!(
            asked("[::ffff:127.0.0.1]:80", &[(here, Other)]),
            carried(here)
        );
        assert_eq!(asked(LAN, &[("0.0.0.0:80", Other)]), carried(LAN));
        for (to, listener) in
            [("0.0.0.0:80", "0.0.0.0:80"), ("[::]:80", "[::]:80")]
        {
            assert_eq!(asked(to, &[(listener, Other)]), Decision::Refused);
        }
        let elsewhere = [("0.0.0.0:80", Other), ("192.168.1.6:80", Other)];
        assert_eq!(asked("192.168.1.6:80", &elsewhere), itself("192.168.1.6"));
    }

    #[test]
    fn a_closed_program_is_refused_wherever_it_listens() {
        for to in ["127.0.0.1:80", LAN] {
            for listener in [to, "0.0.0.0:80", "[::]:80"] {
                assert_eq!(
                    asked(to, &[(listener, Owner::Closed)]),
                    Decision::Blocked
                );
            }
        }
        let database = ("127.0.0.1:80", Owner::Other);
        assert_eq!(
            asked("127.0.0.1:80", &[("0.0.0.0:80", Owner::Closed), database]),
            carried("127.0.0.1:80"),
            "another program answers there"
        );
    }

    #[test]
    fn a_sandbox_stays_inside_for_itself() {
        let minecraft = ("[::]:80", Owner::Itself);
        assert_eq!(asked("127.0.0.1:80", &[minecraft]), itself("127.0.0.1"));
        assert_eq!(asked(LAN, &[minecraft]), itself("192.168.1.5"));
        for launcher in [Owner::Other, Owner::Closed] {
            let relay = ("127.0.0.1:80", launcher);
            assert_eq!(
                asked("127.0.0.1:80", &[relay, minecraft]),
                itself("127.0.0.2")
            );
        }
        assert_eq!(
            asked("127.0.0.1:80", &[("127.0.0.1:80", Owner::Sandbox)]),
            itself("127.0.0.1")
        );
    }

    #[test]
    fn packets_go_to_no_other_program_than_asked_for() {
        const CLOSED: u32 = 9;
        let here = "127.0.0.1:80";
        let asked = |to: &str, listeners: &[(&str, u32)]| {
            let listener = |&(address, process): &(&str, u32)| Listener {
                address: address.parse().unwrap(),
                process,
            };
            decide_udp(
                to.parse().unwrap(),
                &listeners.iter().map(listener).collect::<Vec<_>>(),
                &|ip| ip.to_string() == "192.168.1.5",
                &|process| match process {
                    CLOSED => Owner::Closed,
                    _ => Owner::Other,
                },
            )
        };
        assert_eq!(asked(here, &[(here, 1)]), carried(here));
        for listeners in [
            &[("0.0.0.0:80", 1)][..],
            &[("[::]:80", 1)],
            &[(LAN, 1), (here, 1)],
        ] {
            assert_eq!(asked(LAN, listeners), carried(here));
        }
        for listeners in [
            &[(LAN, 1)][..],
            &[(LAN, 1), (here, 2)],
            &[(LAN, 1), ("0.0.0.0:80", 2)],
            &[("0.0.0.0:80", 1), (here, 2)],
            &[("0.0.0.0:80", 1), (here, CLOSED)],
        ] {
            assert_eq!(asked(LAN, listeners), Decision::Refused);
        }
    }

    #[tokio::test]
    async fn packets_stop_when_a_closed_program_takes_the_port() {
        let program = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let to = program.local_addr().unwrap();
        let is_closed = Cell::new(false);
        let decide = || {
            Ok(if is_closed.get() {
                Decision::Refused
            } else {
                Decision::Carry(to)
            })
        };
        let (mut java, sandbox) = tokio::io::duplex(2 * LARGEST_PACKET);
        let talk = async {
            assert_eq!(java.read_u8().await?, CARRIED);
            let mut sender = None;
            // The smallest and the largest there are.
            for length in [0, 65507] {
                for closed in [false, true, false] {
                    is_closed.set(closed);
                    let wait = Duration::from_millis(500);
                    if closed {
                        // While Java says nothing itself.
                        program.send_to(b"late", sender.unwrap()).await?;
                        let heard = java.read_u8();
                        let heard = tokio::time::timeout(wait, heard).await;
                        assert!(heard.is_err());
                    }
                    let sent = vec![7; length];
                    java.write_u16(length as u16).await?;
                    java.write_all(&sent).await?;
                    let mut packet = vec![0; LARGEST_PACKET];
                    let heard = program.recv_from(&mut packet);
                    if closed {
                        let heard = tokio::time::timeout(wait, heard).await;
                        assert!(heard.is_err());
                        continue;
                    }
                    let (heard, from) = heard.await?;
                    sender = Some(from);
                    assert!(packet[..heard] == sent);
                    program.send_to(&sent, from).await?;
                    assert_eq!(usize::from(java.read_u16().await?), length);
                    java.read_exact(&mut packet[..length]).await?;
                    assert!(packet[..length] == sent);
                }
            }
            io::Result::Ok(())
        };
        tokio::select! {
            ended = carry_packets(to, decide, Duration::ZERO, sandbox) => panic!("{ended:?}"),
            talked = talk => talked.unwrap(),
        }
    }

    #[tokio::test]
    async fn a_full_helper_says_nothing_about_an_open_program() {
        let program = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = program.local_addr().unwrap().port();
        let ourselves = full_path(&std::env::current_exe().unwrap());
        for (closed_programs, expected) in
            [(vec![], None), (vec![ourselves], Some(REFUSED))]
        {
            let computer = ThisComputer {
                run: String::new(),
                closed_programs,
                tcp: Semaphore::new(1),
                udp: Semaphore::new(0),
            };
            let (mut java, sandbox) = tokio::io::duplex(64);
            java.write_all(&[UDP, 4, 127, 0, 0, 1]).await.unwrap();
            java.write_u16(port).await.unwrap();
            _ = computer.answer(sandbox).await;
            assert_eq!(java.read_u8().await.ok(), expected);
        }
    }

    #[test]
    fn windows_says_who_listens() {
        let us = |address: SocketAddr, protocol| {
            let found = listeners(protocol).unwrap();
            let found = found.iter().find(|it| it.address == address);
            assert_eq!(found.unwrap().process, std::process::id());
        };
        for address in ["127.0.0.1:0", "[::1]:0"] {
            let program = std::net::TcpListener::bind(address).unwrap();
            us(program.local_addr().unwrap(), Protocol::Tcp);
            let program = std::net::UdpSocket::bind(address).unwrap();
            us(program.local_addr().unwrap(), Protocol::Udp);
        }
        assert!(is_ours(Ipv4Addr::LOCALHOST.into()));
        // Kept for examples in documents, so no computer has it.
        assert!(!is_ours(Ipv4Addr::new(192, 0, 2, 1).into()));
    }
}
