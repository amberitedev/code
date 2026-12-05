use std::sync::Arc;

use axum::extract::State;
use contracts::{ApiError, Empty, Json, server::Req};

use super::api_error;
use crate::{
    Engine,
    access::InstanceAccess,
    endpoints::instances::{
        EditInstance, GetRecommendedJavaVersion, KillInstance, RemoveInstance,
    },
    instance,
};

pub async fn remove_instance(
    State(engine): State<Arc<Engine>>,
    instance: InstanceAccess,
    _: Req<RemoveInstance>,
) -> Result<Empty, ApiError> {
    instance::remove(&engine, &instance.id)
        .await
        .map(|()| Empty)
        .map_err(api_error)
}

pub async fn edit_instance(
    State(engine): State<Arc<Engine>>,
    instance: InstanceAccess,
    request: Req<EditInstance>,
) -> Result<Empty, ApiError> {
    let patch = request.body.into_core().map_err(api_error)?;
    instance::edit(&engine, &instance.id, patch)
        .await
        .map(|_| Empty)
        .map_err(api_error)
}

pub async fn kill_instance(
    State(engine): State<Arc<Engine>>,
    instance: InstanceAccess,
    _: Req<KillInstance>,
) -> Result<Empty, ApiError> {
    instance::kill(&engine, &instance.id)
        .await
        .map(|()| Empty)
        .map_err(api_error)
}

pub async fn get_recommended_java_version(
    State(engine): State<Arc<Engine>>,
    instance: InstanceAccess,
    _: Req<GetRecommendedJavaVersion>,
) -> Result<Json<u32>, ApiError> {
    instance::get_recommended_java_version(&engine, &instance.id)
        .await
        .map(Json)
        .map_err(api_error)
}
