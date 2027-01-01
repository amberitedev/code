#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
/*!
# Theseus

Theseus is a library which provides utilities for launching minecraft, creating Modrinth mod packs,
and launching Modrinth mod packs
*/
#![warn(unused_import_braces)]
#![deny(unused_must_use)]
#![recursion_limit = "256"]

rsfx::import!({ EngineRpcs } from "@amberite/contracts/engine");
// The App and the Core both speak the Core's contract, and the engine is the crate below both.
rsfx::import!({ CoreRpcs } from "@amberite/contracts/core-rpcs");
rsfx::import!({ CoreFilesApi } from "@amberite/contracts/core");

#[macro_use]
pub mod util;

pub mod access;
mod api;
pub mod crash_reports;

pub mod changes;
mod error;
mod failure;
pub mod feeds;
pub mod games;
pub mod install;
pub mod instances;
mod kinds;
mod launcher;
pub mod modrinth;
pub mod modrinth_content;
pub mod rpc;
mod saved;

pub mod self_hosted;
pub mod state;
mod workflows;

pub use api::*;
pub use changes::{ChangedPaths, keys};
pub use error::*;
pub use feeds::{
    Feeds, LoadingBar, LoadingBarType, LogEvent, LogPayload, emit_loading,
    emit_warning, init_loading,
};
pub use instances::diagnostics::{SavedMinecraftAccount, SavedSecrets};
pub use launcher::read_game_version_metadata_from_jar;
pub use launcher::server;
pub use self_hosted::accounts::AccountEndpoints;
pub use state::INSTANCES_FOLDER_NAME;
pub use state::{
    BackendSession, BackendSessionKind, Engine, EngineConfig,
    GameOptionsPackSource, Host, InstanceHooks, ModrinthSession, PackOverrides,
    PackServers, ProcessManager, Sessions,
};
pub use util::content_hash::encode_hex;
pub use util::fetch::{
    DownloadReason, FetchSemaphore, INSECURE_REQWEST_CLIENT, fetch_advanced,
    fetch_json,
};
pub use util::{disk_room, pack_hosts, server_files};

/// What the App and a Core speak over the `connect` crate: the Core's API, an HTTP connection per
/// stream.
pub const CORE_PROTOCOL: connect::Protocol = connect::Protocol {
    alpn: b"amberite/api/1",
    server_name: "amberite-core",
    reset_label: b"amberite connect reset",
};

/// Installs `ring` as the process-wide rustls crypto provider.
///
/// Must be called before any TLS connection is made: reqwest is built with
/// `rustls-no-provider` and the main socket relies on the process default.
pub fn install_crypto_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

static USER_AGENT: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The user agent of this process's requests: the first engine's `EngineConfig.user_agent`. The
/// reqwest clients are process-wide, so a process has one. Only engine-less tests see the default.
pub fn launcher_user_agent() -> String {
    USER_AGENT.get().cloned().unwrap_or_else(|| {
        concat!("engine/", env!("CARGO_PKG_VERSION")).to_owned()
    })
}
