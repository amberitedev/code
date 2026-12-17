use crate::state::Desktop;
use std::sync::Arc;

use crate::local_api::api_error;
use axum::{Router, extract::State, http::StatusCode};
use contracts::{
    ApiError, Empty, Json,
    server::{Mount, Req},
};
use engine::data::CachedSharedInstanceSummary;

use crate::local_api::{
    AppState,
    endpoints::sharing::{
        CanUseSharedInstances, GetCachedSharedLibrary, PublishSharedInstance,
        SetCachedSharedLibrary,
    },
    ops::Ops,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .endpoint::<CanUseSharedInstances, _, _>(can_use_shared_instances)
        .endpoint::<GetCachedSharedLibrary, _, _>(get_cached_shared_library)
        .endpoint::<SetCachedSharedLibrary, _, _>(set_cached_shared_library)
        .endpoint::<PublishSharedInstance, _, _>(publish_shared_instance)
}

async fn can_use_shared_instances(
    State(engine): State<Desktop>,
    _: Req<CanUseSharedInstances>,
) -> Result<Json<bool>, ApiError> {
    engine::instance::can_active_user_use_shared_instances(&engine)
        .await
        .map(Json)
        .map_err(api_error)
}

async fn get_cached_shared_library(
    State(engine): State<Desktop>,
    _: Req<GetCachedSharedLibrary>,
) -> Result<Json<Vec<CachedSharedInstanceSummary>>, ApiError> {
    let Some(user_id) = crate::accounts::active_modrinth_user_id(engine.db())
        .await
        .map_err(api_error)?
    else {
        return Ok(Json(Vec::new()));
    };
    engine::instance::get_cached_shared_instance_library(&engine, &user_id)
        .await
        .map(Json)
        .map_err(api_error)
}

async fn set_cached_shared_library(
    State(engine): State<Desktop>,
    Req { body, .. }: Req<SetCachedSharedLibrary>,
) -> Result<Empty, ApiError> {
    let Some(user_id) = crate::accounts::active_modrinth_user_id(engine.db())
        .await
        .map_err(api_error)?
    else {
        return Ok(Empty);
    };
    engine::instance::cache_shared_instance_library(&engine, &user_id, body)
        .await
        .map(|()| Empty)
        .map_err(api_error)
}

/// Runs to its end even when cancelled: stopping midway would leave the share applying.
async fn publish_shared_instance(
    State(engine): State<Desktop>,
    State(ops): State<Arc<Ops>>,
    Req { body, .. }: Req<PublishSharedInstance>,
) -> Result<StatusCode, ApiError> {
    ops.start(body.op, |_| async move {
        engine::instance::publish_shared_instance(
            &engine,
            &body.instance_id,
            body.file_paths,
            body.removed_paths,
            body.server_core_id,
            &|_, _| {},
        )
        .await
        .map(drop)
        .map_err(api_error)
    })
}
