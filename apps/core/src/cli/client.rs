//! Typed calls over Core's local socket, which only `amberite-core` and the owner may open. A call
//! that arrives this way is the owner's, with no token or ticket.

use axum::http::{Request, StatusCode, header};
use color_eyre::eyre::{Result, bail};
use hyper_util::rt::TokioIo;
use rsfx::{
    rpc::{RpcClient, RpcSerialization},
    socket::Socket,
};
use tokio::sync::OnceCell;

use crate::{
    CoreRpcs,
    access::local,
    core_rpcs::CheckHealth,
    daemon::{config, dev, install, paths::Paths, service},
};

pub use super::call::Refused;

/// Core took the connection and closed it without answering, which is how it refuses a user
/// other than the one who set it up, root included.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Closed(pub(super) String);

/// Core could not be reached over the local socket.
#[derive(Debug, thiserror::Error)]
#[error("Amberite Core is not running, or this account may not use it")]
pub struct Unreachable;

/// Something is in the way, and there is one thing to do about it. A terminal shows the two
/// apart: what is wrong, then the next step where every command puts its next step.
#[derive(Debug, thiserror::Error)]
#[error("{what} {next}")]
pub struct Stuck {
    pub what: String,
    pub next: String,
}

/// Why Core does not answer, as far as this user can tell, and the one thing to do next.
pub fn why_unreachable() -> Stuck {
    if let Some(program) = dev::program() {
        let (what, next) = match program {
            dev::Program::StackDown => (
                "The dev stack is not running.".to_owned(),
                "Start it with: vp run dev core",
            ),
            dev::Program::Is(dev::State::Starting) => (
                "Amberite Core is still starting in the dev stack.".to_owned(),
                "Follow it with: devlog",
            ),
            dev::Program::Is(dev::State::Running) => {
                (NOT_ANSWERING_DEV.to_owned(), "See why with: devlog")
            }
            dev::Program::Is(state) => (
                format!("Amberite Core is {state} in the dev stack."),
                "Start it with: core start",
            ),
        };
        return Stuck {
            what,
            next: next.into(),
        };
    }
    let (what, next) = match service::state() {
        service::State::NotRegistered => (
            NOT_SET_UP,
            install::admin_step("Set it up with", "core-cli setup"),
        ),
        service::State::Stopped => {
            (NOT_RUNNING, "Find out why with: core-cli doctor".to_owned())
        }
        service::State::Running => (
            NOT_ANSWERING,
            "Find out why with: core-cli doctor".to_owned(),
        ),
    };
    Stuck {
        what: what.into(),
        next,
    }
}

pub const NOT_SET_UP: &str =
    "Amberite Core is not set up on this computer yet.";
pub const NOT_RUNNING: &str =
    "Amberite Core is set up on this computer, but it is not running.";
pub const NOT_ANSWERING: &str =
    "Amberite Core's service runs, but it does not answer this user.";
const NOT_ANSWERING_DEV: &str =
    "The dev stack runs Amberite Core, but it does not answer.";

/// What to say when Core drops the connection unanswered. That is how it refuses an account
/// other than the owner's, root included, but a Core that stops mid-request looks the same, so
/// the message says what Core does rather than claiming a refusal. Under `sudo` the way out is
/// to run the command without it.
pub(super) fn refused_message() -> String {
    // The pipe itself keeps other users out on Windows: there, this is a Core that died.
    if cfg!(windows) {
        return "Amberite Core stopped answering".into();
    }
    let closed = "Amberite Core closed the connection without answering. It does that for every account but the one that set it up";
    match std::env::var("SUDO_USER") {
        Ok(user) if !user.is_empty() => format!(
            "{closed}, root included: run it again without sudo, as that account (was it {user}?)"
        ),
        _ => format!(
            "{closed}; if that is not this account, use that one. Otherwise see core-cli logs"
        ),
    }
}

/// One connection, opened on the first call.
pub struct Client {
    paths: Paths,
    rpc: OnceCell<RpcClient<CoreRpcs>>,
}

impl Client {
    /// The Core on this machine's data folder, or `CORE_DATA_DIR`'s.
    pub fn new() -> Self {
        Self::at(Paths::new(config::data_dir()))
    }

    /// The Core on the data folder `paths`.
    pub fn at(paths: Paths) -> Self {
        Self {
            paths,
            rpc: OnceCell::new(),
        }
    }

    /// Whether Core answers on its local socket.
    pub async fn is_up(&self) -> bool {
        self.call(CheckHealth {}).await.is_ok()
    }

    /// The RPC connection, opened by upgrading a request to `/rpc`.
    pub(super) async fn rpc(&self) -> Result<&RpcClient<CoreRpcs>> {
        self.rpc.get_or_try_init(|| self.open()).await
    }

    async fn open(&self) -> Result<RpcClient<CoreRpcs>> {
        let stream =
            local::connect(&self.paths).await.map_err(|_| Unreachable)?;
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(connection.with_upgrades());
        let request = Request::get("/rpc")
            .header(header::HOST, "core")
            .header(header::UPGRADE, shared::RPC_PROTOCOL)
            .header(header::CONNECTION, "upgrade")
            .body(http_body_util::Empty::<bytes::Bytes>::new())?;
        // Core drops a connection from an account other than `amberite-core` and the owner without
        // a word, which reads here as a broken pipe or a closed connection.
        let mut response = sender
            .send_request(request)
            .await
            .map_err(|_| Closed(refused_message()))?;
        if response.status() != StatusCode::SWITCHING_PROTOCOLS {
            bail!(
                "Amberite Core answered {} to its RPC socket; it may be older than this core-cli",
                response.status()
            );
        }
        let upgraded = hyper::upgrade::on(&mut response)
            .await
            .map_err(|_| Closed(refused_message()))?;
        Ok(RpcClient::socket(
            Socket::from_stream(TokioIo::new(upgraded)),
            RpcSerialization::Ndjson,
        ))
    }
}
