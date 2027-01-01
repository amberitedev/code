use super::super::options::{
    get_global_options, instance_is_running, instance_option_enabled,
    option_can_apply_while_running, sync_files_are_protected,
};
use super::reconciliation::{apply_all, participating};
use super::storage::{cache_bytes, read_library, write_library};
use super::{PackLibrary, PackPlacement, SyncedPack, pack_option};
use crate::state::SyncedInstance;
use crate::state::SyncedOptions;
use anyhow::{Context, bail};
use bytes::Bytes;
use engine::state::content_store::{PathError, StoreError};
use engine::state::{
    ContentItem, ContentSourceKind, InstanceMetadata, ProjectType, SyncedOption,
};
use engine::util::io::IOError;
use engine::{ErrorKind, InvalidPack};
use std::io::{Cursor, Read};
use uuid::Uuid;

async fn source(
    instance_id: &str,
    project_path: &str,
    state: &SyncedOptions,
) -> engine::Result<(SyncedInstance, ContentItem)> {
    let metadata = crate::state::get_instance(state, instance_id)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    engine::instance::ensure_metadata_content_unlocked(&metadata)?;
    let option = ProjectType::get_from_parent_folder(project_path)
        .and_then(|project_type| pack_option(project_type).ok());
    if sync_files_are_protected(&metadata)
        || (!option.is_some_and(option_can_apply_while_running)
            && instance_is_running(&metadata, state).await?)
    {
        bail!(ErrorKind::InputError(
            "close the instance before syncing its packs".to_string(),
        ));
    }
    let item = state
        .modrinth_content
        .list_pack_content(instance_id)
        .await?
        .into_iter()
        .find(|item| item.file_path == project_path)
        .ok_or(ErrorKind::InputError(
            "this pack could not be found in the instance".to_string(),
        ))?;
    pack_option(item.project_type)?;
    if item
        .source_kind
        .is_some_and(|kind| kind != ContentSourceKind::Local)
    {
        bail!(ErrorKind::InputError(
            "managed content cannot be added to pack syncing".to_string(),
        ));
    }
    Ok((metadata, item))
}

pub(super) async fn pack_from_item(
    mut item: ContentItem,
    metadata: &InstanceMetadata,
    state: &SyncedOptions,
) -> engine::Result<SyncedPack> {
    pack_option(item.project_type)?;
    if !shared::safe_path::is_safe_file_name(&item.file_name)
        || item.file_path
            != format!("{}/{}", item.project_type.get_folder(), item.file_name)
    {
        bail!(ErrorKind::InvalidPack(InvalidPack::InvalidPath));
    }
    let file = engine::state::instances::adapters::sqlite::content_rows::get_instance_file_by_relative_path(&metadata.instance.id, &item.file_path, state.pool()).await?
		.ok_or(ErrorKind::InvalidPack(InvalidPack::NotRegistered))?;
    let source = state
        .content_store
        .read_path(&file, &metadata.instance.path)
        .await?;
    let bytes = tokio::task::spawn_blocking(move || {
        let mut bytes = Vec::new();
        source.open()?.read_to_end(&mut bytes)?;
        std::io::Result::Ok(Bytes::from(bytes))
    })
    .await?
    .map_err(|error| IOError::with_path(error, &item.file_path))?;
    let validation_bytes = bytes.clone();
    let project_type = item.project_type;
    tokio::task::spawn_blocking(move || {
        validate_pack(&validation_bytes, project_type)
    })
    .await??;
    let game_versions = if let Some(version) = &item.version {
        state
            .modrinth_content
            .installed_versions(&[&version.id])
            .await?
            .pop()
            .ok_or(ErrorKind::InvalidPack(
                InvalidPack::UnverifiedCompatibility,
            ))?
            .game_versions
    } else {
        vec![metadata.applied_content_set.game_version.clone()]
    };
    let sha1 = engine::util::content_hash::sha1_async(bytes.clone()).await?;
    let sha512 = cache_bytes(bytes, state).await?;
    let selected = if item.project_type == ProjectType::ResourcePack {
        match super::selection::selected_in_instance(
            metadata,
            &item.file_path,
            state,
        )
        .await
        {
            Ok(selected) => selected,
            Err(error) => {
                tracing::warn!(
                    "Could not read resource-pack selection from {}: {error}",
                    metadata.instance.id
                );
                None
            }
        }
    } else {
        None
    };
    item.file_name = item.file_name.trim_end_matches(".disabled").to_string();
    item.file_path.clear();
    item.synced_pack = None;
    item.locked = false;
    item.has_update = false;
    item.update_version_id = None;
    Ok(SyncedPack {
        blob_sha512: sha512,
        item,
        sha1,
        game_versions,
        selected,
    })
}

