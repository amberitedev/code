mod network;
pub mod opening;
pub mod rpc;
pub mod shortcuts;
pub mod updater;

use std::sync::Arc;

/// The Tauri app, which builds after the host's RPC plugin is made. Setup sets it; a call that
/// needs it waits until then.
pub type AppSlot = Arc<tokio::sync::SetOnce<tauri::AppHandle>>;
