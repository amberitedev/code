//! The install steps workflows share: making the new instance, installing a pack over one, and
//! what a backup before an update covers.

use super::diagnostics;
use super::events::InstallProgressReporter;
use super::model::{
    InstallPhaseDetails, InstallPhaseId, InstallPostInstallEdit,
    SharedInstanceInstallData,
};
use super::shared_instance::{
    linked_server_icon, shared_instance_link, shared_instance_pack_location,
    shared_instance_update_reinstalls,
};
use crate::ErrorKind;
use crate::api::instance::resolve_icon_path;
use crate::api::pack::install_from::{
    CreatePack, CreatePackLocation, generate_pack_from_file,
    generate_pack_from_version_id_with_reporter, get_instance_from_pack,
    get_local_pack_instance,
};
use crate::api::pack::install_mrpack::{
    install_zipped_mrpack_files_with_reporter, mrpack_instance_paths,
};
use crate::api::pack::sandboxed_install::{instance_dir, open_folder};
use crate::install::new_worlds::{GATHERING, NewWorlds};
use crate::install::plan::is_properties;
use crate::install::recovery::without_linked;
use crate::state::Engine;
use crate::util::fetch::DownloadReason;
use crate::workflows::RunProgress;
use ::instances::{
    ClientConfig, ContentSourceKind, InstanceInstallStage, InstanceKind,
    InstanceLink, ModLoader, ProjectType,
    adapters::sqlite::{content_rows, instance_rows, modpack_rows},
    paths::validate_relative,
    server_files,
};
use anyhow::bail;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::future::Future;
use std::path::Path;
use std::sync::Arc;

rsfx::import!({ IconConfig } from "@amberite/contracts/icons");

/// What a new instance is made with, before its content installs.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub(crate) struct NewInstance {
    pub name: String,
    pub game_version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    pub icon_path: Option<String>,
    pub icon_config: Option<IconConfig>,
    pub link: InstanceLink,
}

impl NewInstance {
    pub(crate) async fn create(
        self,
        state: &Engine,
        id: Option<String>,
        folder: Option<String>,
        stage: InstanceInstallStage,
    ) -> crate::Result<::instances::InstanceMetadata> {
        Box::pin(crate::api::instance::create_in_stage(
            state,
            InstanceKind::Client(ClientConfig {}),
            self.name,
            self.game_version,
            self.loader,
            self.loader_version,
            self.icon_path,
            self.icon_config,
            self.link,
            id,
            folder,
            stage,
        ))
        .await
    }
}

/// The instance a modpack makes, from the pack's own name, versions and icon, unless `edit`
/// replaces them.
pub(crate) async fn modpack_instance(
    state: &Engine,
    location: CreatePackLocation,
    edit: Option<&InstallPostInstallEdit>,
) -> crate::Result<NewInstance> {
    let preview = match location {
        CreatePackLocation::FromFile { path } => get_local_pack_instance(&path),
        location => get_instance_from_pack(state, location).await?,
    };
    let icon_path = match edit.and_then(|edit| edit.icon_path.as_ref()) {
        Some(icon_path) => icon_path.clone(),
        None => preview
            .icon
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .or_else(|| preview.icon_url.clone()),
    };
    Ok(NewInstance {
        name: edit
            .and_then(|edit| edit.name.clone())
            .unwrap_or(preview.name),
        game_version: preview.game_version,
        loader: preview.modloader,
        loader_version: preview.loader_version,
        icon_path,
        icon_config: None,
        link: edit
            .and_then(|edit| edit.link.clone())
            .or(preview.link)
            .unwrap_or(InstanceLink::Unmanaged),
    })
}

