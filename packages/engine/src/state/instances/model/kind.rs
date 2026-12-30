use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use shared::Side;

/// What an instance is. Set when it is made, and never changed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstanceKind {
    Client(ClientConfig),
    Server(ServerConfig),
}

impl InstanceKind {
    /// The half of Minecraft the instance runs.
    pub fn side(&self) -> Side {
        match self {
            Self::Client(_) => Side::Client,
            Self::Server(_) => Side::Server,
        }
    }

    pub fn is_client(&self) -> bool {
        matches!(self, Self::Client(_))
    }

    pub fn is_server(&self) -> bool {
        matches!(self, Self::Server(_))
    }

    /// The kind stored as `kind`, with the instance's row of `instance_servers` as JSON.
    pub(crate) fn from_stored(
        kind: &str,
        server: Option<&str>,
    ) -> crate::Result<Self> {
        match (kind, server) {
            ("client", None) => Ok(Self::Client(ClientConfig {})),
            ("server", Some(server)) => {
                Ok(Self::Server(serde_json::from_str(server)?))
            }
            _ => Err(super::unknown_value("instance kind", kind)),
        }
    }
}

/// What only a player's instance has: nothing yet.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientConfig {}

/// What only a server has, as its row of `instance_servers` holds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerConfig {
    /// No two servers of an engine have the same.
    pub port: u16,
    pub memory_mb: u32,
    /// The server's own JVM flags, `None` for the ones the host tunes.
    pub java_args: Option<Vec<String>>,
    /// `None` is the Java the host manages for the Minecraft version.
    pub java_path: Option<String>,
    pub auto_start: AutoStart,
    pub access_state: AccessState,
    pub priority_order: i64,
    #[serde(with = "chrono::serde::ts_seconds_option")]
    pub eula_accepted_at: Option<DateTime<Utc>>,
}

impl ServerConfig {
    /// A new server on `port`, with nothing chosen.
    pub fn new(port: u16) -> Self {
        Self {
            port,
            memory_mb: 2048,
            java_args: None,
            java_path: None,
            auto_start: AutoStart::Never,
            access_state: AccessState::Closed,
            priority_order: 0,
            eula_accepted_at: None,
        }
    }
}

/// When a server starts by itself.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum AutoStart {
    Never,
    OnAppOpen,
    OnBoot,
}

/// Whether the owner has the server open for play. Not who may join, nor whether it runs now.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum AccessState {
    Open,
    Closed,
}

/// Why an instance's servers keep it from a change, or a link is not made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ServerLinkError {
    #[error("the instance has servers: delete or unlink them first")]
    HasServers,
    #[error("only a server links to an instance")]
    NotAServer,
    #[error("a server links only to a player's instance")]
    NotAClient,
}
