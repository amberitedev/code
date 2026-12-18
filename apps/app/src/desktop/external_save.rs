//! Serves `SaveInstanceFileAs` of `crate::local_api::endpoints::ops`: copies an instance's file to a
//! path the person picked outside the App.

use crate::state::Desktop;
use std::sync::Arc;

use crate::local_api::api_error;
use axum::{Router, extract::State, http::StatusCode};
use contracts::{
    ApiError,
    server::{Mount, Req},
};

use crate::local_api::{
    AppState, endpoints::ops::SaveInstanceFileAs, ops::Ops,
};

pub fn routes() -> Router<AppState> {
    Router::new().endpoint::<SaveInstanceFileAs, _, _>(save_instance_file_as)
}

async fn save_instance_file_as(
    State(engine): State<Desktop>,
    State(ops): State<Arc<Ops>>,
    Req { body, .. }: Req<SaveInstanceFileAs>,
) -> Result<StatusCode, ApiError> {
    ops.start(body.op, |_| async move {
        engine::instance::save_instance_file_as(
            &engine,
            &body.instance_id,
            &body.path,
            &body.destination,
        )
        .await
        .map_err(api_error)
    })
}