/// The instance a share makes: its modpack's versions, or its own, and the linked server's icon
/// before the share's.
pub(crate) async fn shared_instance(
    state: &Engine,
    data: &SharedInstanceInstallData,
) -> crate::Result<NewInstance> {
    let linked_icon = match data.linked_server {
        Some(_) => Some(linked_server_icon(data, state).await?),
        None => None,
    };
    let icon_config = data
        .instance_icon_url
        .as_ref()
        .filter(|_| linked_icon.is_none())
        .and(data.instance_icon_config.clone());
    let (game_version, loader, loader_version, icon_path) =
        if let Some(modpack) = data.modpack.clone() {
            let preview = get_instance_from_pack(
                state,
                shared_instance_pack_location(modpack),
            )
            .await?;
            (
                preview.game_version,
                preview.modloader,
                preview.loader_version,
                linked_icon
                    .or_else(|| data.instance_icon_url.clone())
                    .or_else(|| {
                        preview
                            .icon
                            .as_ref()
                            .map(|path| path.to_string_lossy().to_string())
                    })
                    .or(preview.icon_url),
            )
        } else {
            (
                data.game_version.clone(),
                data.loader,
                data.loader_version.clone(),
                linked_icon.or_else(|| data.instance_icon_url.clone()),
            )
        };
    Ok(NewInstance {
        name: data.name.clone(),
        game_version,
        loader,
        loader_version,
        icon_path,
        icon_config,
        link: shared_instance_link(data.modpack.as_ref()),
    })
}

/// Game settings files that pack updates prepare, detach or replace.
const SYNCED_OPTION_FILES: [&str; 4] = [
    "options.txt",
    "servers.dat",
    "hotbar.nbt",
    "command_history.txt",
];

pub(crate) async fn apply_post_install_edit(
    instance_id: &str,
    edit: Option<InstallPostInstallEdit>,
    state: &Engine,
) -> crate::Result<()> {
    let Some(mut edit) = edit else {
        return Ok(());
    };

    if edit.name.is_none() && edit.icon_path.is_none() && edit.link.is_none() {
        return Ok(());
    }

    if let Some(icon_path) = edit.icon_path.take() {
        let icon_path = match icon_path {
            Some(icon_path) => {
                resolve_icon_path(Some(&icon_path), false, state).await?
            }
            None => None,
        };
        edit.icon_path = Some(icon_path);
    }

    state
        .instances
        .edit(
            instance_id,
            ::instances::EditInstance {
                name: edit.name,
                icon_path: edit.icon_path,
                link: edit.link,
                ..Default::default()
            },
        )
        .await?;
    ::instances::changes::instance(&state.pool, instance_id);

    Ok(())
}

