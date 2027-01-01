//! Brings a sandbox on Linux and macOS to the programs on this computer that it may connect to. Our
//! Java agent listens inside of the sandbox, and passes each connection on to us over named pipes in a
//! folder that no other sandbox can open. `LauncherFolder.java` is the other end.
//!
//! Without this a sandbox would need the network to reach us, and another sandbox could take our port
//! while no launcher runs. A Unix socket would do too, but Java 8 can't open one. Nobody has to prove
//! who they are, because who can open the folder is the sandbox itself, or a program outside of them.

use std::{
    ffi::CString,
    fs, io,
    net::SocketAddr,
    os::unix::{ffi::OsStrExt, fs::PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, BufReader},
    net::{
        TcpStream,
        unix::pipe::{OpenOptions, Receiver, Sender},
    },
    task::JoinSet,
};
use uuid::Uuid;

use super::{carry::carry, unix::cvt};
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
            let mut option = std::ffi::OsString::from(option);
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
    let asked = Opened::new(&relay.folder.join(ASK))
        .context("opening the pipe of the sandbox")?;
    let mut task = JoinSet::new();
    task.spawn(relay.run(asked));
    Ok(task)
}

impl SavedRelay {
    async fn run(self, asked: Opened) {
        // Without a writer of our own, it ends each time that nobody asks.
        let Opened {
            reader,
            writer: _ours,
        } = asked;
        let mut asked = BufReader::new(reader);
        let mut connections = JoinSet::new();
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
            while connections.try_join_next().is_some() {}
            if connections.len() >= MAX_CONNECTIONS {
                connections.join_next().await;
            }
            let relay = self.clone();
            connections.spawn(async move {
                if let Err(err) = relay.connect(name).await {
                    tracing::debug!("a sandbox's connection ended: {err}");
                }
            });
        }
    }

    async fn connect(self, name: Uuid) -> io::Result<()> {
        let meeting = Meeting::new(&self.folder, name)?;
        let (sandbox, port) =
            tokio::time::timeout(OPENS_WITHIN, meeting.opened()).await??;
        let program = self
            .programs
            .iter()
            .find(|program| program.inside.port() == port)
            .ok_or(io::ErrorKind::PermissionDenied)?;
        carry(sandbox, TcpStream::connect(program.real).await?).await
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
        // The agent looks for the second one, and then expects both.
        let (from_sandbox, out) = make("out")?;
        let (to_sandbox, in_) = make("in")?;
        Ok(Self {
            from_sandbox,
            to_sandbox,
            _files: [out, in_],
        })
    }

    /// Waits until the sandbox has opened both, which it has when it says which port it wants.
    async fn opened(
        mut self,
    ) -> io::Result<(impl AsyncRead + AsyncWrite + Unpin, u16)> {
        let port = self.from_sandbox.reader.read_u16().await?;
        // From here on each side sees when the other one closes.
        let stream =
            tokio::io::join(self.from_sandbox.reader, self.to_sandbox.writer);
        Ok((stream, port))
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
