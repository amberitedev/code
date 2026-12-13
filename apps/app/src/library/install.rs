//! What installing a modpack would make, read from a file on this desktop.

use crate::state::Desktop;

use crate::local_api::api_error;
use axum::{Router, extract::State};
use contracts::{
    ApiError, Json,
    server::{Mount, Req},
};

use crate::local_api::{
    AppState,
    endpoints::install::{InstallModpackPreview, PreviewModpack},
};

pub fn routes() -> Router<AppState> {
    Router::new().endpoint::<PreviewModpack, _, _>(preview_modpack)
}

async fn preview_modpack(
    State(engine): State<Desktop>,
    request: Req<PreviewModpack>,
) -> Result<Json<InstallModpackPreview>, ApiError> {
    engine::pack::install_from::get_instance_from_pack(&engine, request.body)
        .await
        .map(|preview| Json(preview.into()))
        .map_err(api_error)
}
