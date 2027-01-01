//! What a shared instance wants: its own files over those of its modpack.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::Path;

use ::instances::instances::{AppliedContentSetPatch, EditInstance};
use ::instances::{ContentSourceKind, ModLoader, ProjectType};
use copal_files::{Folder, fold_case};
use shared::Side;
use shared::safe_path::is_safe_file_name;
use sharing::history::restore::{Origin, replaced};
use sharing::install::ModpackFile;
use sharing::versions::RemovedFileRules;

use super::pack::{self, Files};
use super::{FileState, Replaces, Source, Wanted, WantedFile};
use crate::Engine;
use crate::api::instance::{
    CONFIG_FILE_TYPE, CONFIG_SYNC_ENABLED, get_full_path,
    is_shareable_file_path,
};
use crate::api::server_list::MODPACK_SERVER_PATHS;
use crate::games::on_launcher_meta;
use crate::install::shared_instance::{
    instance_has_shared_file, shared_instance_link,
};
use crate::install::{
    SharedInstanceExternalFileData, SharedInstanceInstallData,
};
use crate::saved::Freshness;
use crate::state::content_store::is_managed_content_path;
use crate::state::instances::adapters::sqlite::content_rows::{
    self, TrackedFile,
};
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::util::server_files::{self, PROPERTIES};

rsfx::import!({ DependencyType, Version } from "@amberite/contracts/modrinth");
rsfx::import!({ RemovedFile } from "@amberite/contracts/backend");

/// The most of a `server.properties` that is read.
const MAX_PROPERTIES: u64 = 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ShareError {
    #[error("The modpack of this shared instance is not here.")]
    NoModpack,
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
    instance_id: &str,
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

    let side = instance_rows::instance_side(instance_id, &state.pool).await?;
    let rows: Vec<_> = content_rows::tracked_files(&state.pool, instance_id)
        .await?
        .into_iter()
        .map(|(row, _)| row)
        .collect();
    let data_packs =
        data_pack_folder(state, instance_id, side, modpack.as_ref()).await?;

    let mut files = Files::new(pack::IGNORES_CASE);
    let mut details = EditInstance::default();
    if let Some(modpack) = modpack {
        let removed = RemovedFromPack::of(state, data, &modpack).await?;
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
            placed: [ContentSourceKind::SharedInstance]
                .into_iter()
                .chain(pack::PLACED)
                .collect(),
            these: replaces_these(state, instance_id, data, &rows).await?,
        },
        details: shared_details(state, data, side, details).await?,
        repair: false,
    })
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
struct RemovedFromPack<'a> {
    removed: &'a [RemovedFile],
    /// The Modrinth version of a file the modpack itself has, by SHA-1.
    versions: HashMap<String, String>,
    /// The files Modrinth lists for the modpack by their name only, and the folder that a share
    /// says they are in.
    unresolved: HashSet<String>,
    unresolved_in: &'static str,
}

