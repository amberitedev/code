//! Brings a sandbox to the programs on this computer that it may connect to, without the permission
//! of an administrator that Windows asks for. Our Java agent listens inside of the sandbox, and
//! passes each connection on to us over a pipe that only this sandbox can open. `Relay.java` is the
//! other end.

use std::{
    ffi::OsString,
    io,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result};
use copal_run::{Pipe, prove};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
    task::JoinSet,
};

use super::localhost::ThisComputer;
use crate::{LocalPrograms, local_programs::LocalProgram};

/// More than a game needs, and few enough to leave the others some of what this program can open.
const MAX_CONNECTIONS: usize = 16;
/// The agent keeps trying for longer than another program can hold a pipe with this.
pub(super) const PROVE_TIMEOUT: Duration = Duration::from_secs(5);
const LISTEN_AGAIN: Duration = Duration::from_millis(100);

/// What a sandbox knows of its relay from the start, so that another run can be it.
#[derive(Clone, Deserialize, Serialize)]
pub struct SavedRelay {
    /// The first pipe. The agent comes back to it when it finds nobody at the next one.
    name: String,
    token: String,
}

/// Runs for as long as what it returns is kept. The options are for Java.
pub(super) fn start(
    label: &str,
    programs: &LocalPrograms,
) -> Result<(JoinSet<()>, SavedRelay, Vec<OsString>)> {
    let saved = SavedRelay {
        name: random_name(),
        token: random(),
    };
    let addresses = programs
        .programs
        .iter()
        .map(|program| program.inside.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let options = [
        format!("-Dmodrinth.sandboxagent.relay.pipe={}", saved.name),
        format!("-Dmodrinth.sandboxagent.relay.token={}", saved.token),
        format!("-Dmodrinth.sandboxagent.relay.addresses={addresses}"),
    ];

    let first = Pipe::listen(&saved.name, label)
        .context("making a pipe for the sandbox")?;
    let relay = Relay {
        token: saved.token.clone(),
        label: label.to_owned(),
        target: Target::Programs(programs.programs.clone()),
    };
    let mut task = JoinSet::new();
    task.spawn(relay.run(first, saved.name.clone()));
    Ok((task, saved, options.map(Into::into).into()))
}

/// Brings a sandbox that an earlier run started to one program, which it knows as `port`.
pub(super) fn resume(
    saved: SavedRelay,
    label: &str,
    port: u16,
    program: SocketAddr,
) -> JoinSet<()> {
    let relay = Relay {
        token: saved.token,
        label: label.to_owned(),
        target: Target::Programs(vec![LocalProgram {
            real: program,
            inside: (Ipv4Addr::LOCALHOST, port).into(),
        }]),
    };
    let mut task = JoinSet::new();
    task.spawn(async move {
        let first = relay.listen_again(&saved.name).await;
        relay.run(first, saved.name).await;
    });
    task
}

pub(super) fn random() -> String {
    format!("{:032x}", rand::rng().random::<u128>())
}

/// Always as long, which the agent counts on.
pub(super) fn random_name() -> String {
    format!("copal-sandbox-{}", random())
}

#[derive(Clone)]
pub(super) struct Relay {
    pub(super) token: String,
    pub(super) label: String,
    pub(super) target: Target,
}

#[derive(Clone)]
pub(super) enum Target {
    Programs(Vec<LocalProgram>),
    ThisComputer(Arc<ThisComputer>),
}

impl Relay {
    /// Each connection has a pipe of its own.
    pub(super) async fn run(self, mut pipe: Pipe, mut name: String) {
        let mut connections = JoinSet::new();
        loop {
            let (sandbox, next) = match self.welcome(pipe, &name).await {
                Ok(welcomed) => welcomed,
                Err(err) => {
                    tracing::debug!("a pipe did not reach the sandbox: {err}");
                    // The only name that the agent knows.
                    pipe = self.listen_again(&name).await;
                    continue;
                }
            };
            (pipe, name) = next;
            while connections.try_join_next().is_some() {}
            if connections.len() >= MAX_CONNECTIONS
                && matches!(self.target, Target::Programs(_))
            {
                connections.join_next().await;
            }
            let relay = self.clone();
            connections.spawn(async move {
                if let Err(err) = relay.connect(sandbox).await {
                    tracing::debug!("a sandbox's connection ended: {err}");
                }
            });
        }
    }

    /// Gives the connection and the next pipe. Its name is told only to who has proven itself, because
    /// everyone on this computer can list the pipes there are, and take a name they can guess.
    async fn welcome(
        &self,
        pipe: Pipe,
        name: &str,
    ) -> io::Result<(
        impl AsyncRead + AsyncWrite + Unpin + Send + use<>,
        (Pipe, String),
    )> {
        let mut sandbox = pipe.opened().await?;
        tokio::time::timeout(PROVE_TIMEOUT, async {
            prove(&mut sandbox, name.as_bytes(), &self.token).await?;
            let next = random_name();
            let pipe = Pipe::listen(&next, &self.label)?;
            sandbox.write_all(next.as_bytes()).await?;
            sandbox.flush().await?;
            Ok((sandbox, (pipe, next)))
        })
        .await?
    }

    /// It can take a moment before Windows has let go of the one before.
    async fn listen_again(&self, name: &str) -> Pipe {
        loop {
            match Pipe::listen(name, &self.label) {
                Ok(pipe) => return pipe,
                Err(err) => tracing::debug!("a pipe is still there: {err}"),
            }
            tokio::time::sleep(LISTEN_AGAIN).await;
        }
    }

    async fn connect(
        self,
        mut sandbox: impl AsyncRead + AsyncWrite + Unpin,
    ) -> io::Result<()> {
        let programs = match self.target {
            Target::Programs(programs) => programs,
            Target::ThisComputer(computer) => {
                return computer.answer(sandbox).await;
            }
        };
        let port =
            tokio::time::timeout(PROVE_TIMEOUT, sandbox.read_u16()).await??;
        let program = programs
            .iter()
            .find(|program| program.inside.port() == port)
            .ok_or(io::ErrorKind::PermissionDenied)?;
        carry(sandbox, TcpStream::connect(program.real).await?).await
    }
}

pub(super) async fn carry(
    sandbox: impl AsyncRead + AsyncWrite + Unpin,
    program: TcpStream,
) -> io::Result<()> {
    program.set_nodelay(true)?;
    let (mut from_program, mut to_program) = program.into_split();
    let (mut from_sandbox, mut to_sandbox) = tokio::io::split(sandbox);
    let ask = async {
        _ = tokio::io::copy(&mut from_sandbox, &mut to_program).await;
        _ = to_program.shutdown().await;
    };
    let answer = async {
        tokio::io::copy(&mut from_program, &mut to_sandbox).await?;
        to_sandbox.flush().await
    };
    // The sandbox sees the end only once the whole pipe is dropped, so the program decides it.
    tokio::pin!(answer);
    tokio::select! {
        ended = &mut answer => ended,
        () = ask => answer.await,
    }
}