pub(crate) async fn disabled_project_ids(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<HashSet<String>> {
    Ok(state
        .content_files
        .list_project_files(instance_id)
        .await?
        .into_iter()
        .filter_map(|file| (!file.enabled).then_some(file.project_id?))
        .collect())
}

pub(crate) async fn remove_existing_pack_content(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
) -> crate::Result<HashSet<String>> {
    let metadata =
        ::instances::commands::get_instance_metadata(instance_id, &state.pool)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    // A server's pack install plans the update over the files it tracks.
    if metadata.instance.kind.is_server() {
        return Ok(HashSet::new());
    }
    match &metadata.link {
        InstanceLink::ModrinthModpack { .. }
        | InstanceLink::ServerProjectModpack { .. } => {}
        InstanceLink::ImportedModpack { .. } => {
            remove_pack_content_entries(instance_id, &metadata, state).await?;
            return Ok(HashSet::new());
        }
        _ => return Ok(HashSet::new()),
    }

    let disabled_project_ids = state
        .content_files
        .list_project_files(instance_id)
        .await?
        .into_iter()
        .filter_map(|file| (!file.enabled).then_some(file.project_id?))
        .collect::<HashSet<_>>();
    match linked_pack(report, state, &metadata).await? {
        Some(old_pack) => {
            crate::api::pack::install_mrpack::remove_all_related_files(
                state,
                instance_id.to_string(),
                old_pack.file,
            )
            .await?;
        }
        None => {
            remove_pack_content_entries(instance_id, &metadata, state).await?;
            crate::api::pack::install_mrpack::remove_recorded_pack_files(
                state,
                instance_id,
                recorded_pack_paths(&metadata, state).await?,
            )
            .await?;
        }
    }

    Ok(disabled_project_ids)
}

async fn remove_pack_content_entries(
    instance_id: &str,
    metadata: &::instances::InstanceMetadata,
    state: &Engine,
) -> crate::Result<()> {
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let pack_file_ids = entries
        .into_iter()
        .filter(|entry| {
            matches!(
                entry.source_kind,
                ContentSourceKind::ImportedModpack
                    | ContentSourceKind::ModrinthModpack
            )
        })
        .filter_map(|entry| entry.file_id)
        .collect::<HashSet<_>>();
    for file in
        content_rows::get_instance_files(instance_id, &state.pool).await?
    {
        if pack_file_ids.contains(&file.id) {
            state
                .content_files
                .remove_project(instance_id, &file.relative_path)
                .await?;
        }
    }

    Ok(())
}

pub(crate) async fn restore_disabled_projects(
    instance_id: &str,
    disabled_project_ids: HashSet<String>,
    state: &Engine,
) -> crate::Result<()> {
    if disabled_project_ids.is_empty() {
        return Ok(());
    }

    for file in state.content_files.list_project_files(instance_id).await? {
        if file.enabled
            && let Some(project_id) = &file.project_id
            && disabled_project_ids.contains(project_id)
        {
            state
                .content_files
                .toggle_disable_project(
                    instance_id,
                    &file.relative_path,
                    Some(false),
                )
                .await?;
        }
    }

    Ok(())
}

/// Whether a newly installed modpack may replace the instance's icon: true
/// when the instance has no icon or its icon came from its current modpack,
/// false when the user uploaded or generated it.
pub(crate) async fn instance_icon_is_replaceable(
    instance_id: &str,
    state: &Arc<Engine>,
) -> crate::Result<bool> {
    let metadata = instance_metadata(instance_id, state).await?;
    let Some(icon_path) = metadata.instance.icon_path.as_deref() else {
        return Ok(true);
    };
    if metadata.icon_config.is_some() {
        return Ok(false);
    }
    let Some(icon_name) = Path::new(icon_path).file_name() else {
        return Ok(false);
    };

    let mut pack_icons = Vec::new();
    if let Some(project_id) = linked_modpack_project_id(&metadata.link)
        && let Some(icon_url) = state
            .modrinth
            .project(project_id)
            .await
            .ok()
            .flatten()
            .and_then(|project| project.icon_url.flatten())
    {
        pack_icons.push(
            super::remote_icon::remote_icon(&state.icons, &icon_url).await,
        );
    }
    let override_icon = state
        .directories
        .instances_dir()
        .join(&metadata.instance.path)
        .join("icon.png");
    if tokio::fs::try_exists(&override_icon).await.unwrap_or(false) {
        pack_icons.push(
            state
                .icons
                .cache_file(&override_icon)
                .await
                .map_err(Into::into),
        );
    }

    Ok(pack_icons
        .into_iter()
        .filter_map(Result::ok)
        .any(|path| path.file_name() == Some(icon_name)))
}

fn linked_modpack_project_id(link: &InstanceLink) -> Option<&str> {
    match link {
        InstanceLink::ModrinthModpack { project_id, .. }
        | InstanceLink::ServerProjectModpack {
            content_project_id: project_id,
            ..
        } => Some(project_id),
        InstanceLink::ImportedModpack { project_id, .. }
        | InstanceLink::SharedInstance {
            modpack_project_id: project_id,
            ..
        } => project_id.as_deref(),
        InstanceLink::Unmanaged
        | InstanceLink::ServerProject { .. }
        | InstanceLink::ModrinthHosting { .. } => None,
    }
}

/// Boxes pack installation before its caller polls it. The pack's new worlds are gathered in
/// `worlds`, for the caller to move in.
#[inline(never)]
pub(crate) fn install_pack<'a>(
    report: &'a RunProgress,
    location: CreatePackLocation,
    instance_id: String,
    reason: DownloadReason,
    keep_instance_icon: bool,
    state: &'a Engine,
    ignore_modpack_servers: bool,
    preserve_icon: bool,
    worlds: &'a NewWorlds,
) -> impl Future<Output = crate::Result<()>> + Send + 'a {
    diagnostics::install_step(
        report.execution_id(),
        "install_pack",
        move || {
            install_pack_inner(
                report,
                location,
                instance_id,
                reason,
                keep_instance_icon,
                state,
                ignore_modpack_servers,
                preserve_icon,
                worlds,
            )
        },
    )
}

