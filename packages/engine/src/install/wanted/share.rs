//! What a shared instance wants: its own files over those of its modpack.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;

use ::instances::adapters::sqlite::content_rows::{self, TrackedFile};
use ::instances::paths::is_managed_content_path;
use ::instances::server_files::{self, PROPERTIES};
use ::instances::{
    AppliedContentSetPatch, ContentSourceKind, EditInstance, InstanceLink,
    InstanceMetadata, ModLoader, ProjectType, SharedInstanceRole,
};
use copal_files::fold_case;
use shared::Side;
use shared::safe_path::is_safe_file_name;
use sharing::history::restore::{Origin, replaced};
use sharing::install::ModpackFile;
use sharing::versions::RemovedFileRules;

use super::pack::{self, Files};
use super::{FileState, Replaces, Source, Wanted, WantedFile};
use crate::Engine;
use crate::api::instance::{
    CONFIG_FILE_TYPE, CONFIG_SYNC_ENABLED, is_shareable_file_path,
};
use crate::api::pack::sandboxed_install::{instance_dir, open_folder};
use crate::api::server_list::MODPACK_SERVER_PATHS;
use crate::games::on_launcher_meta;
use crate::install::plan::{is_properties, with_pack_settings};
use crate::install::shared_instance::{
    instance_has_shared_file, shared_instance_link,
};
use crate::install::{
    SharedInstanceExternalFileData, SharedInstanceInstallData,
};
use crate::saved::Freshness;

rsfx::import!({ DependencyType, Version } from "@amberite/contracts/modrinth");
rsfx::import!({ RemovedFile } from "@amberite/contracts/backend");

/// The most of a `server.properties` that is read.
const MAX_PROPERTIES: u64 = 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ShareError {
    #[error("The modpack of this shared instance is not here.")]
    NoModpack,
    #[error(
        "Modrinth does not have the modpack of this shared instance any more."
    )]
    ModpackGone,
    #[error(
        "This shared instance leaves out files of a modpack, but has no modpack."
    )]
    NothingToLeaveOut,
    #[error(
        "This shared instance has a file that cannot be installed: \"{0}\"."
    )]
    File(String),
    #[error("This shared instance does not say what is in \"{0}\".")]
    NoHash(String),
    #[error(
        "This shared instance needs {} for Minecraft {game_version}, which it has no version for.",
        loader.as_str()
    )]
    NoLoader {
        loader: ModLoader,
        game_version: String,
    },
}

/// What the share in `data` wants in the instance. `modpack` is what its modpack wants, when it has
/// one: [`pack::wanted`] on a player's PC, and what the server's pack install plans on a server.
///
/// It always names every file, also those of a small update and whatever the instance has now. What
/// of it has to change is the plan's to say.
pub(crate) async fn wanted(
    state: &Engine,
    metadata: &InstanceMetadata,
    data: &SharedInstanceInstallData,
    modpack: Option<Wanted>,
) -> crate::Result<Wanted> {
    for removed in &data.removed_files {
        removed.validate()?;
    }
    if data.modpack.is_some() != modpack.is_some() {
        return Err(ShareError::NoModpack.into());
    }
    if modpack.is_none() && !data.removed_files.is_empty() {
        return Err(ShareError::NothingToLeaveOut.into());
    }

    let instance_id = metadata.instance.id.as_str();
    let side = metadata.instance.kind.side();
    let rows: Vec<_> = content_rows::tracked_files(&state.pool, instance_id)
        .await?
        .into_iter()
        .map(|(row, _)| row)
        .collect();
    let data_packs =
        data_pack_folder(state, metadata, modpack.as_ref()).await?;

    let mut files = Files::new(pack::IGNORES_CASE);
    let mut details = EditInstance::default();
    if let Some(modpack) = modpack {
        let versions = modpack.details.content_set_patch.as_ref();
        let removed = RemovedFromPack::of(
            state,
            &data.removed_files,
            data.modpack.as_ref().map(|modpack| &*modpack.version_id),
            versions.and_then(|versions| versions.loader),
            &modpack.files,
        )
        .await?;
        for (path, file) in modpack.files {
            if !removed.has(&path, &file) && is_for_members(data, &path) {
                files.add(&path, file);
            }
        }
        details = modpack.details;
    }
    add_versions(state, data, &rows, &data_packs, &mut files).await?;
    for file in &data.external_files {
        if let Some((path, file)) = external_file(data, file, &data_packs)? {
            files.add(&path, file);
        }
    }
    add_unchanged_configs(data, &mut files);

    Ok(Wanted {
        files: files.checked()?,
        replaces: Replaces {
            these: replaces_these(state, instance_id, data, &rows).await?,
            ..replaces(metadata, data)
        },
        details: shared_details(state, metadata, data, side, details).await?,
        repair: false,
    })
}

/// Whether the instance is its owner's, who may have stopped sharing a file that they still use.
fn is_owners(data: &SharedInstanceInstallData) -> bool {
    data.role == SharedInstanceRole::Owner || data.restore.is_some()
}

/// Whose files go when the share does not have them any more. Nothing says which configs an owner
/// stopped sharing, or that they unlinked the modpack, so those stay.
fn replaces(
    metadata: &InstanceMetadata,
    data: &SharedInstanceInstallData,
) -> Replaces {
    const SHARE: ContentSourceKind = ContentSourceKind::SharedInstance;
    let has_modpack = !matches!(
        metadata.link,
        InstanceLink::Unmanaged
            | InstanceLink::SharedInstance {
                modpack_version_id: None,
                ..
            }
    );
    let all =
        || -> Vec<_> { [SHARE].into_iter().chain(pack::PLACED).collect() };
    let (placed, content_of) = if !is_owners(data) {
        (all(), Vec::new())
    } else if has_modpack && data.modpack.is_some() {
        (pack::PLACED.to_vec(), vec![SHARE])
    } else {
        (Vec::new(), all())
    };
    Replaces {
        placed,
        content_of,
        these: Vec::new(),
        not: Vec::new(),
    }
}

