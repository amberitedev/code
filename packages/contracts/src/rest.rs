//! The backend's shapes that the App's, the engine's and a Core's REST routes still carry, in their
//! REST spelling. The backend's own contract is `src/backend.ts`; each side converts at the
//! boundary.

use std::net::SocketAddr;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// A friendship or a pending request. As in labrinth, `id` is the recipient and `friend_id` the
/// sender.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct UserFriend {
    pub id: String,
    pub friend_id: String,
    pub accepted: bool,
    pub created: DateTime<Utc>,
}

/// A device that wants a direct connection to a Core.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct Dialer {
    /// SHA-256 of the certificate it will show, lowercase hex.
    pub id: String,
    /// Where it might be reached, `ip:port` on UDP, best first. At most eight.
    pub candidates: Vec<SocketAddr>,
}

/// A file of a modpack that members do not get: by its Modrinth version, or, for a file Modrinth
/// does not know, by its folder and file name.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RemovedFile {
    Version { version_id: String },
    Path { parent: String, filename: String },
}

/// A friend's presence: what they play.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct UserStatus {
    pub user_id: String,
    pub profile_name: Option<String>,
    pub last_update: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct UserIds {
    pub user_ids: Vec<String>,
}

#[cfg(test)]
pub(crate) fn ts_types() -> Vec<String> {
    use ts_rs::TS;

    let cfg = crate::ts::config();
    [
        <modrinth_content_management::icons::IconBackground as TS>::decl(&cfg),
        <modrinth_content_management::icons::IconConfig as TS>::decl(&cfg),
        UserStatus::decl(&cfg),
        UserFriend::decl(&cfg),
        Dialer::decl(&cfg),
        RemovedFile::decl(&cfg),
        UserIds::decl(&cfg),
    ]
    .into()
}