async fn install_pack_inner(
    report: &RunProgress,
    location: CreatePackLocation,
    instance_id: String,
    reason: DownloadReason,
    keep_instance_icon: bool,
    state: &Engine,
    ignore_modpack_servers: bool,
    preserve_icon: bool,
    worlds: &NewWorlds,
) -> crate::Result<()> {
    let reporter = InstallProgressReporter::run(report.clone());
    reporter
        .update(
            InstallPhaseId::DownloadingPackFile,
            None,
            modpack_details(&location),
        )
        .await?;

    let preserve_icon = preserve_icon
        || keep_instance_icon
            && ::instances::get_instance(&instance_id, &state.pool)
                .await?
                .is_some_and(|instance| instance.instance.icon_path.is_some());

    let create_pack = match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            icon_url,
        } => generate_pack_from_version_id_with_reporter(
            state,
            project_id,
            version_id,
            title,
            icon_url.filter(|_| !preserve_icon),
            instance_id.clone(),
            reason,
            reporter.clone(),
            true,
        )
        .await?
        .ok_or_else(missing_pack_version_error)?,
        CreatePackLocation::FromFile { path } => {
            generate_pack_from_file(state, path, instance_id.clone()).await?
        }
    };

    diagnostics::install_step(
        report.execution_id(),
        "install_mrpack_files",
        || {
            install_zipped_mrpack_files_with_reporter(
                state,
                create_pack,
                false,
                reason,
                reporter,
                ignore_modpack_servers,
                preserve_icon,
                worlds,
            )
        },
    )
    .await?;

    Ok(())
}

pub(crate) fn content_folders() -> Vec<String> {
    ProjectType::iterator()
        .map(|project_type| project_type.get_folder().to_string())
        .collect()
}

/// What installing `location` over the instance can change, for its backup: its content
/// folders, the files of the pack it follows and of the new one, and the synced options.
pub(crate) async fn pack_backup_scope(
    report: &RunProgress,
    state: &Engine,
    metadata: &::instances::InstanceMetadata,
    location: &CreatePackLocation,
) -> crate::Result<Vec<String>> {
    let mut paths = content_folders();
    let old = match linked_pack(report, state, metadata).await? {
        Some(pack) => {
            mrpack_instance_paths(&pack.file, metadata.instance.kind.side())
                .await?
        }
        None => recorded_pack_paths(metadata, state).await?,
    };
    let instance_id = &metadata.instance.id;
    paths.extend(undone_paths(state, instance_id, old).await?);
    paths.extend(SYNCED_OPTION_FILES.map(str::to_string));
    paths.extend(
        pack_paths(report, state, instance_id, location.clone()).await?,
    );
    Ok(paths)
}

/// What a shared instance update can change, for its backup: its content folders and configs, and
/// when it can install the share's pack, that pack's files and the synced options.
pub(crate) async fn shared_update_backup_scope(
    report: &RunProgress,
    state: &Engine,
    metadata: &::instances::InstanceMetadata,
    data: &SharedInstanceInstallData,
) -> crate::Result<Vec<String>> {
    let mut paths = content_folders();
    paths.push(crate::api::instance::CONFIG_DIRECTORY.to_string());
    let id = &metadata.instance.id;
    let worlds = NewWorlds::of(state, id).await?;
    let shared_files = data
        .external_files
        .iter()
        .filter(|file| file.file_type == crate::api::instance::CONFIG_FILE_TYPE)
        .map(|file| &file.file_name)
        .chain(data.removed_config_files.iter().map(|file| &file.file_name))
        .filter(|path| {
            validate_relative(path).is_ok()
                && !server_files::is_never_shared(path)
        })
        .collect::<Vec<_>>();
    worlds.brings(shared_files.iter().map(|path| path.as_str()));
    paths.extend(shared_files.iter().filter_map(|path| worlds.undone(path)));
    paths.sort_unstable();
    paths.dedup();
    let reinstalls =
        shared_instance_update_reinstalls(metadata, data, state).await?;
    if !reinstalls && data.modpack.is_none() {
        return Ok(paths);
    }
    paths.extend(SYNCED_OPTION_FILES.map(str::to_string));
    if let Some(pack) = data.modpack.clone().map(shared_instance_pack_location)
    {
        let mut pack = pack_paths(report, state, id, pack).await?;
        if !reinstalls {
            // A file of the pack can still go missing after this backup, and then the update does
            // install it again. That install writes nothing behind a link either.
            pack = without_linked(&instance_dir(state, metadata), pack).await?;
        }
        paths.extend(pack);
    }
    Ok(paths)
}