/// Whether members get the modpack's file at `path`. What a server is run by is never shared, but a
/// pack may add settings to `server.properties`. The server a share is linked to is the only one in
/// its server list.
fn is_for_members(data: &SharedInstanceInstallData, path: &str) -> bool {
    let is_run_by = server_files::is_never_shared(path)
        && fold_case(path) != fold_case(PROPERTIES);
    let lists_servers =
        data.linked_server.is_some() && MODPACK_SERVER_PATHS.contains(&path);
    !is_run_by && !lists_servers
}

/// The files of its modpack that the share leaves out.
pub(crate) struct RemovedFromPack<'a> {
    removed: &'a [RemovedFile],
    /// The Modrinth version of each addon of the modpack, by SHA-1.
    versions: HashMap<String, String>,
    /// The files Modrinth lists for the modpack by their name only, and the folder that a share
    /// says they are in.
    unresolved: HashSet<String>,
    unresolved_in: &'static str,
}

impl<'a> RemovedFromPack<'a> {
    /// `modpack` is its version on Modrinth, with the loader it is for and its files.
    pub(crate) async fn of(
        state: &Engine,
        removed: &'a [RemovedFile],
        modpack: Option<&str>,
        loader: Option<ModLoader>,
        files: &BTreeMap<String, WantedFile>,
    ) -> crate::Result<Self> {
        let mut versions = HashMap::new();
        if removed
            .iter()
            .any(|file| matches!(file, RemovedFile::Version { .. }))
        {
            // Also for a file whose download names its version: owners take one out by this answer.
            let sha1s: Vec<_> = files
                .iter()
                .filter(|(path, _)| is_managed_content_path(path))
                .map(|(_, file)| file.sha1.as_str())
                .collect();
            // Without an answer, members would get a mod that the owner took out.
            versions = state
                .modrinth
                .files(&sha1s, Freshness::Fresh)
                .await?
                .into_iter()
                .map(|(sha1, file)| (sha1, file.version_id))
                .collect();
        }
        let mut unresolved = HashSet::new();
        if removed
            .iter()
            .any(|file| matches!(file, RemovedFile::Path { .. }))
            && let Some(modpack) = modpack
        {
            let version = state.modrinth.version(modpack).await?;
            unresolved =
                unresolved_files(version.ok_or(ShareError::ModpackGone)?);
        }
        Ok(Self {
            removed,
            versions,
            unresolved,
            unresolved_in: if loader == Some(ModLoader::Vanilla) {
                "datapacks"
            } else {
                "mods"
            },
        })
    }

    /// Only an addon can be left out: a copy of one elsewhere in the modpack stays.
    pub(crate) fn has(&self, path: &str, file: &WantedFile) -> bool {
        if !is_managed_content_path(path) {
            return false;
        }
        let name = path.rsplit_once('/').map(|(_, name)| name);
        let listed = file.project.as_ref().map(|(_, version)| version);
        let version_id = self.versions.get(&file.sha1).or(listed).cloned();
        ModpackFile {
            path: path.to_owned(),
            sha1: None,
            version_id,
            alias: name
                .filter(|name| self.unresolved.contains(*name))
                .map(|name| format!("{}/{name}", self.unresolved_in)),
            source: (),
        }
        .is_removed(self.removed)
    }
}

fn unresolved_files(modpack: Version) -> HashSet<String> {
    modpack
        .dependencies
        .into_iter()
        .filter(|dependency| {
            matches!(dependency.dependency_type, DependencyType::Embedded)
                && dependency.version_id.clone().flatten().is_none()
        })
        .filter_map(|dependency| dependency.file_name.flatten())
        .filter(|name| !name.contains('/'))
        .collect()
}

/// The folder that data packs go in: on a server the one of the world it runs once it has the
/// settings of its modpack.
async fn data_pack_folder(
    state: &Engine,
    metadata: &InstanceMetadata,
    modpack: Option<&Wanted>,
) -> crate::Result<String> {
    if metadata.instance.kind.side() == Side::Server
        && let Some((_, file)) = modpack.and_then(|modpack| {
            modpack.files.iter().rfind(|(path, _)| is_properties(path))
        })
        && let Source::Text(theirs) = &file.from
    {
        let folder = open_folder(&instance_dir(state, metadata)).await?;
        let theirs = theirs.clone();
        let level = tokio::task::spawn_blocking(move || {
            let mut ours = Vec::new();
            if let Some(file) = folder.open_file(PROPERTIES)? {
                file.take(MAX_PROPERTIES).read_to_end(&mut ours)?;
            }
            let level = server_files::level_name_in(&ours);
            let has_world = folder.exists(&level);
            let (_, level) =
                with_pack_settings(&ours, &theirs, &level, has_world);
            Ok::<_, std::io::Error>(level)
        });
        return Ok(format!("{}/datapacks", level.await??));
    }
    Ok(state
        .content_files
        .content_folder(&metadata.instance.id, ProjectType::DataPack)
        .await?)
}