pub(super) fn validate_pack(
    bytes: &[u8],
    project_type: ProjectType,
) -> engine::Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .context(ErrorKind::InvalidPack(InvalidPack::NotZip))?;
    let mut metadata = String::new();
    {
        let file = archive
            .by_name("pack.mcmeta")
            .context(ErrorKind::InvalidPack(InvalidPack::MissingMetadata))?;
        if file.size() > 1024 * 1024 {
            bail!(ErrorKind::InvalidPack(InvalidPack::MetadataTooLarge));
        }
        file.take(1024 * 1024 + 1).read_to_string(&mut metadata)?;
    }
    let value: serde_json::Value = serde_json::from_str(&metadata)?;
    let (prefix, other_prefix) = match project_type {
        ProjectType::ResourcePack => ("assets/", "data/"),
        ProjectType::DataPack => ("data/", "assets/"),
        _ => bail!(ErrorKind::InvalidPack(InvalidPack::UnsupportedType)),
    };
    let mut has_prefix = false;
    let mut has_other_prefix = false;
    for name in archive.file_names() {
        let name = name?;
        has_prefix |= name.starts_with(prefix);
        has_other_prefix |= name.starts_with(other_prefix);
    }
    if !value.get("pack").is_some_and(serde_json::Value::is_object)
        || (!has_prefix && has_other_prefix)
    {
        bail!(ErrorKind::InvalidPack(InvalidPack::WrongType));
    }
    Ok(())
}

fn existing_pack<'a>(
    library: &'a PackLibrary,
    candidate: &SyncedPack,
) -> Option<(&'a String, &'a SyncedPack)> {
    library.packs.iter().find(|(_, pack)| {
        pack.item.project_type == candidate.item.project_type
            && (pack.sha1 == candidate.sha1
                || candidate.item.project.as_ref().is_some_and(|project| {
                    pack.item
                        .project
                        .as_ref()
                        .is_some_and(|existing| existing.id == project.id)
                }))
    })
}

/// Whether the pack itself is why it was not read. A failed write to the store is not.
fn is_unreadable(error: &engine::Error) -> bool {
    matches!(error.downcast_ref(), Some(ErrorKind::InvalidPack(_)))
        || matches!(
            error.downcast_ref(),
            Some(StoreError::Io(_) | StoreError::Path(PathError::Io(_)))
        )
        || error.is::<serde_json::Error>()
        || error.is::<std::io::Error>()
        || error.is::<IOError>()
}