/// The instance paths `location`'s pack writes. The content store keeps the pack by hash, so
/// installing it afterwards reuses the download.
async fn pack_paths(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    location: CreatePackLocation,
) -> crate::Result<Vec<String>> {
    let pack = match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            ..
        } => Box::pin(generate_pack_from_version_id_with_reporter(
            state,
            project_id,
            version_id,
            title,
            None,
            instance_id.to_owned(),
            DownloadReason::Modpack,
            InstallProgressReporter::run(report.clone()),
            false,
        ))
        .await?
        .ok_or_else(missing_pack_version_error)?,
        CreatePackLocation::FromFile { path } => {
            generate_pack_from_file(state, path, instance_id.to_owned()).await?
        }
    };
    let side = instance_rows::instance_side(instance_id, &state.pool).await?;
    let paths = mrpack_instance_paths(&pack.file, side).await?;
    undone_paths(state, instance_id, paths).await
}

/// What undoing an install that brings `paths` puts back. No install writes to a world that is
/// there, or to the files a server owns and has and its lists of players, so no backup may hold
/// those. `server.properties` is the exception: a pack adds settings to it.
pub(crate) async fn undone_paths(
    state: &Engine,
    instance_id: &str,
    mut paths: Vec<String>,
) -> crate::Result<Vec<String>> {
    let metadata = instance_metadata(instance_id, state).await?;
    let worlds = NewWorlds::of(state, instance_id).await?;
    let folder = open_folder(&instance_dir(state, &metadata)).await?;
    Ok(tokio::task::spawn_blocking(move || {
        if metadata.instance.kind.is_server() {
            let level = server_files::level_name(&folder);
            paths.retain(|path| {
                is_properties(path)
                    || !server_files::is_player_list(path)
                        && !((server_files::is_never_shared(path)
                            || server_files::is_server_owned(path, &level))
                            && folder.exists(path))
            });
        }
        worlds.brings(paths.iter().map(String::as_str));
        let mut paths = paths
            .iter()
            .filter_map(|path| worlds.undone(path))
            .collect::<Vec<_>>();
        // A new world of only data packs has no `level.dat` to know it by.
        if metadata.instance.kind.is_server() {
            paths.push(GATHERING.to_owned());
        }
        paths.sort();
        paths.dedup();
        paths
    })
    .await?)
}

async fn instance_metadata(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<::instances::InstanceMetadata> {
    ::instances::commands::get_instance_metadata(instance_id, &state.pool)
        .await?
        .ok_or_else(|| {
            crate::ErrorKind::InputError("Unknown instance".to_string()).into()
        })
}

async fn linked_pack(
    report: &RunProgress,
    state: &Engine,
    metadata: &::instances::InstanceMetadata,
) -> crate::Result<Option<CreatePack>> {
    let Some((project_id, version_id)) = linked_version(metadata) else {
        return Ok(None);
    };
    let pack = Box::pin(generate_pack_from_version_id_with_reporter(
        state,
        project_id.to_string(),
        version_id.to_string(),
        metadata.instance.name.clone(),
        None,
        metadata.instance.id.clone(),
        DownloadReason::Update,
        InstallProgressReporter::run(report.clone()),
        false,
    ))
    .await?;
    if pack.is_none() {
        tracing::warn!(
            install = report.execution_id(),
            version_id,
            "Linked modpack version no longer exists on Modrinth"
        );
    }
    Ok(pack)
}

fn linked_version(
    metadata: &::instances::InstanceMetadata,
) -> Option<(&str, &str)> {
    match &metadata.link {
        InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        }
        | InstanceLink::ServerProjectModpack {
            content_project_id: project_id,
            content_version_id: version_id,
            ..
        } => Some((project_id, version_id)),
        _ => None,
    }
}

async fn recorded_pack_paths(
    metadata: &::instances::InstanceMetadata,
    state: &Engine,
) -> crate::Result<Vec<String>> {
    let Some((_, version_id)) = linked_version(metadata) else {
        return Ok(Vec::new());
    };
    Ok(modpack_rows::get_modpack_files(version_id, &state.pool)
        .await?
        .map(|files| files.paths_on(metadata.instance.kind.side()))
        .unwrap_or_default())
}

