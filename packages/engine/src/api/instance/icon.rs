use crate::ErrorKind;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{EditInstance, Engine};
use crate::util::fetch;
use bytes::Bytes;
use std::path::Path;

rsfx::import!({ IconConfig } from "@amberite/contracts/icons");

pub async fn edit_icon(
    state: &Engine,
    instance_id: &str,
    icon_path: Option<&Path>,
) -> crate::Result<()> {
    let icon_path = if let Some(icon_path) = icon_path {
        Some(
            state
                .icons
                .cache_file(icon_path)
                .await?
                .to_string_lossy()
                .to_string(),
        )
    } else {
        None
    };

    apply_instance_icon(instance_id, icon_path, None, state).await
}

/// Makes `image` the instance's icon, kept with the icon editor's `config` it was made from.
pub async fn edit_icon_image(
    state: &Engine,
    instance_id: &str,
    image: Vec<u8>,
    config: Option<IconConfig>,
) -> crate::Result<()> {
    let icon_path = state.icons.cache(Bytes::from(image)).await?;
    apply_instance_icon(
        instance_id,
        Some(icon_path.to_string_lossy().to_string()),
        config,
        state,
    )
    .await
}

pub async fn read_icon(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<Vec<u8>>> {
    let instance = instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    match instance.icon_path {
        Some(path) => state.icons.read(&path).await,
        None => Ok(None),
    }
}

/// Clears the instance's icon; `false` when it had none.
pub async fn remove_icon(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<bool> {
    let instance = instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    if instance.icon_path.is_none() {
        return Ok(false);
    }
    apply_instance_icon(instance_id, None, None, state).await?;
    Ok(true)
}

/// Keeps the icon an instance is to have, from an address or a path in the caches folder, and
/// returns its `icon_path`.
pub(crate) async fn resolve_icon_path(
    icon_path: Option<&str>,
    ignore_remote_icon_errors: bool,
    state: &Engine,
) -> crate::Result<Option<String>> {
    let Some(icon) = icon_path else {
        return Ok(None);
    };

    let file = if icon.starts_with("https://") || icon.starts_with("http://") {
        let cached = async {
            let bytes = fetch::fetch(
                icon,
                None,
                None,
                None,
                &state.fetch_semaphore,
                &state.sessions,
            )
            .await?;
            state.icons.cache(bytes).await
        }
        .await;
        match cached {
            Ok(file) => file,
            Err(error) if ignore_remote_icon_errors => {
                tracing::warn!(
                    icon,
                    "Error while getting instance icon: {error}"
                );
                return Ok(None);
            }
            Err(error) => return Err(error),
        }
    } else {
        state
            .icons
            .cache_file(&state.directories.caches_dir().join(icon))
            .await?
    };

    Ok(Some(file.to_string_lossy().to_string()))
}

async fn apply_instance_icon(
    instance_id: &str,
    icon_path: Option<String>,
    icon_config: Option<IconConfig>,
    state: &Engine,
) -> crate::Result<()> {
    let instance =
        instance_rows::get_instance_display_info(instance_id, &state.pool)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    state
        .instances
        .apply_edit(
            instance_id,
            EditInstance {
                icon_path: Some(icon_path.clone()),
                icon_config: Some(icon_config.clone()),
                ..EditInstance::default()
            },
        )
        .await?;

    if let Err(error) = super::shared::sync_shared_instance_icon(
        instance_id,
        icon_path.as_deref(),
        icon_config.as_ref(),
        state,
    )
    .await
    {
        tracing::warn!(
            instance_id,
            error = %error,
            "Failed to sync shared instance icon"
        );
    }

    crate::changes::instance(&state.pool, &instance.id);

    Ok(())
}
