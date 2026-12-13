use std::path::PathBuf;
use std::sync::Arc;

use crate::local_api::api_error;
use axum::{Router, extract::State};
use contracts::{
    ApiError, Empty, Json,
    server::{Mount, Req},
};

use crate::local_api::{
    AppState,
    endpoints::settings::{
        CancelDirectoryChange, GetDefaultAppDirectory,
        GetSandboxUnavailableReason,
    },
};
use crate::state::Desktop;

pub fn routes() -> Router<AppState> {
    Router::new().endpoint::<GetSandboxUnavailableReason, _, _>(
        get_sandbox_unavailable_reason,
    )
}

/// Routes that answer while the engine cannot start, so they wait on nothing.
pub fn startup_routes(identifier: String) -> Router {
    Router::new()
        .endpoint::<CancelDirectoryChange, _, _>(cancel_directory_change)
        .endpoint::<GetDefaultAppDirectory, _, _>(get_default_app_directory)
        .with_state(Arc::from(identifier))
}

async fn cancel_directory_change(
    State(identifier): State<Arc<str>>,
    _: Req<CancelDirectoryChange>,
) -> Result<Empty, ApiError> {
    crate::data_dir::cancel_directory_change(&identifier)
        .await
        .map(|()| Empty)
        .map_err(api_error)
}

async fn get_sandbox_unavailable_reason(
    State(engine): State<Desktop>,
    _: Req<GetSandboxUnavailableReason>,
) -> Json<Option<String>> {
    Json(engine::settings::sandbox_unavailable_reason(&engine))
}

async fn get_default_app_directory(
    State(identifier): State<Arc<str>>,
    _: Req<GetDefaultAppDirectory>,
) -> Result<Json<PathBuf>, ApiError> {
    crate::data_dir::resolve(&identifier)
        .map(Json)
        .map_err(api_error)
}
