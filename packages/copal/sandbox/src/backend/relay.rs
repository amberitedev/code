//! Brings a sandbox on Linux and macOS to the programs on this computer that it may connect to. Our
//! Java agent listens inside of the sandbox, and passes each connection on to us over named pipes in a
//! folder that no other sandbox can open. `LauncherFolder.java` is the other end.
//!
//! Without this a sandbox would need the network to reach us, and another sandbox could take our port
//! while no launcher runs. A Unix socket would do too, but Java 8 can't open one. Nobody has to prove
//! who they are, because who can open the folder is the sandbox itself, or a program outside of them.

use std::{
    ffi::{CString, OsString},
    fs,
    io::{self, Cursor, Read, Write},
    net::{Shutdown, SocketAddr},
    os::unix::{
        ffi::OsStrExt,
        fs::{OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    net::{
        TcpStream,
        unix::pipe::{OpenOptions, Receiver, Sender},
    },
    sync::{OwnedSemaphorePermit, Semaphore},
    task::JoinSet,
};
use uuid::Uuid;

use super::unix::cvt;
use crate::{
    SandboxCommand,
    local_programs::LocalProgram,
    minecraft::{JAVA_AGENT_JVM_ARGUMENT, create_sandbox_agent},
};

/// More than a game needs, and few enough to leave the others some of what this program can open.
const MAX_CONNECTIONS: usize = 16;
/// The agent opens both pipes as soon as it sees them.
const OPENS_WITHIN: Duration = Duration::from_secs(5);

/// The pipe that the agent asks for a connection with, by the name that the connection gets.
const ASK: &str = "ask";
const LONGEST_NAME: u64 = uuid::fmt::Hyphenated::LENGTH as u64 + 1;

/// The start of every option that is only for our agents.
const OURS: &[u8] = b"-Dmodrinth.";
/// What `CommandLine.java` reads, and its name.
const COMMAND_LINE: &str = "command-line";
const COMMAND_LINE_CLASS: &str = "com.modrinth.sandboxagent.CommandLine";

/// What a sandbox knows of its relay from the start, so that another run can be it.
#[derive(Clone, Deserialize, Serialize)]
pub struct SavedRelay {
    folder: PathBuf,
    pub(super) programs: Vec<LocalProgram>,
}

/// Before the sandbox runs. Dropping it deletes the folder.
pub(super) struct Started {
    pub folder: TempDir,
    pub saved: SavedRelay,
    /// Runs for as long as this is kept.
    pub task: JoinSet<()>,
}

/// Makes the folder in `parent`, and tells Java about it. The sandbox has to be let into the folder, to
/// read and write what is in it but to change nothing else. `None` when the command has no local programs.
///
/// Has to be called inside of a Tokio runtime.
pub(super) fn start(
    command: &mut SandboxCommand,
    parent: &Path,
) -> Result<Option<Started>> {
    let programs = std::mem::take(&mut command.local_programs).programs;
    if programs.is_empty() {
        return Ok(None);
    }
    ensure!(
        command.is_jvm,
        "only our Java agent can bring a sandbox to a local program"
    );
    let folder = tempfile::Builder::new()
        .prefix("modrinth-sandbox-relay-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
        .context("making a folder for the sandbox's connections")?;
    make_pipe(&folder.path().join(ASK))
        .context("making a pipe for the sandbox")?;
    // The program can change this copy on macOS, but only for itself
    let agent = create_sandbox_agent(folder.path())
        .context("writing the Java agent")?;

    if cfg!(target_os = "macos") {
        hide_secrets(command, folder.path())
            .context("writing what Java starts with")?;
    }

    let addresses = programs
        .iter()
        .map(|program| program.inside.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let options = [
        (format!("{JAVA_AGENT_JVM_ARGUMENT}:"), agent.as_os_str()),
        (
            "-Dmodrinth.sandboxagent.relay.folder=".to_owned(),
            folder.path().as_os_str(),
        ),
        (
            "-Dmodrinth.sandboxagent.relay.addresses=".to_owned(),
            addresses.as_ref(),
        ),
    ];
    command.args.splice(
        0..0,
        options.map(|(option, value)| {
            let mut option = OsString::from(option);
            option.push(value);
            option.into()
        }),
    );

    let saved = SavedRelay {
        folder: folder.path().to_path_buf(),
        programs,
    };
    let task = serve(saved.clone())?;
    Ok(Some(Started {
        folder,
        saved,
        task,
    }))
}

/// Every program on macOS can read the command line of each other one, and no rule of a sandbox changes
/// that. So our own options, the main class and what that gets go into the folder instead: the secrets
/// of a game are among them.
#[expect(
    clippy::disallowed_methods,
    reason = "nobody reads it if this program ends before it starts the sandbox"
)]
fn hide_secrets(command: &mut SandboxCommand, folder: &Path) -> io::Result<()> {
    let main = command
        .args
        .split_off(command.args.len() - command.java_main_args);
    let (ours, options): (Vec<_>, Vec<_>) = std::mem::take(&mut command.args)
        .into_iter()
        .partition(|option| option.as_os_str().as_bytes().starts_with(OURS));
    command.args = options;
    if !main.is_empty() {
        command.args.push(COMMAND_LINE_CLASS.into());
    }
    let ours = ours
        .iter()
        .map(|option| &option.as_os_str().as_bytes()[2..]);
    let main = main.iter().map(|arg| arg.as_os_str().as_bytes());
    let all: Vec<_> = ours.chain([&b""[..]]).chain(main).collect();
    fs::write(folder.join(COMMAND_LINE), all.join(&0))
}

/// Brings a sandbox that an earlier run started to one program, which had the port `known` in that run.
pub(super) fn resume(
    saved: &SavedRelay,
    known: u16,
    program: SocketAddr,
) -> Result<JoinSet<()>> {
    let programs = saved
        .programs
        .iter()
        .filter(|before| before.real.port() == known)
        .map(|before| LocalProgram {
            real: program,
            inside: before.inside,
        })
        .collect();
    serve(SavedRelay {
        folder: saved.folder.clone(),
        programs,
    })
}

fn serve(relay: SavedRelay) -> Result<JoinSet<()>> {
    let ask = relay.folder.join(ASK);
    let asked = Opened::new(&ask).context("opening the pipe of the sandbox")?;
    let waiting =
        read_waiting(&ask).context("reading the pipe of the sandbox")?;
    let mut task = JoinSet::new();
    task.spawn(relay.run(waiting, asked));
    Ok(task)
}

/// The last ones that asked while no launcher ran. The agent has no more at once, and the ones before have
/// given up. Another sandbox can have it ask so often that answering each would take minutes.
fn read_waiting(ask: &Path) -> io::Result<Vec<u8>> {
    // The most that Linux lets a pipe hold.
    let mut waiting = vec![0; 1 << 20];
    let read = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(ask)?
        .read(&mut waiting);
    let length = match read {
        Err(err) if err.kind() == io::ErrorKind::WouldBlock => 0,
        read => read?,
    };
    waiting.truncate(length);
    let last = MAX_CONNECTIONS * LONGEST_NAME as usize;
    Ok(waiting.split_off(length.saturating_sub(last)))
}

impl SavedRelay {
    async fn run(self, waiting: Vec<u8>, asked: Opened) {
        // Without a writer of our own, it ends each time that nobody asks.
        let Opened {
            reader,
            writer: _ours,
        } = asked;
        let mut asked =
            BufReader::new(AsyncReadExt::chain(Cursor::new(waiting), reader));
        let connections = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        let mut opening = JoinSet::new();
        loop {
            let mut line = Vec::new();
            let read = (&mut asked)
                .take(LONGEST_NAME)
                .read_until(b'\n', &mut line)
                .await;
            if let Err(err) = read {
                tracing::error!("a sandbox can't ask for anything: {err}");
                return;
            }
            // Anything else is not from our agent. The next name still starts after a line break.
            let Some(name) = line
                .strip_suffix(b"\n")
                .and_then(|name| Uuid::try_parse_ascii(name).ok())
            else {
                continue;
            };
            while opening.try_join_next().is_some() {}
            let Ok(permit) = Arc::clone(&connections).acquire_owned().await
            else {
                return;
            };
            let relay = self.clone();
            opening.spawn(async move {
                if let Err(err) = relay.connect(name, permit).await {
                    tracing::warn!("a sandbox could not connect: {err}");
                }
            });
        }
    }

    async fn connect(
        self,
        name: Uuid,
        permit: OwnedSemaphorePermit,
    ) -> io::Result<()> {
        let meeting = Meeting::new(&self.folder, name)?;
        let (from_sandbox, to_sandbox, port) =
            tokio::time::timeout(OPENS_WITHIN, meeting.opened()).await??;
        let program = self
            .programs
            .iter()
            .find(|program| program.inside.port() == port)
            .ok_or(io::ErrorKind::PermissionDenied)?;
        let program = TcpStream::connect(program.real).await?;
        program.set_nodelay(true)?;
        let program = program.into_std()?;
        program.set_nonblocking(false)?;
        // Not one of Tokio's: a program that ends would wait for those.
        std::thread::Builder::new()
            .name("sandbox relay".into())
            .spawn(move || {
                let _permit = permit;
                carry(from_sandbox, to_sandbox, program);
            })?;
        Ok(())
    }
}

/// Passes on everything until both sides are done. On threads, because macOS doesn't tell Tokio when the
/// other side of a pipe closes it, and does tell a thread that waits for it.
fn carry(
    from_sandbox: fs::File,
    to_sandbox: fs::File,
    program: std::net::TcpStream,
) {
    std::thread::scope(|scope| {
        let asks = std::thread::Builder::new().spawn_scoped(scope, || {
            _ = copy(&from_sandbox, &program);
            _ = program.shutdown(Shutdown::Write);
        });
        if asks.is_err() {
            // A sandbox can use up the threads of this user.
            return;
        }
        // The agent closes the other pipe once this one ends.
        let to_sandbox = to_sandbox;
        _ = copy(&program, &to_sandbox);
        _ = program.shutdown(Shutdown::Both);
    });
}

/// Not [`io::copy`]: on Linux that has the kernel do it, which locks the pipe while it waits for the
/// program. Java then can't read what is in there already.
fn copy(mut from: impl Read, mut to: impl Write) -> io::Result<()> {
    let mut chunk = [0; 8192];
    loop {
        match from.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(read) => to.write_all(&chunk[..read])?,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
}

/// Two pipes for one connection.
struct Meeting {
    from_sandbox: Opened,
    to_sandbox: Opened,
    _files: [File; 2],
}

/// Both ends of a pipe. One that nobody else has open yet would have ended already for us.
struct Opened {
    reader: Receiver,
    writer: Sender,
}

/// Deleted when dropped. The pipe itself stays for whoever has it open.
struct File(PathBuf);

impl Meeting {
    fn new(folder: &Path, name: Uuid) -> io::Result<Self> {
        let make = |end: &str| {
            let file = File(folder.join(format!("{name}-{end}")));
            make_pipe(&file.0)?;
            io::Result::Ok((Opened::new(&file.0)?, file))
        };
        let (from_sandbox, out) = make("out")?;
        let (to_sandbox, mut in_) = make("new")?;
        // The agent looks for this one, and then waits until both are open here.
        let seen = folder.join(format!("{name}-in"));
        fs::rename(&in_.0, &seen)?;
        in_.0 = seen;
        Ok(Self {
            from_sandbox,
            to_sandbox,
            _files: [out, in_],
        })
    }

    /// Waits until the sandbox has opened both, which it has when it says which port it wants.
    async fn opened(mut self) -> io::Result<(fs::File, fs::File, u16)> {
        let port = self.from_sandbox.reader.read_u16().await?;
        // The spare ends close here, so that each side sees when the other one closes.
        Ok((
            self.from_sandbox.reader.into_blocking_fd()?.into(),
            self.to_sandbox.writer.into_blocking_fd()?.into(),
            port,
        ))
    }
}

impl Opened {
    fn new(pipe: &Path) -> io::Result<Self> {
        let options = OpenOptions::new();
        // Only works in this order.
        Ok(Self {
            reader: options.open_receiver(pipe)?,
            writer: options.open_sender(pipe)?,
        })
    }
}

impl Drop for File {
    fn drop(&mut self) {
        _ = fs::remove_file(&self.0);
    }
}

fn make_pipe(path: &Path) -> io::Result<()> {
    let path = CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: the path ends in a zero, and lives until this returns.
    cvt(unsafe { libc::mkfifo(path.as_ptr(), 0o600) })?;
    Ok(())
}
