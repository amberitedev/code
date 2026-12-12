//! The activity log: what people did, and every event on the Core.

use std::sync::Arc;

use axum::extract::State;
use contracts::{
    ApiError, Json,
    core::{ActionLogResponse, EventLogPage, ListActivity, ListEventLog},
    server::Req,
};

use super::CoreState;
use crate::access::{CoreCaller, activity, require_owner};

pub async fn list(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    request: Req<ListActivity>,
) -> Result<Json<ActionLogResponse>, ApiError> {
    require_owner(&caller)?;
    Ok(Json(activity::page(&state.db, &request.query).await?))
}

pub async fn events(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    request: Req<ListEventLog>,
) -> Result<Json<EventLogPage>, ApiError> {
    require_owner(&caller)?;
    Ok(Json(activity::events(&state.db, &request.query).await?))
}