fn missing_pack_version_error() -> crate::Error {
    ErrorKind::InputError("invalid version ID specified".to_string()).into()
}

pub(crate) async fn lock_instance(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    state
        .instance_locks
        .content(instance_id, async {
            if state.process_manager.is_running(instance_id) {
                bail!(ErrorKind::InputError(
            "stop this instance before installing or updating its content"
                .to_string(),
        ));
            }
            ::instances::commands::set_instance_install_stage(
                instance_id,
                InstanceInstallStage::MinecraftInstalling,
                &state.pool,
            )
            .await?;
            ::instances::changes::instance(&state.pool, instance_id);

            Ok(())
        })
        .await
}

pub(crate) fn modpack_details(
    location: &CreatePackLocation,
) -> InstallPhaseDetails {
    match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            ..
        } => InstallPhaseDetails::Modpack {
            project_id: Some(project_id.clone()),
            version_id: Some(version_id.clone()),
            title: Some(title.clone()),
        },
        CreatePackLocation::FromFile { .. } => InstallPhaseDetails::Modpack {
            project_id: None,
            version_id: None,
            title: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_instance, add_server, engine};

    #[tokio::test]
    async fn a_share_updates_backup_holds_the_configs_that_left_the_share() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_instance(&engine, "local:left", "left").await;
        let metadata = instance_metadata("local:left", &engine).await.unwrap();
        let data = serde_json::from_value(serde_json::json!({
            "shared_instance_id": "share",
            "manager_id": null,
            "name": "Friends",
            "version": 2,
            "modrinth_ids": [],
            "removed_config_files": [
                { "file_name": "kubejs/a.js", "file_size": 1, "sha1": "" },
                { "file_name": "saves/map/a.txt", "file_size": 1, "sha1": "" },
                { "file_name": "ops.json", "file_size": 1, "sha1": "" },
            ],
            "modpack": null,
            "game_version": "1.21.1",
            "loader": "fabric",
            "loader_version": null,
        }))
        .unwrap();
        let progress = engine.workflows.runs.progress("run");
        let scope =
            shared_update_backup_scope(&progress, &engine, &metadata, &data)
                .await
                .unwrap();
        let holds = |path: &str| scope.contains(&path.to_owned());
        assert!(holds("kubejs/a.js"), "{scope:?}");
        assert!(!holds("ops.json"), "no share changes it: {scope:?}");
        assert!(
            !scope
                .iter()
                .any(|path| path.starts_with("saves/map") || path == "saves"),
            "a restore would write over the world: {scope:?}"
        );
    }

    #[tokio::test]
    async fn a_client_and_a_server_of_one_pack_each_know_their_own_files() {
        use crate::api::pack::install_from::CreatePackFile;
        use crate::api::pack::install_mrpack::record_modpack_files;
        use std::io::Write;

        let mut pack = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, text) in [
            (
                "modrinth.index.json",
                r#"{"game":"minecraft","formatVersion":1,"versionId":"1","name":"Pack","files":[],"dependencies":{"minecraft":"1.21.1"}}"#,
            ),
            ("overrides/both.txt", "a"),
            ("client-overrides/client.txt", "b"),
            ("server-overrides/server.txt", "c"),
        ] {
            pack.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            pack.write_all(text.as_bytes()).unwrap();
        }
        let pack =
            CreatePackFile::Bytes(pack.finish().unwrap().into_inner().into());
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_instance(&engine, "client", "client").await;
        add_server(&engine, "server", "server", 25565).await;
        record_modpack_files("version", &pack, &engine.pool)
            .await
            .unwrap();

        for (id, own) in [("client", "client.txt"), ("server", "server.txt")] {
            let link = ::instances::EditInstance {
                link: Some(InstanceLink::ModrinthModpack {
                    project_id: "project".to_string(),
                    version_id: "version".to_string(),
                }),
                ..Default::default()
            };
            let metadata = engine.instances.edit(id, link).await.unwrap();
            assert_eq!(
                recorded_pack_paths(&metadata, &engine).await.unwrap(),
                ["icon.png", "both.txt", own]
            );
        }
    }
}
