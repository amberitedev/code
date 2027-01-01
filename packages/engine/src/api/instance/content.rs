use std::collections::HashMap;
use std::sync::Arc;

use dashmap::DashMap;
use futures::Stream;
use serde::{Deserialize, Serialize};

use crate::api::pack::sandboxed_install::{
    instance_dir, instance_metadata, open_folder, pack_kind, place_turned_on,
    repair_server_pack,
};
use crate::changes::keys;
use crate::saved::Freshness;
use crate::state::instances::adapters::filesystem::server_addon_type;
use crate::state::instances::adapters::sqlite::content_rows::{
    self, EntrySides, SkippedFile, TrackedFile,
};
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{
    ContentFile, ContentItem, ContentProblem, ContentRequirement, ContentSet,
    ContentSourceKind, Engine, InstanceInstallCandidate, InstanceInstallTarget,
    InstanceLink, InstanceMetadata, LinkedModpackInfo, ProjectType,
};
use copal_files::Folder;

rsfx::import!({ Dependency } from "@amberite/contracts/modrinth");
rsfx::import!({ ContentRow } from "@amberite/contracts/engine");

#[tracing::instrument(skip(state))]
pub async fn sync_content_files(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<crate::state::instances::InstanceFile>> {
    Ok(state.content_files.sync_content_files(instance_id).await?)
}

#[tracing::instrument(skip(state))]
pub async fn list_content_sets(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<ContentSet>> {
    crate::modrinth_content::list_content_sets(instance_id, &state.pool).await
}

#[tracing::instrument(skip(state))]
pub async fn get_projects(
    state: &Engine,
    instance_id: &str,
    freshness: Freshness,
) -> crate::Result<DashMap<String, ContentFile>> {
    state
        .modrinth_content
        .get_content_projects(instance_id, None, freshness)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_installed_project_ids(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Vec<String>> {
    state
        .modrinth_content
        .get_installed_project_ids_for_instance(instance_id, None)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_install_candidates(
    state: &Engine,
    project_id: &str,
    project_type: ProjectType,
    targets: Vec<InstanceInstallTarget>,
) -> crate::Result<Vec<InstanceInstallCandidate>> {
    crate::modrinth_content::get_instance_install_candidates(
        project_id,
        project_type,
        &targets,
        &state.pool,
    )
    .await
}

/// The instance's content outside its linked modpack, now and again after each change to the
/// instance, its files or their names. `None` once the instance is gone. An error ends the stream.
pub fn watch_content(
    state: &Arc<Engine>,
    instance_id: &str,
) -> impl Stream<Item = crate::Result<Option<Vec<ContentRow>>>> + Send + use<> {
    let (engine, id) = (Arc::clone(state), instance_id.to_owned());
    state.pool.reactive(
        [
            keys::instance(instance_id),
            keys::files(instance_id),
            keys::CONTENT_NAMES.to_owned(),
        ],
        move || {
            let (engine, id) = (Arc::clone(&engine), id.clone());
            async move {
                let path =
                    instance_rows::get_instance_path_by_id(&id, &engine.pool)
                        .await?;
                match path {
                    Some(_) => engine
                        .modrinth_content
                        .list_content_rows(&id)
                        .await
                        .map(Some),
                    None => Ok(None),
                }
            }
        },
    )
}

#[tracing::instrument(skip(state))]
pub async fn refresh_content_updates(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    state
        .modrinth_content
        .refresh_content_updates(instance_id)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_linked_modpack_content(
    state: &Engine,
    instance_id: &str,
    freshness: Freshness,
) -> crate::Result<Vec<ContentItem>> {
    state
        .modrinth_content
        .list_linked_modpack_content(instance_id, None, freshness)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_linked_modpack_content_counts(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<HashMap<ProjectType, u32>> {
    state
        .modrinth_content
        .count_linked_modpack_content(instance_id)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_dependencies_as_content_items(
    state: &Engine,
    dependencies: Vec<Dependency>,
    freshness: Freshness,
) -> crate::Result<Vec<ContentItem>> {
    state
        .modrinth_content
        .dependencies_to_content_items(&dependencies, freshness)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_linked_modpack_info(
    state: &Engine,
    instance_id: &str,
    freshness: Freshness,
) -> crate::Result<Option<LinkedModpackInfo>> {
    state
        .modrinth_content
        .get_linked_modpack_info(instance_id, None, freshness)
        .await
}

// A server's addons can be turned off for one side, and the pack it follows can hold client-only
// files someone turns on for it. Only a server answers these.

/// A side an addon can be turned off for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentSide {
    Server,
    Player,
}

fn server_only(metadata: &InstanceMetadata) -> crate::Result<()> {
    if metadata.instance.kind.is_client() {
        return Err(refused("only a server has this"));
    }
    Ok(())
}

fn refused(message: impl Into<String>) -> crate::Error {
    crate::ErrorKind::InputError(message.into()).into()
}

/// The enabled path of the addon at `path`, which must be directly in a content folder.
fn addon_path(path: &str) -> crate::Result<String> {
    let path = copal_files::clean(path.trim_end_matches(".disabled"))
        .map_err(|_| crate::Error::from(ContentProblem::BadPath))?;
    server_addon_type(&path)
        .map(|_| path.clone())
        .ok_or_else(|| ContentProblem::NotAnAddon.into())
}

/// Where an addon is on disk: its enabled path, and the path of the file there now.
fn locate(folder: &Folder, path: &str) -> crate::Result<(String, String)> {
    let disabled = format!("{path}.disabled");
    if folder.exists(path) {
        Ok((path.to_owned(), path.to_owned()))
    } else if folder.exists(&disabled) {
        Ok((path.to_owned(), disabled))
    } else {
        Err(ContentProblem::NotFound.into())
    }
}

fn rename_enabled(
    folder: &Folder,
    path: &str,
    on_disk: &str,
    enabled: bool,
) -> crate::Result<()> {
    let wanted = if enabled {
        path.to_owned()
    } else {
        format!("{path}.disabled")
    };
    if on_disk != wanted {
        folder.rename(on_disk, &wanted)?;
    }
    Ok(())
}

/// A server that follows a shared instance takes its sides from the share's owner.
fn server_first(metadata: &InstanceMetadata) -> crate::Result<()> {
    if matches!(metadata.link, InstanceLink::SharedInstance { .. }) {
        return Err(ContentProblem::FollowsShare.into());
    }
    Ok(())
}

fn changed(state: &Engine, instance_id: &str, path: &str) {
    crate::changes::paths(
        state.pool(),
        state.feeds.paths(),
        instance_id,
        vec![path.to_owned()],
    );
}

/// The sides recorded for the addon at its enabled `path`; on for both when none are.
async fn sides(
    state: &Engine,
    instance_id: &str,
    path: &str,
) -> crate::Result<EntrySides> {
    Ok(content_rows::tracked_file(&state.pool, instance_id, path)
        .await?
        .map(|(_, sides)| sides)
        .unwrap_or_default())
}

/// Record the sides of the addon at its enabled `path`. A file the engine does not track yet is
/// tracked as someone's on the server, unless its sides are the default, which needs no record.
async fn save_sides(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Folder,
    path: &str,
    sides: &EntrySides,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    if content_rows::set_entry_sides(&state.pool, id, path, sides).await?
        || *sides == EntrySides::default()
    {
        return Ok(());
    }
    let on_disk = if folder.exists(path) {
        path.to_owned()
    } else {
        format!("{path}.disabled")
    };
    let sha1 = folder.sha1(&on_disk)?.ok_or(ContentProblem::NotFound)?;
    content_rows::upsert_tracked_file(
        &state.pool,
        id,
        &metadata.applied_content_set.id,
        &TrackedFile {
            relative_path: path.to_owned(),
            source_kind: ContentSourceKind::Local,
            sha1,
            size: 0,
            project_id: None,
            version_id: None,
        },
    )
    .await?;
    content_rows::set_entry_sides(&state.pool, id, path, sides).await?;
    Ok(())
}

/// Turn an addon on or off for one side. Off for the server, its file is `.disabled` and the
/// server's share still carries it; off for players, the server runs it and the share leaves it
/// out. A client-only file of the pack, which is not on the server, is placed when its server
/// side is turned on, and made client only again when it is turned off.
pub async fn set_content_side(
    state: &Engine,
    instance_id: &str,
    path: &str,
    side: ContentSide,
    enabled: bool,
) -> crate::Result<()> {
    let path = addon_path(path)?;
    let metadata = instance_metadata(state, instance_id).await?;
    server_only(&metadata)?;
    server_first(&metadata)?;
    state
        .instance_locks
        .content(instance_id, async {
            let folder = open_folder(&instance_dir(state, &metadata)).await?;
            if side == ContentSide::Server {
                if enabled
                    && let Some(skipped) =
                        content_rows::skipped_files(&state.pool, instance_id)
                            .await?
                            .into_iter()
                            .find(|file| file.relative_path == path)
                {
                    place_client_only_file(state, &metadata, &folder, skipped)
                        .await?;
                    changed(state, instance_id, &path);
                    return Ok(());
                }
                if !enabled
                    && let Some((row, sides)) = content_rows::tracked_file(
                        &state.pool,
                        instance_id,
                        &path,
                    )
                    .await?
                    && sides.server_override
                    && row.by_pack()
                {
                    return_client_only_file(state, &metadata, &folder, row)
                        .await?;
                    changed(state, instance_id, &path);
                    return Ok(());
                }
            }
            let (path, on_disk) = locate(&folder, &path)?;
            let mut sides = sides(state, instance_id, &path)
                .await?
                .as_on_disk(on_disk == path);
            let requirement = if enabled {
                ContentRequirement::Required
            } else {
                ContentRequirement::Unsupported
            };
            match side {
                ContentSide::Server => {
                    rename_enabled(
                        &folder,
                        &path,
                        &on_disk,
                        enabled && sides.enabled,
                    )?;
                    sides.server_requirement = requirement;
                }
                ContentSide::Player => sides.client_requirement = requirement,
            }
            save_sides(state, &metadata, &folder, &path, &sides).await?;
            changed(state, instance_id, &path);
            Ok(())
        })
        .await
}

/// Turn an addon that is off for the server on or off for its players. Its file stays `.disabled`
/// either way. False when the server has it, whose file has to move.
pub(super) async fn toggle_off_the_server(
    state: &Engine,
    instance_id: &str,
    path: &str,
    desired_enabled: Option<bool>,
) -> crate::Result<bool> {
    let metadata = instance_metadata(state, instance_id).await?;
    if metadata.instance.kind.is_client() {
        return Ok(false);
    }
    let path = path.trim_end_matches(".disabled");
    state
        .instance_locks
        .content(instance_id, async {
            let folder = open_folder(&instance_dir(state, &metadata)).await?;
            let mut sides = sides(state, instance_id, path).await?;
            if !sides.off_for_server() || folder.exists(path) {
                return Ok(false);
            }
            sides.enabled = desired_enabled.unwrap_or(!sides.enabled);
            Ok(content_rows::set_entry_sides(
                &state.pool,
                instance_id,
                path,
                &sides,
            )
            .await?)
        })
        .await
}

/// Mark an addon's sides as set by hand, or as following the file again.
pub async fn set_content_sides_unlocked(
    state: &Engine,
    instance_id: &str,
    path: &str,
    unlocked: bool,
) -> crate::Result<()> {
    let path = addon_path(path)?;
    let metadata = instance_metadata(state, instance_id).await?;
    server_only(&metadata)?;
    server_first(&metadata)?;
    state
        .instance_locks
        .content(instance_id, async {
            let folder = open_folder(&instance_dir(state, &metadata)).await?;
            let (path, _) = locate(&folder, &path)?;
            let mut sides = sides(state, instance_id, &path).await?;
            sides.unlocked = unlocked;
            save_sides(state, &metadata, &folder, &path, &sides).await
        })
        .await
}

/// Install the pack the server follows again, placing every file of it that is missing or
/// changed.
pub async fn repair_content(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    server_only(&instance_metadata(state, instance_id).await?)?;
    repair_server_pack(state, instance_id).await
}

/// Place a client-only file of the pack on the server, from the pack it follows, and record
/// that someone turned it on for the server.
async fn place_client_only_file(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Arc<Folder>,
    skipped: SkippedFile,
) -> crate::Result<()> {
    let id = metadata.instance.id.as_str();
    let path = skipped.relative_path;
    let (sha1, size) = place_turned_on(state, metadata, folder, &path).await?;
    content_rows::upsert_tracked_file(
        &state.pool,
        id,
        &metadata.applied_content_set.id,
        &TrackedFile {
            relative_path: path.clone(),
            source_kind: pack_kind(&metadata.link),
            sha1,
            size,
            project_id: skipped.project_id,
            version_id: skipped.version_id,
        },
    )
    .await?;
    content_rows::set_entry_sides(
        &state.pool,
        id,
        &path,
        &EntrySides {
            unlocked: true,
            server_override: true,
            ..EntrySides::default()
        },
    )
    .await?;
    Ok(())
}

/// Turn the server side of a file [`place_client_only_file`] placed off: its file goes, enabled or
/// disabled, and it is client only again.
async fn return_client_only_file(
    state: &Engine,
    metadata: &InstanceMetadata,
    folder: &Folder,
    row: TrackedFile,
) -> crate::Result<()> {
    folder.remove(&row.relative_path)?;
    folder.remove(&format!("{}.disabled", row.relative_path))?;
    Ok(content_rows::return_to_client_only(
        &state.pool,
        &metadata.instance.id,
        &metadata.applied_content_set.id,
        &SkippedFile {
            relative_path: row.relative_path,
            sha1: row.sha1,
            size: row.size,
            project_id: row.project_id,
            version_id: row.version_id,
        },
    )
    .await?)
}
