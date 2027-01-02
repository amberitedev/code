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
pub(super) const PROVE_TIMEOUT: Duration = Duration::from_secs(5);
const LISTEN_AGAIN: Duration = Duration::from_millis(100);

/// What a sandbox knows of its relay from the start, so that another run can be it.
#[derive(Clone, Deserialize, Serialize)]
pub struct SavedRelay {
    /// Of the pipes.
    name: String,
    token: String,
}

/// Runs for as long as what it returns is kept. The options are for Java, which needs the token too.
pub(super) fn start(
    run: &str,
    programs: &LocalPrograms,
) -> Result<(JoinSet<()>, SavedRelay, Vec<OsString>)> {
    let saved = SavedRelay::new();
    let addresses = programs
        .programs
        .iter()
        .map(|program| program.inside.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let options = vec![
        saved.pipe_option("relay"),
        format!("-Dmodrinth.sandboxagent.relay.addresses={addresses}").into(),
    ];

    let first = saved.listen(run).context("making a pipe for the sandbox")?;
    let relay = Relay {
        saved: saved.clone(),
        run: run.to_owned(),
        target: Target::Programs(programs.programs.clone()),
    };
    let mut task = JoinSet::new();
    task.spawn(relay.run(first));
    Ok((task, saved, options))
}

/// Brings a sandbox that an earlier run started to one program, which it knows as `port`.
pub(super) fn resume(
    saved: SavedRelay,
    run: &str,
    port: u16,
    program: SocketAddr,
) -> JoinSet<()> {
    let relay = Relay {
        saved,
        run: run.to_owned(),
        target: Target::Programs(vec![LocalProgram {
            real: program,
            inside: (Ipv4Addr::LOCALHOST, port).into(),
        }]),
    };
    let mut task = JoinSet::new();
    task.spawn(async move {
        let first = relay.take_name().await;
        relay.run(first).await;
    });
    task
}

fn random() -> String {
    format!("{:032x}", rand::rng().random::<u128>())
}

impl SavedRelay {
    pub(super) fn new() -> Self {
        Self {
            name: format!("copal-sandbox-{}", random()),
            token: random(),
        }
    }

    pub(super) fn listen(&self, run: &str) -> io::Result<Pipe> {
        Pipe::listen(&self.name, run)
    }

    /// For Java. `kind` is which part of the agent uses it.
    pub(super) fn pipe_option(&self, kind: &str) -> OsString {
        format!("-Dmodrinth.sandboxagent.{kind}.pipe={}", self.name).into()
    }

    /// The secret one.
    pub(super) fn token_option(&self, kind: &str) -> OsString {
        format!("-Dmodrinth.sandboxagent.{kind}.token={}", self.token).into()
    }
}

#[derive(Clone)]
pub(super) struct Relay {
    pub(super) saved: SavedRelay,
    /// The capability of this one sandbox, which opens its pipes.
    pub(super) run: String,
    pub(super) target: Target,
}

#[derive(Clone)]
pub(super) enum Target {
    Programs(Vec<LocalProgram>),
    ThisComputer(Arc<ThisComputer>),
}

impl Relay {
    /// Each connection has a pipe of its own, all by the same name. There is always one open, because
    /// everyone on this computer can list the pipes there are, and take a name that is free.
    pub(super) async fn run(self, mut pipe: Pipe) {
        let mut connections = JoinSet::new();
        loop {
            let opened = async {
                let sandbox = pipe.opened().await?;
                // The name can't be taken anew before all connections are gone, so never let go of it.
                let next = loop {
                    match Pipe::listen_again(&self.saved.name, &self.run) {
                        Ok(next) => break next,
                        Err(err) => tracing::debug!("no next pipe: {err}"),
                    }
                    tokio::time::sleep(LISTEN_AGAIN).await;
                };
                io::Result::Ok((sandbox, next))
            };
            let sandbox = match opened.await {
                Ok((sandbox, next)) => {
                    pipe = next;
                    sandbox
                }
                Err(err) => {
                    tracing::debug!("a pipe did not reach the sandbox: {err}");
                    pipe = self.take_name().await;
                    continue;
                }
            };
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

    /// It can take a moment before Windows has let go of the ones before.
    async fn take_name(&self) -> Pipe {
        loop {
            match self.saved.listen(&self.run) {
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
        let SavedRelay { name, token } = &self.saved;
        tokio::time::timeout(
            PROVE_TIMEOUT,
            prove(&mut sandbox, name.as_bytes(), token),
        )
        .await??;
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
