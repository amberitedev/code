use crate::state::{Engine, InstanceMetadata};

#[tracing::instrument(skip(state))]
pub async fn get(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<InstanceMetadata>> {
    Ok(crate::state::get_instance(instance_id, &state.pool).await?)
}

#[tracing::instrument(skip(state))]
pub async fn get_many(
    state: &Engine,
    instance_ids: &[&str],
) -> crate::Result<Vec<InstanceMetadata>> {
    Ok(crate::state::get_instances_metadata(instance_ids, &state.pool).await?)
}

#[tracing::instrument(skip(state))]
pub async fn list(state: &Engine) -> crate::Result<Vec<InstanceMetadata>> {
    Ok(crate::state::list_instances(&state.pool).await?)
}
