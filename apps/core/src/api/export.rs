//! A server's content as a Modrinth pack.

use std::sync::Arc;

use axum::{extract::State, response::Response};
use contracts::{ApiError, core::ExportModpack, server::Req};
use uuid::Uuid;

use super::{CoreState, api_error, backups::zip_response, internal};
use crate::{
    access::CoreCaller,
    servers::{ServerError, server_rows},
};

/// [`ExportModpack`](contracts::core::ExportModpack): the server's content as an `.mrpack`, written
/// to its staging folder, streamed, then removed. A server exports what upstream's export selects
/// by default, with its plugins and its world's datapacks.
pub async fn export_mrpack(
    CoreCaller(caller): CoreCaller,
    State(state): State<Arc<CoreState>>,
    Req { params, .. }: Req<ExportModpack>,
) -> Result<Response, ApiError> {
    let id = params.id;
    state.access.require(&caller, &id).await?;
    let server = server_rows::get(&state.db, &state.engine, &id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ServerError::NotFound(id.clone()))?;
    let staging = state.servers.paths().staging(&id);
    tokio::fs::create_dir_all(&staging)
        .await
        .map_err(internal)?;
    let path = staging.join(format!("export-{}.mrpack", Uuid::new_v4()));
    let level =
        engine::sandbox::Folder::open(&state.servers.paths().server(&id))
            .map_err(internal)?
            .level_name();
    let included = engine::instance::DEFAULT_SELECTED_EXPORT_PATH_PREFIXES
        .iter()
        .chain(&["plugins"])
        .map(|path| (*path).to_owned())
        .chain([format!("{level}/datapacks")])
        .collect();
    let exported = engine::instance::export_mrpack(
        &state.engine,
        &id,
        path.clone(),
        included,
        Vec::new(),
        None,
        None,
        None,
    )
    .await;
    if let Err(error) = exported {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(api_error(error));
    }
    let file = std::fs::File::open(&path).map_err(internal)?;
    Ok(zip_response(file, &server.name, "mrpack", Some(path)))
}