pub(crate) async fn seed_from_instance(
    metadata: &InstanceMetadata,
    option: SyncedOption,
    state: &SyncedOptions,
) -> engine::Result<()> {
    engine::instance::ensure_metadata_content_unlocked(metadata)?;
    let instance_id = &metadata.instance.id;
    let items = state
        .modrinth_content
        .list_pack_content(instance_id)
        .await?;
    let mut candidates = Vec::new();
    for item in items {
        if pack_option(item.project_type).ok() != Some(option)
            || item
                .source_kind
                .is_some_and(|kind| kind != ContentSourceKind::Local)
        {
            continue;
        }
        let candidate = match pack_from_item(item.clone(), metadata, state)
            .await
        {
            Ok(candidate) => candidate,
            Err(error) if is_unreadable(&error) => {
                tracing::warn!(
                    "Skipping pack {} from instance {instance_id} while initializing pack sync: {error}",
                    item.file_path
                );
                continue;
            }
            Err(error) => return Err(error),
        };
        candidates.push((item, candidate));
    }

    let mut library = read_library(state).await?;
    for placements in library.instances.values_mut() {
        for (id, placement) in placements {
            if library.packs.get(id).is_some_and(|pack| {
                pack_option(pack.item.project_type).ok() == Some(option)
            }) {
                placement.suspended = true;
                placement.is_source = false;
            }
        }
    }
    if option == SyncedOption::ResourcePacks {
        library.resource_pack_observations.clear();
        library.resource_pack_incompatible_observations.clear();
    }
    for (item, mut pack) in candidates {
        let id = existing_pack(&library, &pack)
            .map(|(id, _)| id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        pack.item.id = id.clone();
        library.packs.insert(id.clone(), pack);
        library
            .instances
            .entry(instance_id.clone())
            .or_default()
            .insert(
                id,
                PackPlacement {
                    is_source: true,
                    path: item.file_path,
                    sha1: item.id,
                    enabled: item.enabled,
                    content_set_id: metadata.applied_content_set.id.clone(),
                    ..Default::default()
                },
            );
    }
    if let Err(error) =
        super::selection::capture_source_order(metadata, &mut library, state)
            .await
    {
        tracing::warn!(
            "Could not read the source resource-pack order for {instance_id}: {error}"
        );
    }
    write_library(&library, state).await
}

pub async fn sync_new_pack(
    state: &SyncedOptions,
    instance_id: &str,
    project_path: &str,
) {
    let Some(_) = ProjectType::get_from_parent_folder(project_path)
        .and_then(|project_type| pack_option(project_type).ok())
    else {
        return;
    };
    if let Err(error) =
        sync_pack_inner(state, instance_id, project_path, true).await
    {
        tracing::warn!(
            "Installed {project_path} in {instance_id}, but could not sync it: {error}"
        );
    }
}

async fn sync_pack_inner(
    state: &SyncedOptions,
    instance_id: &str,
    project_path: &str,
    automatic: bool,
) -> engine::Result<()> {
    loop {
        match sync_pack_once(state, instance_id, project_path, automatic).await
        {
            Err(error)
                if matches!(
                    error.downcast_ref::<engine::ErrorKind>(),
                    Some(engine::ErrorKind::PackSyncChanged)
                ) =>
            {
                tokio::task::yield_now().await;
            }
            result => return result,
        }
    }
}

async fn sync_pack_once(
    state: &SyncedOptions,
    instance_id: &str,
    project_path: &str,
    automatic: bool,
) -> engine::Result<()> {
    let Some(initial_metadata) =
        crate::state::get_instance(state, instance_id).await?
    else {
        return Ok(());
    };
    let mut preparation =
        super::worker::Preparation::new(state, &initial_metadata).await;
    let global = get_global_options(state).await?;
    if automatic {
        let metadata = crate::state::get_instance(state, instance_id)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
        let option = ProjectType::get_from_parent_folder(project_path)
            .and_then(|project_type| pack_option(project_type).ok());
        if !option.is_some_and(|option| {
            global.get(option) && instance_option_enabled(&metadata, option)
        }) {
            return Ok(());
        }
    }
    let mut library = preparation.library().await?;
    let (metadata, item, candidate) = preparation
        .run(&library, async {
            let (metadata, item) =
                source(instance_id, project_path, state).await?;
            let candidate =
                pack_from_item(item.clone(), &metadata, state).await?;
            Ok((metadata, item, candidate))
        })
        .await?;
    if let Err(error) =
        super::selection::capture(&metadata, &mut library, state).await
    {
        tracing::warn!(
            "Could not capture resource-pack selection before syncing {project_path}: {error}"
        );
    }
    let (id, mut pack) =
        if let Some((id, existing)) = existing_pack(&library, &candidate) {
            let mut existing = existing.clone();
            if existing.selected.is_none() {
                existing.selected = candidate.selected;
            }
            (id.clone(), existing)
        } else {
            (Uuid::new_v4().to_string(), candidate)
        };
    if automatic
        && library
            .instances
            .get(instance_id)
            .and_then(|placements| placements.get(&id))
            .is_some_and(|placement| placement.excluded)
    {
        return Ok(());
    }
    if !participating(&metadata, &pack, global) {
        bail!(ErrorKind::InputError(
            "enable pack syncing in app settings and turn off this instance's override first"
                .to_string(),
        ));
    }
    let previous = library
        .instances
        .get(instance_id)
        .and_then(|placements| placements.get(&id));
    let resource_pack_selection_path = previous.and_then(|placement| {
        placement.resource_pack_selection_path.clone().or_else(|| {
            (!placement.path.is_empty()).then(|| placement.path.clone())
        })
    });
    let resource_pack_selection_pending = previous
        .is_some_and(|placement| placement.resource_pack_selection_pending);
    pack.item.id = id.clone();
    library.packs.insert(id.clone(), pack);
    library
        .instances
        .entry(instance_id.to_string())
        .or_default()
        .insert(
            id,
            PackPlacement {
                is_source: true,
                path: item.file_path,
                sha1: item.id,
                enabled: item.enabled,
                content_set_id: metadata.applied_content_set.id.clone(),
                resource_pack_selection_path,
                resource_pack_selection_pending,
                ..Default::default()
            },
        );
    if let Err(error) =
        super::selection::capture_source_order(&metadata, &mut library, state)
            .await
    {
        tracing::warn!(
            "Could not read the source resource-pack order for {instance_id}: {error}"
        );
    }
    apply_all(&mut library, state).await?;
    engine::changes::content(state.pool(), instance_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pack_that_is_gone_is_skipped_and_a_failing_store_is_not() {
        let gone = || std::io::Error::from(std::io::ErrorKind::NotFound);
        let skipped: [engine::Error; 4] = [
            gone().into(),
            IOError::with_path(gone(), "pack.zip").into(),
            StoreError::Io(gone()).into(),
            StoreError::Path(PathError::Io(gone())).into(),
        ];
        for error in skipped {
            assert!(is_unreadable(&error), "{error:?}");
        }
        assert!(!is_unreadable(&StoreError::Busy.into()));
    }
}
