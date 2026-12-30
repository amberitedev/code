use crate::state::CachedEntry;
use crate::{Engine, ErrorKind};
use copal_install::loaders::loader_manifest_metadata;
pub use copal_install::meta::fabriclike::Manifest;
pub use copal_install::meta::minecraft::Catalog as VersionManifest;

#[tracing::instrument(skip(state))]
pub async fn get_minecraft_versions(
    state: &Engine,
) -> crate::Result<VersionManifest> {
    let minecraft_versions = CachedEntry::get_minecraft_manifest(
        None,
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?
    .ok_or(ErrorKind::NoValueFor("minecraft versions".to_string()))?;

    Ok(minecraft_versions)
}

// #[tracing::instrument]
pub async fn get_loader_versions(
    state: &Engine,
    loader: &str,
) -> crate::Result<Manifest> {
    let cache_key = loader_manifest_metadata(loader).cache_key;
    let loaders = CachedEntry::get_loader_manifest(
        &cache_key,
        None,
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?
    .ok_or(ErrorKind::NoValueFor(format!("{loader} loader versions")))?;

    Ok(loaders.manifest)
}