/// Adds the Modrinth versions of the share. One that Modrinth no longer offers stays installed.
async fn add_versions(
    state: &Engine,
    data: &SharedInstanceInstallData,
    rows: &[TrackedFile],
    data_packs: &str,
    files: &mut Files,
) -> crate::Result<()> {
    let mut ids: Vec<_> =
        data.modrinth_ids.iter().map(String::as_str).collect();
    ids.sort_unstable();
    ids.dedup();
    let versions: BTreeMap<_, _> = state
        .modrinth
        .versions(&ids)
        .await?
        .into_iter()
        .map(|version| (version.id.clone(), version))
        .collect();

    for id in ids.iter().filter(|id| !versions.contains_key(**id)) {
        let mut installed = rows
            .iter()
            .filter(|row| row.version_id.as_deref() == Some(*id))
            .peekable();
        if installed.peek().is_none() {
            tracing::warn!(
                version_id = *id,
                "Leaving out a version of a shared instance that Modrinth does not offer"
            );
        }
        for row in installed {
            let path = while_on(&row.relative_path);
            if row.source_kind == ContentSourceKind::SharedInstance
                || !files.has(path)
            {
                files.add(
                    path,
                    WantedFile {
                        from: Source::Here,
                        sha1: row.sha1.clone(),
                        size: Some(row.size),
                        by: row.source_kind,
                        project: row
                            .project_id
                            .clone()
                            .zip(row.version_id.clone()),
                        state: FileState::AsTheyLeftIt,
                    },
                );
            }
        }
    }
    for version in versions.into_values() {
        let (path, file) = version_file(version, data_packs)?;
        files.add(&path, file);
    }
    Ok(())
}

/// The path of a row's file while it is on.
fn while_on(path: &str) -> &str {
    path.trim_end_matches(".disabled")
}

fn version_file(
    version: Version,
    data_packs: &str,
) -> Result<(String, WantedFile), ShareError> {
    let file = version
        .files
        .iter()
        .find(|file| file.primary)
        .or_else(|| version.files.first())
        .ok_or_else(|| ShareError::File(version.name.clone()))?;
    let name = &file.filename;
    let kind = ProjectType::get_from_version_file(version.loaders, name)
        .ok_or_else(|| ShareError::File(name.clone()))?;
    let sha1 = file
        .hashes
        .get("sha1")
        .ok_or_else(|| ShareError::NoHash(name.clone()))?;
    let wanted = WantedFile {
        from: Source::Download {
            urls: vec![file.url.clone()],
            sha512: file
                .hashes
                .get("sha512")
                .and_then(|sha512| sha512.parse().ok()),
        },
        sha1: sha1.to_ascii_lowercase(),
        size: u64::try_from(file.size).ok(),
        by: ContentSourceKind::SharedInstance,
        project: Some((version.project_id, version.id)),
        state: FileState::AsTheyLeftIt,
    };
    Ok((content_path(kind, name, data_packs)?, wanted))
}

/// Where content of the share goes: its name comes from someone else, and must be only a name.
fn content_path(
    kind: ProjectType,
    name: &str,
    data_packs: &str,
) -> Result<String, ShareError> {
    let folder = match kind {
        ProjectType::DataPack => data_packs,
        kind => kind.get_folder(),
    };
    if !is_safe_file_name(name) || copal_files::clean(name).is_err() {
        return Err(ShareError::File(name.to_owned()));
    }
    Ok(format!("{folder}/{name}"))
}

/// Whether an install places the config the share has at `path`.
fn takes_config(path: &str) -> bool {
    CONFIG_SYNC_ENABLED && !server_files::is_never_shared(path)
}

/// A file the share brings itself, or `None` for one that no instance takes.
fn external_file(
    data: &SharedInstanceInstallData,
    file: &SharedInstanceExternalFileData,
    data_packs: &str,
) -> Result<Option<(String, WantedFile)>, ShareError> {
    let name = &file.file_name;
    let (path, state) = if file.file_type == CONFIG_FILE_TYPE {
        if !takes_config(name) {
            return Ok(None);
        }
        let path = copal_files::clean(name)
            .ok()
            .filter(|path| is_shareable_file_path(path))
            .ok_or_else(|| ShareError::File(name.clone()))?;
        (path, FileState::AsTheyLeftIt)
    } else {
        let kind = ProjectType::from_name(&file.file_type)
            .ok_or_else(|| ShareError::File(name.clone()))?;
        (content_path(kind, name, data_packs)?, FileState::On)
    };
    let sha1 = file
        .sha1
        .as_deref()
        .or_else(|| {
            data.applied_files
                .iter()
                .find(|listed| {
                    listed.file_type == file.file_type
                        && listed.file_name == *name
                })
                .map(|listed| listed.sha1.as_str())
        })
        .ok_or_else(|| ShareError::NoHash(name.clone()))?;
    let wanted = WantedFile {
        from: Source::Shared(file.clone()),
        sha1: sha1.to_ascii_lowercase(),
        size: Some(file.file_size),
        by: ContentSourceKind::SharedInstance,
        project: None,
        state,
    };
    Ok(Some((path, wanted)))
}

/// Adds the configs that stayed the same in the share, which `data` only lists. Without them they
/// would count as dropped, or the modpack's own would go over them.
fn add_unchanged_configs(data: &SharedInstanceInstallData, files: &mut Files) {
    let sent: HashSet<_> = data
        .external_files
        .iter()
        .map(|file| file.file_name.as_str())
        .collect();
    for file in &data.applied_files {
        let name = file.file_name.as_str();
        if file.file_type != CONFIG_FILE_TYPE
            || sent.contains(name)
            || !takes_config(name)
            || !is_shareable_file_path(name)
        {
            continue;
        }
        let Ok(path) = copal_files::clean(name) else {
            continue;
        };
        files.add(
            &path,
            WantedFile {
                from: Source::Here,
                sha1: file.sha1.to_ascii_lowercase(),
                size: Some(file.file_size),
                by: ContentSourceKind::SharedInstance,
                project: None,
                state: FileState::AsTheyLeftIt,
            },
        );
    }
}

