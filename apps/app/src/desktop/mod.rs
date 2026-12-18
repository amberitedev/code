mod external_save;
pub mod instance_paths;
mod network;
pub mod opening;
pub mod rpc;
mod shortcuts;
pub mod updater;
mod upload;

use std::{fmt::Display, sync::Arc};

use axum::Router;
use contracts::{ApiError, ErrorCode};

use crate::local_api::AppState;

/// The Tauri app, which builds after the local server binds. Setup sets it; a route that needs it
/// waits until then.
pub type AppSlot = Arc<tokio::sync::SetOnce<tauri::AppHandle>>;

pub fn routes() -> Router {
    shortcuts::routes()
}

/// The long operations, which `crate::local_api::ops` runs.
pub fn op_routes() -> Router<AppState> {
    external_save::routes().merge(upload::routes())
}

pub(crate) fn internal(error: impl Display) -> ApiError {
    ApiError::new(ErrorCode::InternalError, error.to_string())
}
