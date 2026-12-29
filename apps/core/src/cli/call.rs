//! The CLI's typed calls to Core, and what it says when Core refuses one.

use color_eyre::eyre::{Report, Result, eyre};
use rsfx::rpc::{
    Member, Rpc, RpcClientError, RpcError, RpcStream, Streaming, Unary,
};
use serde::Serialize;
use serde_json::Value;

use super::{Client, client::Closed};
use crate::CoreRpcs;

/// Core refused a call with one of its typed errors.
#[derive(Debug, thiserror::Error)]
#[error("{description}")]
pub struct Refused {
    /// The error's `_tag`, such as `ServerNotFound`.
    pub tag: String,
    pub description: String,
}

impl Refused {
    /// The code `--json` prints, as Core's errors had it before they were typed.
    pub fn code(&self) -> String {
        let code = match self.tag.as_str() {
            "NotFound" | "ServerNotFound" => "not_found",
            "InvalidInput" | "InvalidName" => "invalid_input",
            "SessionEnded" => "invalid_credentials",
            "Forbidden" => "forbidden",
            "EulaNotAccepted" => "eula_not_accepted",
            "NoPorts" => "no_ports",
            "Conflict" | "ServerBusy" | "PairingUnavailable"
            | "UpdateUnavailable" => "conflict",
            _ => "internal_error",
        };
        code.to_owned()
    }
}

impl Client {
    /// Call `payload`'s RPC and wait for its answer.
    pub async fn call<R>(&self, payload: R) -> Result<R::Success>
    where
        R: Rpc<Kind = Unary> + Member<CoreRpcs>,
        R::Failure: Serialize,
    {
        self.rpc().await?.call(payload).await.map_err(refused)
    }

    /// Call `payload`'s streaming RPC.
    pub async fn stream<R>(
        &self,
        payload: R,
    ) -> Result<RpcStream<R::Success, R::Failure>>
    where
        R: Rpc<Kind = Streaming> + Member<CoreRpcs>,
    {
        Ok(self.rpc().await?.stream(payload))
    }
}

/// How the CLI reports a call that failed.
pub fn refused<E: Serialize>(error: RpcError<E>) -> Report {
    match error {
        RpcError::Failure(error) => {
            let value = serde_json::to_value(&error).unwrap_or_default();
            Refused {
                tag: value["_tag"].as_str().unwrap_or_default().to_owned(),
                description: describe(&value),
            }
            .into()
        }
        RpcError::Defect(defect) => eyre!("{defect}"),
        RpcError::Interrupted => {
            eyre!("Amberite Core stopped before it answered")
        }
        RpcError::Client(RpcClientError::Closed) => {
            Closed(super::client::refused_message()).into()
        }
        RpcError::Client(error) => eyre!(error),
    }
}

/// A typed error as a sentence: its message or detail, or what its tag means.
fn describe(error: &Value) -> String {
    let field = |name: &str| error[name].as_str().map(str::to_owned);
    if let Some(text) = field("message").or_else(|| field("detail")) {
        return text;
    }
    let server = field("serverId").unwrap_or_default();
    match error["_tag"].as_str().unwrap_or_default() {
        "ServerNotFound" => format!("there is no server {server}"),
        "ServerBusy" => match error["state"].as_str().unwrap_or_default() {
            "running" => "the server is already running",
            "notRunning" => "the server is not running",
            "starting" => "the server is still starting",
            "installing" => "the server is installing; it can start once that is done",
            "backingUp" => {
                "a backup is copying the server's world; stop or restart it once the backup is done"
            }
            _ => {
                "Core cannot reach this server's shim, so the server keeps running on its own. Stop it from the game, then start it again"
            }
        }
        .to_owned(),
        "EulaNotAccepted" => "accept the Minecraft EULA (https://aka.ms/MinecraftEULA) first, in Amberite or with core-cli start <server> --accept-eula".to_owned(),
        "NoPorts" => "Core is out of server ports".to_owned(),
        "PairingUnavailable" => match error["reason"].as_str() {
            Some("paired") => "This Core is already paired. To pair it with another account, remove it in Amberite under Settings, Cores, first.".to_owned(),
            _ => "Core could not get a new code from Amberite yet. It keeps trying: run core-cli login in a minute. core-cli logs says why.".to_owned(),
        },
        "InvalidName" => "a name has 1 to 64 characters".to_owned(),
        "FreshTicketNeeded" => "sign in again in Amberite to confirm this".to_owned(),
        tag => format!("Amberite Core refused: {tag}"),
    }
}