impl<'a> RemovedFromPack<'a> {
    async fn of(
        state: &Engine,
        data: &'a SharedInstanceInstallData,
        modpack: &Wanted,
    ) -> crate::Result<Self> {
        let removed = &data.removed_files;
        let mut versions = HashMap::new();
        if removed
            .iter()
            .any(|file| matches!(file, RemovedFile::Version { .. }))
        {
            let sha1s: Vec<_> = modpack
                .files
                .iter()
                .filter(|(path, file)| {
                    file.project.is_none() && is_managed_content_path(path)
                })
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
            && let Some(modpack) = &data.modpack
            && let Some(version) =
                state.modrinth.version(&modpack.version_id).await?
        {
            unresolved = unresolved_files(version);
        }
        let loader = modpack
            .details
            .content_set_patch
            .as_ref()
            .and_then(|versions| versions.loader)
            .unwrap_or(data.loader);
        Ok(Self {
            removed,
            versions,
            unresolved,
            unresolved_in: if loader == ModLoader::Vanilla {
                "datapacks"
            } else {
                "mods"
            },
        })
    }

    fn has(&self, path: &str, file: &WantedFile) -> bool {
        let name = path.rsplit_once('/').map(|(_, name)| name);
        let version_id = match &file.project {
            Some((_, version)) => Some(version.clone()),
            None => self.versions.get(&file.sha1).cloned(),
        };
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

/// The folder that data packs go in. A new server gets its world's name from the modpack, which has
/// not placed its `server.properties` yet.
async fn data_pack_folder(
    state: &Engine,
    instance_id: &str,
    side: Side,
    modpack: Option<&Wanted>,
) -> crate::Result<String> {
    if side == Side::Server
        && let Some(Source::Text(text)) = modpack
            .and_then(|modpack| modpack.files.get(PROPERTIES))
            .map(|file| &file.from)
        && let Some(level) = level_name(text)
    {
        let path = get_full_path(state, instance_id).await?;
        let has_level =
            tokio::task::spawn_blocking(move || names_level(&path)).await?;
        if !has_level {
            return Ok(format!("{level}/datapacks"));
        }
    }
    Ok(state
        .content_files
        .content_folder(instance_id, ProjectType::DataPack)
        .await?)
}

/// The world that the text of a `server.properties` names.
fn level_name(text: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(text);
    let line = text
        .lines()
        .find(|line| server_files::property_key(line) == Some("level-name"))?;
    let (_, name) = line.split_once(['=', ':'])?;
    copal_files::clean(name.trim()).ok()
}

fn names_level(server: &Path) -> bool {
    let properties = Folder::open(server)
        .and_then(|folder| folder.open_file(PROPERTIES))
        .ok()
        .flatten();
    let mut text = Vec::new();
    properties.is_some_and(|file| {
        file.take(MAX_PROPERTIES).read_to_end(&mut text).is_ok()
            && level_name(&text).is_some()
    })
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
        state: FileState::On,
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

/// The files that no share or pack placed and that still go: what an owner's restore replaces of
/// their own content, and the configs that left the share, where they are still what it sent.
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
    data: &SharedInstanceInstallData,
    side: Side,
    modpack: EditInstance,
) -> crate::Result<EditInstance> {
    let game_version = &data.game_version;
    let loader = data.loader;
    let loader_version = if on_launcher_meta(loader).is_some() {
        let wanted = data.loader_version.as_deref().unwrap_or("latest");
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

    use copal_library::Sha512;
    use serde_json::{Value, json};
    use sharing::history::restore::Carried;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::*;
    use crate::state::tests::{add_instance, add_server, config};

    const ID: &str = "local:member";

    fn sha1(text: &str) -> String {
        sha1_smol::Sha1::from(text).digest().to_string()
    }

    /// Modrinth, which answers every request with these versions.
    async fn modrinth(versions: Value) -> String {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v2/", listener.local_addr().unwrap());
        let body = versions.to_string();
        let answer = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                while stream.read_line(&mut line).await.unwrap() > 2 {
                    line.clear();
                }
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        url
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

        async fn wants(
            &self,
            data: &SharedInstanceInstallData,
            modpack: Option<Wanted>,
        ) -> Wanted {
            wanted(&self.engine, ID, data, modpack).await.unwrap()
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

    /// A server's rows say that the share brought the pack's files, which were once taken for
    /// missing, so its update installed the pack again each time and then failed.
    #[tokio::test]
    async fn a_server_that_follows_a_share_with_a_modpack_has_what_it_wants() {
        let server = Follower::new(Side::Server, json!([])).await;
        let data = share(json!({
            "modpack": its_modpack(),
            "external_files": [sent("mod", "extra.jar")],
        }));
        for by in [
            ContentSourceKind::SharedInstance,
            ContentSourceKind::ModrinthModpack,
        ] {
            server.has("mods/a.jar", by, None).await;
            let first = server
                .wants(&data, Some(modpack(by, &["mods/a.jar"])))
                .await;
            assert_eq!(
                summary(&first),
                [
                    ("mods/a.jar".to_owned(), sha1("mods/a.jar"), by),
                    (
                        "mods/extra.jar".to_owned(),
                        sha1("extra.jar"),
                        ContentSourceKind::SharedInstance
                    ),
                ]
            );
            assert!(first.replaces.placed.contains(&by));
            let again = server
                .wants(&data, Some(modpack(by, &["mods/a.jar"])))
                .await;
            assert_eq!(summary(&again), summary(&first));
        }
    }

    #[tokio::test]
    async fn the_shares_files_go_over_those_of_its_modpack() {
        let member = Follower::new(Side::Client, json!([])).await;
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
                "primary": true, "size": 4, "hashes": { "sha1": sha1("a") },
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
        assert_eq!(offered.state, FileState::On);
        let gone = &wanted.files["mods/gone.jar"];
        assert!(matches!(gone.from, Source::Here));
        assert_eq!(gone.state, FileState::AsTheyLeftIt);
    }

    #[tokio::test]
    async fn a_servers_data_packs_go_in_the_world_its_modpack_names() {
        let server = Follower::new(Side::Server, json!([])).await;
        let data = share(json!({
            "modpack": its_modpack(),
            "external_files": [sent("datapack", "a.zip")],
        }));
        let pack = || {
            let mut pack = modpack(
                ContentSourceKind::SharedInstance,
                &["server.properties"],
            );
            pack.files.get_mut(PROPERTIES).unwrap().from =
                Source::Text(b"motd=Hi\nlevel-name=sky\n".to_vec());
            Some(pack)
        };
        let new = server.wants(&data, pack()).await;
        assert!(new.files.contains_key("sky/datapacks/a.zip"));
        server.write(PROPERTIES, "level-name=mine");
        let old = server.wants(&data, pack()).await;
        assert!(old.files.contains_key("mine/datapacks/a.zip"));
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
            let error =
                wanted(&member.engine, ID, &data, None).await.unwrap_err();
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
        let error = wanted(&member.engine, ID, &data, None).await.unwrap_err();
        assert!(matches!(
            error.downcast_ref::<ShareError>(),
            Some(ShareError::NoModpack)
        ));
    }
}
