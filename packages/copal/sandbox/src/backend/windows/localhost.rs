//! Lets Java in a sandbox connect to the programs on this computer, which Windows only allows with an
//! administrator. Our Java agent asks a process of ours about each connection, over a pipe that only
//! this sandbox can open, and that process carries it. `Localhost.java` is the other end.
//!
//! It is a process of its own beside the sandbox, so that connections stay when the launcher ends. It
//! decides everything itself: mods run in the same Java as the agent, so what the agent says is not
//! to be trusted.

use std::{
    ffi::{OsStr, OsString},
    io::{self, BufRead, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    os::windows::{
        io::{AsRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{ChildStdin, Stdio},
    sync::Arc,
    time::{Duration, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
    sync::Semaphore,
};
use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, HANDLE, NO_ERROR},
        NetworkManagement::IpHelper::{
            FreeMibTable, GetExtendedTcpTable, GetUnicastIpAddressTable,
            MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID,
            MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
            MIB_UNICASTIPADDRESS_ROW, TCP_TABLE_OWNER_PID_LISTENER,
        },
        Networking::WinSock::{
            AF_INET, AF_INET6, AF_UNSPEC, IpDadStateDeprecated,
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
    lock::{has_capability, is_sandboxed},
    relay::{self, Relay, SavedRelay, Target},
    sid::Sid,
};
use crate::helper::MakeHelper;

pub(super) const HELPER: &str = "localhost";

/// More than any game has at once, and few enough to never use up what one process can open.
const MAX_CONNECTIONS: usize = 256;
/// Something listens there, so it only takes long when that is stuck.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

/// Java reaches itself here also when another program has the same port at 127.0.0.1.
const ITSELF: IpAddr = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2));

// What the agent is told.
const REFUSED: u8 = 0;
const CONNECT_YOURSELF: u8 = 1;
const CARRIED: u8 = 2;

#[derive(Deserialize, Serialize)]
struct Setup {
    relay: SavedRelay,
    run: String,
    closed_programs: Vec<PathBuf>,
}

/// The process that carries a sandbox's connections. It ends when this is dropped before it knows
/// which process to look after.
pub(super) struct Helper {
    input: ChildStdin,
}

/// Starts it, from a copy in `folder`. The options are for Java.
pub(super) fn start(
    make_helper: MakeHelper,
    folder: &Path,
    run: &str,
    closed_programs: &[PathBuf],
) -> Result<(Helper, Vec<OsString>)> {
    let setup = Setup {
        relay: SavedRelay::new(),
        run: run.to_owned(),
        closed_programs: closed_programs
            .iter()
            .map(|program| full_path(program))
            .collect(),
    };
    let mut started = start_copy(make_helper, folder, &[HELPER], Stdio::null)?;
    let mut input = started.stdin.take().context("it has no input")?;
    write_line(&mut input, &setup)?;
    Ok((Helper { input }, setup.relay.options("localhost").into()))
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
                closed_programs: setup.closed_programs,
                connections: Semaphore::new(MAX_CONNECTIONS),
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
    closed_programs: Vec<PathBuf>,
    connections: Semaphore,
}

impl ThisComputer {
    /// Answers one question of the agent, and carries the connection if that is the answer.
    pub(super) async fn answer(
        &self,
        mut sandbox: impl AsyncRead + AsyncWrite + Unpin,
    ) -> io::Result<()> {
        let asked = tokio::time::timeout(
            relay::PROVE_TIMEOUT,
            read_address(&mut sandbox),
        )
        .await??;
        // Looked up for each connection: a program can come back on another port.
        let decision = self.decide(asked)?;
        let to = match decision {
            Decision::Refused => None,
            Decision::ConnectYourself(ip) => {
                sandbox.write_u8(CONNECT_YOURSELF).await?;
                write_ip(&mut sandbox, ip).await?;
                return sandbox.flush().await;
            }
            Decision::Carry(to) => Some(to),
        };
        let permit = self.connections.try_acquire().ok();
        let program = match (to, &permit) {
            (Some(to), Some(_)) => {
                tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(to))
                    .await
                    .ok()
                    .and_then(Result::ok)
            }
            _ => None,
        };
        // A closed program can have taken the port since.
        let program = match program {
            Some(program) if self.decide(asked)? == decision => Some(program),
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

    fn decide(&self, asked: SocketAddr) -> io::Result<Decision> {
        let listeners = listeners()?;
        Ok(decide(asked, &listeners, is_ours, |process| {
            self.owner(process)
        }))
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
    Refused,
    /// Windows allows it, or it is not for us.
    ConnectYourself(IpAddr),
    Carry(SocketAddr),
}

struct Listener {
    address: SocketAddr,
    process: u32,
}

fn decide(
    asked: SocketAddr,
    listeners: &[Listener],
    is_ours: impl Fn(IpAddr) -> bool,
    owner: impl Fn(u32) -> Owner,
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
    // Windows gives a connection to who listens at exactly this address, then to who listens at all.
    let rank = |listener: &Listener| match listener.address.ip() {
        at if at == ip => Some(0),
        at if at.is_unspecified() && at.is_ipv4() == ip.is_ipv4() => Some(1),
        // Java listens for both like this.
        at if at.is_unspecified() && at.is_ipv6() => Some(2),
        _ => None,
    };
    let answering = listeners
        .iter()
        .filter(|listener| listener.address.port() == asked.port())
        .filter_map(|listener| Some((rank(listener)?, owner(listener.process))))
        .collect::<Vec<_>>();
    let Some(first) = answering.iter().map(|(rank, _)| *rank).min() else {
        return Decision::Refused;
    };
    let is_first = |wanted| answering.contains(&(first, wanted));
    if is_first(Owner::Itself) || is_first(Owner::Sandbox) {
        Decision::ConnectYourself(ip)
    } else if ip.is_loopback()
        && answering.iter().any(|(_, owner)| *owner == Owner::Itself)
    {
        Decision::ConnectYourself(ITSELF)
    } else if is_first(Owner::Closed) {
        Decision::Refused
    } else {
        Decision::Carry(SocketAddr::new(ip, asked.port()))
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
    let mut table = std::ptr::null_mut();
    // SAFETY: Windows makes the table, and it is freed once.
    unsafe {
        if GetUnicastIpAddressTable(AF_UNSPEC, &mut table) != NO_ERROR {
            return false;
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
            .any(|row| match row.Address.si_family {
                AF_INET => ip == Ipv4Addr::from(row.Address.Ipv4.sin_addr),
                AF_INET6 => ip == Ipv6Addr::from(row.Address.Ipv6.sin6_addr),
                _ => false,
            })
    }
}

async fn read_address(
    from: &mut (impl AsyncRead + Unpin),
) -> io::Result<SocketAddr> {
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
    Ok(SocketAddr::new(ip, from.read_u16().await?))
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

fn listeners() -> io::Result<Vec<Listener>> {
    let port = |port: u32| u16::from_be(port as u16);
    let mut listeners = Vec::new();
    let table = tcp_table(u32::from(AF_INET.0))?;
    // SAFETY: Windows filled it with this table, and the buffer is aligned for more than it needs.
    unsafe {
        let table = table.as_ptr().cast::<MIB_TCPTABLE_OWNER_PID>();
        let rows = (&raw const (*table).table).cast::<MIB_TCPROW_OWNER_PID>();
        for row in
            std::slice::from_raw_parts(rows, (*table).dwNumEntries as usize)
        {
            let ip = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes());
            listeners.push(Listener {
                address: (ip, port(row.dwLocalPort)).into(),
                process: row.dwOwningPid,
            });
        }
    }
    let table = tcp_table(u32::from(AF_INET6.0))?;
    // SAFETY: as above.
    unsafe {
        let table = table.as_ptr().cast::<MIB_TCP6TABLE_OWNER_PID>();
        let rows = (&raw const (*table).table).cast::<MIB_TCP6ROW_OWNER_PID>();
        for row in
            std::slice::from_raw_parts(rows, (*table).dwNumEntries as usize)
        {
            listeners.push(Listener {
                address: (row.ucLocalAddr, port(row.dwLocalPort)).into(),
                process: row.dwOwningPid,
            });
        }
    }
    Ok(listeners)
}

fn tcp_table(family: u32) -> io::Result<Vec<u64>> {
    let mut table = vec![0_u64; 1024];
    loop {
        let mut size = size_of_val(table.as_slice()) as u32;
        // SAFETY: `size` is how much of `table` can be written to.
        let result = unsafe {
            GetExtendedTcpTable(
                Some(table.as_mut_ptr().cast()),
                &mut size,
                false,
                family,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if result == NO_ERROR.0 {
            return Ok(table);
        }
        if result != ERROR_INSUFFICIENT_BUFFER.0 {
            return Err(io::Error::from_raw_os_error(result as i32));
        }
        // More can have come since.
        table.resize((size as usize).div_ceil(size_of::<u64>()) + 256, 0);
    }
}

pub(super) fn look_at(process: u32) -> Option<OwnedHandle> {
    let process = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process)
    };
    super::to_owned_handle(process.ok()?).ok()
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
            |ip| ip.to_string() == "192.168.1.5",
            |process| listeners[process as usize].1,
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
                    Decision::Refused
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
    fn windows_says_who_listens() {
        for address in ["127.0.0.1:0", "[::1]:0"] {
            let program = std::net::TcpListener::bind(address).unwrap();
            let address = program.local_addr().unwrap();
            let found = listeners()
                .unwrap()
                .into_iter()
                .find(|listener| listener.address == address)
                .unwrap();
            assert_eq!(found.process, std::process::id());
        }
        assert!(is_ours(Ipv4Addr::LOCALHOST.into()));
        // Kept for examples in documents, so no computer has it.
        assert!(!is_ours(Ipv4Addr::new(192, 0, 2, 1).into()));
    }
}