/// The files that go or are replaced whoever they are of: what an owner's restore replaces of their
/// own content, the configs an owner takes, and the configs that left the share, where they are still
/// what it sent.
async fn replaces_these(
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    rows: &[TrackedFile],
) -> crate::Result<Vec<String>> {
    let mut these = Vec::new();
    if let Some(mut carried) = data.restore.clone() {
        let ids: Vec<_> =
            carried.version_ids.iter().map(String::as_str).collect();
        carried.project_ids = state
            .modrinth
            .versions(&ids)
            .await?
            .into_iter()
            .map(|version| version.project_id)
            .collect();
        let own = rows
            .iter()
            .filter(|row| row.source_kind == ContentSourceKind::Local);
        for row in own {
            let path = while_on(&row.relative_path);
            let (Some(kind), Some((_, name))) = (
                ProjectType::get_from_parent_folder(path),
                path.rsplit_once('/'),
            ) else {
                continue;
            };
            if replaced(
                Origin::Own,
                Some(&carried),
                row.version_id.as_deref(),
                row.project_id.as_deref(),
                &(kind, name.to_owned()),
            ) {
                these.push(path.to_owned());
            }
        }
    }

    if is_owners(data) {
        // They edit these to share them, so an older text of one is no reason to keep theirs.
        let configs = data.external_files.iter().filter(|file| {
            file.file_type == CONFIG_FILE_TYPE && takes_config(&file.file_name)
        });
        these.extend(configs.map(|file| file.file_name.clone()));
    }

    if data.removed_config_files.is_empty() {
        return Ok(these);
    }
    let writer = state.files.writer(instance_id).await?;
    for file in &data.removed_config_files {
        let name = &file.file_name;
        if takes_config(name)
            && instance_has_shared_file(
                &writer,
                name,
                file.file_size,
                Some(&file.sha1),
            )
            .await
            .unwrap_or(false)
        {
            these.push(name.clone());
        }
    }
    Ok(these)
}

