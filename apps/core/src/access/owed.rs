//! The calls Core owes the backend, which `sync` stores in `backend_owed` and retries until they
//! land (see [`super::sync::owe`]).

use serde::{Deserialize, Serialize};

/// A call Core still owes the backend, stored as JSON in `backend_owed.call` and retried with
/// backoff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum OwedCall {
    /// `DeleteServerShare`: the own share of a server that was deleted.
    DeleteShare { share_id: String },
    /// `ForgetPlayers`: the server is gone, and with `share_id` its share.
    ForgetPlayers {
        server_id: String,
        share_id: Option<String>,
    },
    /// `ReportState` with the state at the time it is sent.
    ReportState,
    /// `ReportStorage` with the store's holdings at the time it is sent.
    ReportStorage,
}
