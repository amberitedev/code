//! A Core's `/events` socket: what a client sends, and the [`CoreEvent`]s and console lines the
//! Core answers with for the topics it subscribed to.

use serde::{Deserialize, Serialize};

use crate::ApiError;

/// A stream of events a socket can subscribe to.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Topic {
    /// A server's console lines, as `log` events, starting with its last 200.
    Console { id: String },
    /// A server's power state, starting with the current one, and its changes.
    Server { id: String },
    /// Every server's power state, starting with each current one, and their changes: what a list
    /// of servers shows.
    Servers,
    /// A server's backup progress.
    Backups { id: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Subscribe { topic: Topic },
    Unsubscribe { topic: Topic },
}

/// What the Core sends on `/events`, beside console lines, which are `log` events. The payloads are
/// Modrinth Hosting's server socket events (`Archon.Websocket.v0`), with the server they are about.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum CoreEvent {
    PowerState {
        server: String,
        state: PowerState,
    },
    /// How many seconds a running server has been up.
    Uptime {
        server: String,
        uptime: u64,
    },
    /// Times are Unix seconds: numbers, as Kyros sends them.
    BackupProgress {
        server: String,
        id: String,
        task: BackupTask,
        state: BackupTaskState,
        progress: f64,
        start_time: Option<i64>,
        finish_time: Option<i64>,
    },
    /// What a server's `Server` shows from the Core changed: an install, the end of a run, or the
    /// instance it follows. Fetch it again. Edits to its instance reach clients through the
    /// engine's instance list instead.
    ServerChanged {
        server: String,
    },
    /// A long op ended, sent to every socket. `error` is null when it succeeded.
    OpEnded {
        op: String,
        error: Option<ApiError>,
    },
    /// This socket fell behind and lost events: refetch what is shown.
    Resync,
    /// A subscription was refused, as the topic's routes would be: `not_found` for a server that
    /// does not exist. The topic gets no events.
    SubscribeFailed {
        topic: Topic,
        error: ApiError,
    },
}

/// Mirrors Archon.Websocket.v0.PowerState.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum PowerState {
    Running,
    Stopped,
    Starting,
    Stopping,
    Crashed,
}

/// Mirrors Archon.Websocket.v0.BackupTask.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum BackupTask {
    Create,
    Restore,
}

/// Mirrors Archon.Websocket.v0.BackupState.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum BackupTaskState {
    Ongoing,
    Done,
    Failed,
}

#[cfg(test)]
pub(super) fn ts_types() -> Vec<String> {
    use ts_rs::TS;

    let cfg = crate::ts::config();
    vec![
        Topic::decl(&cfg),
        ClientMessage::decl(&cfg),
        CoreEvent::decl(&cfg),
        PowerState::decl(&cfg),
        BackupTask::decl(&cfg),
        BackupTaskState::decl(&cfg),
    ]
}