/// The share's name, link and versions over what its modpack gives the instance.
async fn shared_details(
    state: &Engine,
    metadata: &InstanceMetadata,
    data: &SharedInstanceInstallData,
    side: Side,
    modpack: EditInstance,
) -> crate::Result<EditInstance> {
    let game_version = &data.game_version;
    let of_modpack = modpack.content_set_patch.as_ref();
    let loader = match of_modpack.and_then(|versions| versions.loader) {
        // A share without a loader comes as Fabric with no version, for the mods players add.
        Some(ModLoader::Vanilla) if data.loader_version.is_none() => {
            ModLoader::Vanilla
        }
        _ => data.loader,
    };
    let loader_version = if on_launcher_meta(loader).is_some() {
        let same = of_modpack.filter(|of| of.loader == Some(loader));
        let same = same.and_then(|of| of.loader_version.as_ref()?.as_deref());
        // One that the share leaves open stays, or every update would bring a newer one.
        let has = &metadata.applied_content_set;
        let has = (has.loader == loader && has.game_version == *game_version)
            .then_some(has.loader_version.as_deref())
            .flatten();
        let wanted = data.loader_version.as_deref().or(same).or(has);
        let wanted = wanted.unwrap_or("latest");
        let found =
            pack::loader_version(state, game_version, loader, wanted, side)
                .await?;
        Some(found.ok_or_else(|| ShareError::NoLoader {
            loader,
            game_version: game_version.clone(),
        })?)
    } else {
        data.loader_version.clone()
    };
    Ok(EditInstance {
        name: Some(data.name.clone()),
        // A linked server gives the instance its icon.
        icon_path: modpack
            .icon_path
            .clone()
            .filter(|_| data.linked_server.is_none()),
        link: Some(shared_instance_link(data.modpack.as_ref())),
        install_stage: None,
        content_set_patch: Some(AppliedContentSetPatch {
            source_kind: Some(ContentSourceKind::SharedInstance),
            game_version: Some(game_version.clone()),
            protocol_version: Some(None),
            loader: Some(loader),
            loader_version: Some(loader_version),
        }),
        ..modpack
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use ::instances::RecordError;
    use ::instances::apply::{FileChange, Placed, set_placed_file};
    use copal_library::Sha512;
    use serde_json::{Value, json};
    use sharing::history::restore::Carried;

    use super::*;
    use crate::api::pack::sandboxed_install::instance_metadata;
    use crate::install::plan::plan;
    use crate::rpc::tests::FakeModrinth;
    use crate::state::tests::{add_instance, add_server, config};

    const ID: &str = "local:member";

    fn sha1(text: &str) -> String {
        sha1_smol::Sha1::from(text).digest().to_string()
    }

    /// Modrinth, which has only these versions.
    async fn modrinth(versions: Value) -> String {
        let modrinth = FakeModrinth::default();
        let mut by_file = serde_json::Map::new();
        for version in versions.as_array().unwrap() {
            let sha1 = version["files"][0]["hashes"]["sha1"].as_str().unwrap();
            by_file.insert(sha1.to_owned(), version.clone());
        }
        modrinth.answer("/v2/versions", 200, versions);
        modrinth.answer("/v2/version_files", 200, Value::Object(by_file));
        modrinth.serve().await
    }

    /// An instance or a server that follows a share.
    struct Follower {
        _dir: tempfile::TempDir,
        engine: Arc<Engine>,
        folder: PathBuf,
    }

    impl Follower {
        async fn new(side: Side, versions: Value) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let mut config = config(dir.path().join("app")).await;
            config.modrinth_api = Some(modrinth(versions).await);
            let engine = Engine::new(config).await.unwrap();
            match side {
                Side::Client => add_instance(&engine, ID, "member").await,
                Side::Server => add_server(&engine, ID, "member", 25565).await,
            }
            let folder = engine.directories.instances_dir().join("member");
            std::fs::create_dir_all(&folder).unwrap();
            Self {
                _dir: dir,
                engine,
                folder,
            }
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.folder.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        fn read(&self, path: &str) -> String {
            std::fs::read_to_string(self.folder.join(path)).unwrap()
        }

        /// A mod that is installed, with its project and version.
        async fn has(
            &self,
            path: &str,
            by: ContentSourceKind,
            project: Option<(&str, &str)>,
        ) {
            self.write(path, path);
            let (project_id, version_id) = project
                .map(|(project, version)| (project.into(), version.into()))
                .unzip();
            let row = TrackedFile {
                relative_path: path.into(),
                source_kind: by,
                sha1: sha1(path),
                size: path.len() as u64,
                project_id,
                version_id,
            };
            let set = format!("content-set:{ID}");
            content_rows::upsert_tracked_file(
                &self.engine.pool,
                ID,
                &set,
                &row,
            )
            .await
            .unwrap();
        }

        /// A file that `by` placed here, as it still is.
        async fn got(&self, path: &str, by: ContentSourceKind) {
            if is_managed_content_path(path) {
                self.has(path, by, None).await;
            } else {
                self.write(path, path);
            }
            let placed = Placed {
                sha1: sha1(path),
                by,
                project_id: None,
                on: true,
            };
            let write = self.engine.pool.with_transaction(async |tx| {
                set_placed_file(&mut *tx, ID, path, Some(&placed)).await?;
                Ok::<_, RecordError>(())
            });
            write.await.unwrap();
        }

        /// The modpack the instance says it follows.
        async fn follows(&self, modpack: Option<&str>) {
            let link = match modpack {
                Some(version) => InstanceLink::ModrinthModpack {
                    project_id: "pack".into(),
                    version_id: version.into(),
                },
                None => InstanceLink::Unmanaged,
            };
            let edit = EditInstance {
                link: Some(link),
                ..EditInstance::default()
            };
            self.engine.instances.apply_edit(ID, edit).await.unwrap();
        }

        async fn asks(
            &self,
            data: &SharedInstanceInstallData,
            modpack: Option<Wanted>,
        ) -> crate::Result<Wanted> {
            let metadata = instance_metadata(&self.engine, ID).await?;
            wanted(&self.engine, &metadata, data, modpack).await
        }

        async fn wants(
            &self,
            data: &SharedInstanceInstallData,
            modpack: Option<Wanted>,
        ) -> Wanted {
            self.asks(data, modpack).await.unwrap()
        }

        /// The files an install of `wanted` would take away for good.
        async fn loses(&self, wanted: &Wanted) -> Vec<String> {
            let content = &self.engine.content_files;
            let current = content.current(ID, &wanted.asks()).await.unwrap();
            let plan = plan(&current, wanted, "old");
            let gone =
                plan.files.into_iter().filter_map(|change| match change {
                    FileChange::Remove { path, .. } => Some(path),
                    _ => None,
                });
            gone.collect()
        }
    }

    /// A share with these fields over those of an empty one.
    fn share(fields: Value) -> SharedInstanceInstallData {
        let mut data = json!({
            "shared_instance_id": "share", "manager_id": null,
            "name": "Friends", "version": 2, "modrinth_ids": [],
            "modpack": null, "game_version": "1.21.1", "loader": "vanilla",
            "loader_version": null,
        });
        for (field, value) in fields.as_object().unwrap() {
            data[field] = value.clone();
        }
        serde_json::from_value(data).unwrap()
    }

    /// A version of the modpack on Modrinth, which lists `unresolved` only by name.
    fn modpack_version(unresolved: &[&str]) -> Value {
        let mut modpack = version("pack-1", "pack.mrpack");
        modpack["dependencies"] = unresolved
            .iter()
            .map(|name| json!({ "dependency_type": "embedded", "file_name": name }))
            .collect();
        modpack
    }

    fn its_modpack() -> Value {
        json!({
            "project_id": "pack", "version_id": "pack-1", "title": "A pack",
            "icon_url": null,
        })
    }

    /// A file the share sends.
    fn sent(file_type: &str, name: &str) -> Value {
        json!({
            "file_name": name, "file_type": file_type, "url": "",
            "file_size": 4, "sha1": sha1(name),
        })
    }

    /// A config that stayed the same in the share.
    fn stayed(name: &str) -> Value {
        json!({
            "fileName": name, "fileType": CONFIG_FILE_TYPE, "fileSize": 4,
            "sha1": sha1(name), "sha256": "0".repeat(64),
            "object": "0".repeat(64), "objectSize": 4,
        })
    }

    /// What a modpack wants that has these files.
    fn modpack(by: ContentSourceKind, paths: &[&str]) -> Wanted {
        let file = |path: &str| WantedFile {
            from: Source::Pack {
                pack: Sha512::of(b"pack"),
                entry: format!("overrides/{path}"),
            },
            sha1: sha1(path),
            size: Some(1),
            by,
            project: None,
            state: FileState::AsTheyLeftIt,
        };
        Wanted {
            files: paths
                .iter()
                .map(|path| ((*path).to_owned(), file(path)))
                .collect(),
            replaces: Replaces::default(),
            details: EditInstance {
                name: Some("A pack".into()),
                icon_path: Some(Some("pack.png".into())),
                ..EditInstance::default()
            },
            repair: false,
        }
    }

    fn paths(wanted: &Wanted) -> Vec<&str> {
        wanted.files.keys().map(String::as_str).collect()
    }

    /// Each path with what is there and who brings it.
    fn summary(wanted: &Wanted) -> Vec<(String, String, ContentSourceKind)> {
        let files = wanted.files.iter();
        files
            .map(|(path, file)| (path.clone(), file.sha1.clone(), file.by))
            .collect()
    }

    /// A small update of such an instance became a reinstall with a backup for a small one, so
    /// canceling it left the pack's text in the person's files.
    #[tokio::test]
    async fn a_share_update_names_every_file_and_changes_none() {
        const PACK: ContentSourceKind = ContentSourceKind::ModrinthModpack;
        let member = Follower::new(Side::Client, json!([])).await;
        member.has("mods/here.jar", PACK, None).await;
        member.write("kubejs/own.js", "edited");
        member.write("options.txt", "edited");
        let small = share(json!({
            "modpack": its_modpack(),
            "external_files": [sent(CONFIG_FILE_TYPE, "config/new.toml")],
        }));
        let pack = || {
            modpack(
                PACK,
                &[
                    "kubejs/own.js",
                    "mods/gone.jar",
                    "mods/here.jar",
                    "options.txt",
                ],
            )
        };
        let wanted = member.wants(&small, Some(pack())).await;
        assert_eq!(
            paths(&wanted),
            [
                "config/new.toml",
                "kubejs/own.js",
                "mods/gone.jar",
                "mods/here.jar",
                "options.txt",
            ]
        );
        assert!(wanted.replaces.these.is_empty());
        assert_eq!(member.read("kubejs/own.js"), "edited");
        assert_eq!(member.read("options.txt"), "edited");
        assert!(!member.folder.join("mods/gone.jar").exists());
        assert!(!member.folder.join("config").exists());

        member.has("mods/gone.jar", PACK, None).await;
        let whole = member.wants(&small, Some(pack())).await;
        assert_eq!(summary(&whole), summary(&wanted));
    }

    /// It took every file of the pack for missing, and installed the pack again each time.
    #[tokio::test]
    async fn a_server_that_follows_a_share_with_a_modpack_has_what_it_wants() {
        let server = Follower::new(Side::Server, json!([])).await;
        const PACK: ContentSourceKind = ContentSourceKind::ModrinthModpack;
        const SHARE: ContentSourceKind = ContentSourceKind::SharedInstance;
        let mut extra = sent("mod", "extra.jar");
        extra["sha1"] = json!(sha1("mods/extra.jar"));
        let data = share(json!({
            "modpack": its_modpack(),
            "external_files": [extra],
        }));
        server.got("mods/a.jar", PACK).await;
        server.got("mods/extra.jar", SHARE).await;
        server.got("config/pack.toml", PACK).await;
        let pack = modpack(PACK, &["config/pack.toml", "mods/a.jar"]);
        let wanted = server.wants(&data, Some(pack)).await;
        assert_eq!(
            summary(&wanted),
            [
                ("config/pack.toml".into(), sha1("config/pack.toml"), PACK),
                ("mods/a.jar".into(), sha1("mods/a.jar"), PACK),
                ("mods/extra.jar".into(), sha1("mods/extra.jar"), SHARE),
            ]
        );
        let content = &server.engine.content_files;
        let current = content.current(ID, &wanted.asks()).await.unwrap();
        let files = plan(&current, &wanted, "old").files;
        assert!(files.is_empty(), "{files:?}");
    }

    /// Nothing says which config an owner stopped sharing, so an update on their other computer
    /// deleted it.
    #[tokio::test]
    async fn an_owner_keeps_a_config_they_only_stopped_sharing() {
        const SHARE: ContentSourceKind = ContentSourceKind::SharedInstance;
        let owner = Follower::new(Side::Client, json!([])).await;
        owner.got("config/unshared.toml", SHARE).await;
        owner.got("mods/dropped.jar", SHARE).await;
        let update = share(json!({ "role": "owner" }));
        let mut restore = share(json!({}));
        restore.restore = Some(Carried::new([], []));
        for data in [&update, &restore] {
            let wanted = owner.wants(data, None).await;
            assert_eq!(owner.loses(&wanted).await, ["mods/dropped.jar"]);
        }
        let member = owner.wants(&share(json!({})), None).await;
        assert_eq!(
            owner.loses(&member).await,
            ["config/unshared.toml", "mods/dropped.jar"]
        );
    }

    /// Unlinking the modpack changes only the link: its files still count as placed by it.
    #[tokio::test]
    async fn an_owner_who_unlinked_their_modpack_keeps_its_configs() {
        const PACK: ContentSourceKind = ContentSourceKind::ModrinthModpack;
        let owner = Follower::new(Side::Client, json!([])).await;
        owner.got("config/old.toml", PACK).await;
        owner.got("kubejs/old.js", PACK).await;
        let mut restore = share(json!({ "modpack": its_modpack() }));
        restore.restore = Some(Carried::new([], []));
        let pack = || Some(modpack(PACK, &["config/new.toml"]));

        owner.follows(None).await;
        let wanted = owner.wants(&restore, pack()).await;
        assert!(owner.loses(&wanted).await.is_empty());

        owner.follows(Some("pack-0")).await;
        let wanted = owner.wants(&restore, pack()).await;
        assert_eq!(
            owner.loses(&wanted).await,
            ["config/old.toml", "kubejs/old.js"]
        );
    }

    #[tokio::test]
    async fn an_owners_restore_puts_back_a_config_they_edited_since() {
        const SHARE: ContentSourceKind = ContentSourceKind::SharedInstance;
        let owner = Follower::new(Side::Client, json!([])).await;
        owner.got("config/a.toml", SHARE).await;
        owner.write("config/a.toml", "pushed since");
        let mut restore = share(json!({
            "external_files": [sent(CONFIG_FILE_TYPE, "config/a.toml")],
        }));
        restore.restore = Some(Carried::new([], []));
        let wanted = owner.wants(&restore, None).await;
        let content = &owner.engine.content_files;
        let current = content.current(ID, &wanted.asks()).await.unwrap();
        let files = plan(&current, &wanted, "old").files;
        assert!(
            matches!(&files[..], [FileChange::Replace { path, .. }] if path == "config/a.toml"),
            "{files:?}"
        );
    }

    /// A mod whose download names another version than Modrinth gives for its hash came back.
    #[tokio::test]
    async fn a_mod_the_share_left_out_by_its_version_stays_out() {
        const PACK: ContentSourceKind = ContentSourceKind::ModrinthModpack;
        let known = json!([version("out", "a.jar")]);
        let member = Follower::new(Side::Client, known).await;
        let data = share(json!({
            "modpack": its_modpack(),
            "removed_files": [{ "type": "version", "versionId": "out" }],
        }));
        for listed in [None, Some("another")] {
            let mut pack = modpack(
                PACK,
                &["config/paxi/a.jar", "mods/a.jar", "mods/b.jar"],
            );
            // The same file, at a path no share can leave out.
            pack.files.get_mut("config/paxi/a.jar").unwrap().sha1 =
                sha1("mods/a.jar");
            pack.files.get_mut("mods/a.jar").unwrap().project =
                listed.map(|version| ("project".into(), version.into()));
            let wanted = member.wants(&data, Some(pack)).await;
            assert_eq!(paths(&wanted), ["config/paxi/a.jar", "mods/b.jar"]);
        }
    }

    /// A share names a file that Modrinth lists only by name in the folder of the loader's addons.
    #[tokio::test]
    async fn a_file_the_share_left_out_by_its_other_path_stays_out() {
        const PACK: ContentSourceKind = ContentSourceKind::ModrinthModpack;
        let pack =
            || Some(modpack(PACK, &["mods/b.jar", "resourcepacks/a.zip"]));
        let data = share(json!({
            "modpack": its_modpack(),
            "removed_files": [
                { "type": "path", "parent": "mods", "filename": "a.zip" },
            ],
        }));
        let listed = json!([modpack_version(&["a.zip"])]);
        let member = Follower::new(Side::Client, listed).await;
        let wanted = member.wants(&data, pack()).await;
        assert_eq!(paths(&wanted), ["mods/b.jar"]);

        let member = Follower::new(Side::Client, json!([])).await;
        let error = member.asks(&data, pack()).await.unwrap_err();
        assert!(matches!(
            error.downcast_ref::<ShareError>(),
            Some(ShareError::ModpackGone)
        ));
    }

    #[tokio::test]
    async fn a_share_of_a_vanilla_modpack_stays_vanilla() {
        let member = Follower::new(Side::Client, json!([])).await;
        // As a share without a loader comes.
        let data = share(json!({
            "modpack": its_modpack(), "loader": "fabric",
            "game_version": "1.12.2",
        }));
        let mut pack = modpack(ContentSourceKind::ModrinthModpack, &[]);
        pack.details.content_set_patch = Some(AppliedContentSetPatch {
            source_kind: None,
            game_version: Some("1.12.2".into()),
            protocol_version: None,
            loader: Some(ModLoader::Vanilla),
            loader_version: Some(None),
        });
        let wanted = member.wants(&data, Some(pack)).await;
        let versions = wanted.details.content_set_patch.unwrap();
        assert_eq!(versions.loader, Some(ModLoader::Vanilla));
        assert_eq!(versions.loader_version, Some(None));
    }

    #[tokio::test]
    async fn the_shares_files_go_over_those_of_its_modpack() {
        let listed = json!([modpack_version(&[])]);
        let member = Follower::new(Side::Client, listed).await;
        let data = share(json!({
            "modpack": its_modpack(),
            "linked_server": { "domain": "a.example", "region": "eu" },
            "removed_files": [
                { "type": "path", "parent": "mods", "filename": "out.jar" },
            ],
            "external_files": [
                sent("mod", "both.jar"),
                sent(CONFIG_FILE_TYPE, "config/both.toml"),
                sent(CONFIG_FILE_TYPE, "ops.json"),
            ],
            "applied_files": [
                stayed("config/both.toml"),
                stayed("config/same.toml"),
                stayed("whitelist.json"),
            ],
        }));
        let pack = modpack(
            ContentSourceKind::ModrinthModpack,
            &[
                "config/both.toml",
                "config/pack.toml",
                "config/same.toml",
                "mods/both.jar",
                "mods/out.jar",
                "mods/pack.jar",
                "ops.json",
                "server.properties",
                "servers.dat",
            ],
        );
        let wanted = member.wants(&data, Some(pack)).await;
        assert_eq!(
            paths(&wanted),
            [
                "config/both.toml",
                "config/pack.toml",
                "config/same.toml",
                "mods/both.jar",
                "mods/pack.jar",
                "server.properties",
            ]
        );
        for path in ["mods/both.jar", "config/both.toml"] {
            assert!(matches!(wanted.files[path].from, Source::Shared(_)));
        }
        assert!(matches!(
            wanted.files["config/same.toml"].from,
            Source::Here
        ));
        assert!(matches!(
            wanted.files["config/pack.toml"].from,
            Source::Pack { .. }
        ));
        assert_eq!(wanted.details.name.as_deref(), Some("Friends"));
        assert!(wanted.details.icon_path.is_none());
        assert!(matches!(
            wanted.details.link,
            Some(::instances::InstanceLink::SharedInstance {
                modpack_version_id: Some(ref version), ..
            }) if version == "pack-1"
        ));
    }

    #[tokio::test]
    async fn a_config_that_left_the_share_goes_unless_it_was_edited() {
        let member = Follower::new(Side::Client, json!([])).await;
        member.write("config/left.toml", "sent");
        member.write("config/edited.toml", "mine");
        member.write("ops.json", "sent");
        let left = ["config/left.toml", "config/edited.toml", "ops.json"].map(
            |name| {
                json!({
                    "file_name": name, "file_size": 4, "sha1": sha1("sent"),
                })
            },
        );
        let data = share(json!({ "removed_config_files": left }));
        let wanted = member.wants(&data, None).await;
        assert_eq!(wanted.replaces.these, ["config/left.toml"]);
    }

    #[tokio::test]
    async fn a_restore_replaces_what_the_owner_shared_and_keeps_the_rest() {
        const LOCAL: ContentSourceKind = ContentSourceKind::Local;
        let owner =
            Follower::new(Side::Client, json!([version("shared", "a.jar")]))
                .await;
        let newer = Some(("project", "newer"));
        owner.has("mods/a-newer.jar", LOCAL, newer).await;
        owner.has("mods/pushed.jar.disabled", LOCAL, None).await;
        owner.has("mods/unpushed.jar", LOCAL, None).await;
        let mut data = share(json!({}));
        let update = owner.wants(&data, None).await;
        assert!(update.replaces.these.is_empty());

        data.restore = Some(Carried::new(
            ["shared".to_owned()],
            [(ProjectType::Mod, "pushed.jar".to_owned())],
        ));
        let restore = owner.wants(&data, None).await;
        assert_eq!(
            restore.replaces.these,
            ["mods/a-newer.jar", "mods/pushed.jar"]
        );
    }

    fn version(id: &str, filename: &str) -> Value {
        json!({
            "id": id, "project_id": "project", "author_id": "a", "name": "A",
            "version_number": "1", "version_type": "release",
            "status": "listed", "featured": false,
            "date_published": "2020-01-01T00:00:00Z", "downloads": 0,
            "loaders": ["fabric"], "game_versions": ["1.21.1"],
            "dependencies": [],
            "files": [{
                "url": "https://cdn.modrinth.com/a.jar", "filename": filename,
                "primary": true, "size": 4, "hashes": { "sha1": sha1(&format!("mods/{filename}")) },
            }],
        })
    }

    #[tokio::test]
    async fn a_version_modrinth_no_longer_offers_stays_installed() {
        const SHARED: ContentSourceKind = ContentSourceKind::SharedInstance;
        let member =
            Follower::new(Side::Client, json!([version("offered", "a.jar")]))
                .await;
        let gone = Some(("old", "gone"));
        member.has("mods/gone.jar.disabled", SHARED, gone).await;
        let data = share(json!({
            "modrinth_ids": ["offered", "gone", "never-had"],
        }));
        let wanted = member.wants(&data, None).await;
        assert_eq!(paths(&wanted), ["mods/a.jar", "mods/gone.jar"]);
        let offered = &wanted.files["mods/a.jar"];
        assert!(matches!(offered.from, Source::Download { .. }));
        let gone = &wanted.files["mods/gone.jar"];
        assert!(matches!(gone.from, Source::Here));
        assert_eq!(gone.state, FileState::AsTheyLeftIt);
    }

    #[tokio::test]
    async fn a_servers_data_packs_go_in_the_world_it_will_run() {
        let mut data_pack = version("data", "a.zip");
        data_pack["loaders"] = json!(["datapack"]);
        let server = Follower::new(Side::Server, json!([data_pack])).await;
        let data = share(json!({
            "modpack": its_modpack(), "modrinth_ids": ["data"],
        }));
        let goes_in = async |world: &str| {
            let mut pack = modpack(
                ContentSourceKind::SharedInstance,
                &["server.properties"],
            );
            pack.files.get_mut(PROPERTIES).unwrap().from =
                Source::Text(b"motd=Hi\nlevel-name=sky\n".to_vec());
            let wanted = server.wants(&data, Some(pack)).await;
            let path = format!("{world}/datapacks/a.zip");
            assert!(wanted.files.contains_key(&path), "{path}");
        };
        goes_in("sky").await;
        server.write(PROPERTIES, "level-name=mine");
        goes_in("mine").await;
        // It has this setting, so the modpack does not give it one.
        server.write(PROPERTIES, "level-name=");
        goes_in("world").await;
        server.write(PROPERTIES, "motd=Mine");
        goes_in("sky").await;
        server.write("world/level.dat", "played");
        goes_in("world").await;
    }

    #[tokio::test]
    async fn a_share_never_writes_outside_the_instance() {
        let member = Follower::new(Side::Client, json!([])).await;
        for (file_type, name) in [
            ("mod", "../a.jar"),
            ("mod", "sub/a.jar"),
            ("mod", "C:a.jar"),
            ("unknown", "a.jar"),
            (CONFIG_FILE_TYPE, "../a.txt"),
            (CONFIG_FILE_TYPE, "/etc/a.txt"),
            (CONFIG_FILE_TYPE, "mods/a.jar"),
        ] {
            let data =
                share(json!({ "external_files": [sent(file_type, name)] }));
            let error = member.asks(&data, None).await.unwrap_err();
            assert!(
                matches!(
                    error.downcast_ref::<ShareError>(),
                    Some(ShareError::File(file)) if file == name
                ),
                "{name}: {error:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_share_with_a_modpack_is_refused_without_it() {
        let member = Follower::new(Side::Client, json!([])).await;
        let data = share(json!({ "modpack": its_modpack() }));
        let error = member.asks(&data, None).await.unwrap_err();
        assert!(matches!(
            error.downcast_ref::<ShareError>(),
            Some(ShareError::NoModpack)
        ));
    }
}
