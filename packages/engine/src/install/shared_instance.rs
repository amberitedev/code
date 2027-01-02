use super::diagnostics::install_step;
use super::events::InstallProgressReporter;
use super::model::{
    InstallPhaseDetails, InstallPhaseId, SharedInstanceInstallData,
    SharedInstanceInstallModpack,
};
use super::new_worlds::NewWorlds;
use super::ready::OWNER_KIND;
use super::recovery::without_linked;
use super::runner::{linked_pack, linked_version, missing_pack_version_error};
use super::wanted::{Source, Wanted, WantedFile, share};
use crate::api::pack::install_from::{
    CreatePack, CreatePackLocation, generate_pack_from_version_id_with_reporter,
};
use crate::api::pack::player_install::{
    Over, PackSettings, old_pack, read_pack,
};
use crate::api::pack::sandboxed_install::{
    aside, change, instance_dir, instance_metadata, keep_pack, pack_before,
    wanted_by_share,
};
use crate::instances::files::InstanceFileWriter;
use crate::state::{Engine, PackOverrides, PackServers};
use crate::util::fetch::DownloadReason;
use crate::workflows::RunProgress;
use ::instances::apply::placed_files;
use ::instances::{
    ContentSetSyncStatus, ContentSourceKind, InstanceLink, InstanceMetadata,
    ModLoader, SharedInstanceAttachmentInput, SharedInstanceRole,
};
use rsfx::sql_sqlite::SqliteClient;
use std::collections::HashSet;

/// Icon used for linked-server instances whose server has no icon of its own. A copy inside this
/// crate: Cargo records a file outside it by the absolute path of the checkout that compiled it,
/// and recompiles the engine everywhere once that checkout is gone.
const DEFAULT_SERVER_ICON: &[u8] =
    include_bytes!("../../assets/minecraft_server_icon.png");

pub(crate) async fn attach_pending_shared_instance(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    pool: &SqliteClient,
) -> crate::Result<()> {
    ::instances::commands::attach_shared_instance(
        instance_id,
        SharedInstanceAttachmentInput {
            id: data.shared_instance_id.clone(),
            role: data.role,
            restored_from_remote: data.restored_from_remote,
            manager_id: data.manager_id.clone(),
            server_manager_name: data.server_manager_name.clone(),
            server_manager_icon_url: data.server_manager_icon_url.clone(),
            linked_user_id: data.linked_user_id.clone(),
            status: ContentSetSyncStatus::NotReady,
            applied_version: None,
            applied_backtrack_version: None,
            latest_version: Some(data.version),
        },
        pool,
    )
    .await?;
    Ok(())
}

/// The icon a linked-server instance should use: the server's own icon, or the
/// default server icon when it has none.
pub(super) async fn linked_server_icon(
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<String> {
    match &data.server_manager_icon_url {
        Some(icon) => Ok(icon.clone()),
        None => Ok(state
            .icons
            .cache(bytes::Bytes::from_static(DEFAULT_SERVER_ICON))
            .await?
            .to_string_lossy()
            .to_string()),
    }
}

pub(crate) async fn finalize_shared_instance_attachment(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    // An owner who restored a kept version stays its owner, with changes to push unless the
    // version is the latest.
    if let Some(owner) = ::instances::get_instance(instance_id, &state.pool)
        .await?
        .and_then(|metadata| metadata.shared_instance)
        .filter(|attachment| attachment.role == SharedInstanceRole::Owner)
    {
        // An update brings the latest, also when it is newer than the one known here.
        let latest = data.restore.is_none()
            || owner.latest_version == Some(data.version);
        if latest {
            keep_applied_files(instance_id, data, state).await?;
            ::instances::commands::set_shared_instance_pushed_version(
                instance_id,
                None,
                &state.pool,
            )
            .await?;
        } else {
            crate::api::instance::set_removed_files(
                instance_id,
                &data.removed_files,
                &state.pool,
            )
            .await?;
        }
        return Ok(::instances::commands::set_shared_instance_sync_status(
            instance_id,
            if latest {
                ContentSetSyncStatus::UpToDate
            } else {
                ContentSetSyncStatus::Stale
            },
            if latest {
                Some(data.version)
            } else {
                owner.applied_version
            },
            if latest {
                Some(data.version)
            } else {
                owner.latest_version
            },
            &state.pool,
        )
        .await?);
    }
    if let Some(server) = &data.linked_server {
        let icon = linked_server_icon(data, state).await?;
        let icon_path =
            crate::api::instance::resolve_icon_path(Some(&icon), false, state)
                .await?;
        crate::api::instance::edit_icon(
            state,
            instance_id,
            icon_path.as_deref().map(std::path::Path::new),
        )
        .await?;
        state
            .worlds
            .ensure_managed_server(
                instance_id,
                data.server_manager_name
                    .clone()
                    .unwrap_or_else(|| data.name.clone()),
                server.domain.clone(),
            )
            .await?;
    }
    ::instances::commands::attach_shared_instance(
        instance_id,
        SharedInstanceAttachmentInput {
            id: data.shared_instance_id.clone(),
            role: data.role,
            restored_from_remote: data.restored_from_remote,
            manager_id: data.manager_id.clone(),
            server_manager_name: data.server_manager_name.clone(),
            server_manager_icon_url: data.server_manager_icon_url.clone(),
            linked_user_id: data.linked_user_id.clone(),
            status: ContentSetSyncStatus::UpToDate,
            applied_version: Some(data.version),
            applied_backtrack_version: None,
            latest_version: Some(data.version),
        },
        &state.pool,
    )
    .await?;
    keep_applied_files(instance_id, data, state).await
}

async fn keep_applied_files(
    instance_id: &str,
    data: &SharedInstanceInstallData,
    state: &Engine,
) -> crate::Result<()> {
    crate::api::instance::set_applied_files(
        instance_id,
        data.version,
        &data.applied_files,
        &state.pool,
    )
    .await?;
    crate::api::instance::set_removed_files(
        instance_id,
        &data.removed_files,
        &state.pool,
    )
    .await
}

/// Applies a version of the share to an instance that is there, which changes all of its files at once
/// or none. Boxes the stage before its caller polls it.
#[inline(never)]
pub(crate) fn apply_shared_instance_update(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> impl std::future::Future<Output = crate::Result<()>> + Send {
    install_step(
        report.execution_id(),
        "apply_shared_instance_update",
        move || apply(report, state, instance_id, data, false),
    )
}

/// Installs the version of the share that an instance was made for.
#[inline(never)]
pub(crate) fn install_shared_instance(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
) -> impl std::future::Future<Output = crate::Result<()>> + Send {
    install_step(
        report.execution_id(),
        "install_shared_instance",
        move || apply(report, state, instance_id, data, true),
    )
}

async fn apply(
    report: &RunProgress,
    state: &Engine,
    instance_id: &str,
    data: &SharedInstanceInstallData,
    is_new: bool,
) -> crate::Result<()> {
    let about = || InstallPhaseDetails::Instance {
        name: data.name.clone(),
    };
    report.update(InstallPhaseId::PreparingInstance, None, about());
    let reporter = InstallProgressReporter::run(report.clone());
    let show = |phase, progress| {
        reporter.show(phase, progress, about());
    };
    let metadata = instance_metadata(state, instance_id).await?;
    let is_server = metadata.instance.kind.is_server();
    let changes_pack =
        is_new || shared_instance_update_requires_full_apply(&metadata, data);
    let keep_icon = !changes_pack
        || data.linked_server.is_some()
        || metadata.instance.icon_path.is_some();

    // The pack whose files are there, to tell which settings someone changed.
    let next = data.modpack.as_ref().map(|pack| pack.version_id.as_str());
    let now = linked_version(&metadata).map(|(_, version)| version);
    let before = if is_server {
        pack_before(state, instance_id)
            .await?
            .map(|pack| pack.sha512)
    } else if now == next {
        None
    } else {
        match linked_pack(report, state, &metadata).await? {
            Some(old) => Some(old_pack(state, &metadata, &old).await?),
            None => None,
        }
    };

    let (mut modpack, mut settings, mut meta) = (None, None, None);
    let mut followed = None;
    if let Some(pack) = &data.modpack {
        let pack =
            get_pack(&reporter, state, instance_id, pack, keep_icon).await?;
        if is_server {
            modpack = Some(wanted_by_share(state, &metadata, &pack).await?);
            let brings_icon = !keep_icon && pack.description.icon.is_none();
            settings = Some(PackSettings::of_server(brings_icon));
            followed = Some(pack.file);
        } else {
            let over = Over {
                reason: DownloadReason::Modpack,
                ignore_servers: data.linked_server.is_some(),
                keep_icon,
                old: None,
                repair: false,
            };
            let pack = read_pack(state, &metadata, pack, over, &show).await?;
            modpack = Some(pack.wanted);
            settings = Some(pack.settings);
            meta = pack.meta;
        }
    }

    let mut wanted = share::wanted(state, &metadata, data, modpack).await?;
    leave_linked(state, &metadata, changes_pack, &mut wanted).await?;
    let worlds = NewWorlds::of(state, instance_id).await?;
    if changes_pack {
        state.before_pack_update(instance_id).await?;
    }
    change(
        state,
        &metadata,
        Some(&worlds),
        wanted,
        aside(&format!("v{}", data.version)),
        before,
        meta.as_ref(),
        &show,
    )
    .await?;
    if let Some(file) = &followed {
        keep_pack(state, instance_id, file).await?;
    }
    // After an install that failed, a retry finds what it got. Its cancel lets go of that.
    state.content_store.release(OWNER_KIND, instance_id).await?;

    let settings = settings.filter(|_| changes_pack);
    if data.linked_server.is_some() && settings.is_none() {
        let lists = state.worlds.lists();
        lists.discard_modpack_servers(instance_id).await?;
    }
    if let Some(settings) = settings {
        settings.settle(state, &metadata).await?;
    } else if changes_pack {
        let overrides = PackOverrides {
            servers: PackServers::Untouched,
            game_options: None,
        };
        state.after_pack_update(instance_id, overrides).await?;
    }
    if changes_pack {
        state.games.install_for(instance_id, &reporter).await?;
    }
    worlds.move_in(state).await
}

/// Takes the files behind a link out of `wanted` that the update does not change, as it is refused for
/// the others.
async fn leave_linked(
    state: &Engine,
    metadata: &InstanceMetadata,
    changes_pack: bool,
    wanted: &mut Wanted,
) -> crate::Result<()> {
    let placed = placed_files(&state.pool, &metadata.instance.id).await?;
    let stays = |path: &String, file: &WantedFile| {
        if file.by != ContentSourceKind::SharedInstance {
            return !changes_pack;
        }
        matches!(file.from, Source::Here)
            || placed.get(path).is_some_and(|placed| {
                placed.sha1.eq_ignore_ascii_case(&file.sha1)
            })
    };
    let files = wanted.files.iter();
    let same: Vec<String> = files
        .filter(|(path, file)| stays(path, file))
        .map(|(path, _)| path.clone())
        .collect();
    let folder = instance_dir(state, metadata);
    let free = without_linked(&folder, same.clone()).await?;
    let free: HashSet<String> = free.into_iter().collect();
    for path in same.into_iter().filter(|path| !free.contains(path)) {
        wanted.files.remove(&path);
        wanted.replaces.not.push(path);
    }
    Ok(())
}

async fn get_pack(
    reporter: &InstallProgressReporter,
    state: &Engine,
    instance_id: &str,
    modpack: &SharedInstanceInstallModpack,
    keep_icon: bool,
) -> crate::Result<CreatePack> {
    Box::pin(generate_pack_from_version_id_with_reporter(
        state,
        modpack.project_id.clone(),
        modpack.version_id.clone(),
        modpack.title.clone(),
        modpack.icon_url.clone().filter(|_| !keep_icon),
        instance_id.to_owned(),
        DownloadReason::Modpack,
        reporter.clone(),
        false,
    ))
    .await?
    .ok_or_else(missing_pack_version_error)
}

/// Whether the update changes the modpack or the versions of the game, and not only files.
pub(super) fn shared_instance_update_requires_full_apply(
    metadata: &InstanceMetadata,
    data: &SharedInstanceInstallData,
) -> bool {
    let (current_modpack_project_id, current_modpack_version_id) =
        match &metadata.link {
            InstanceLink::SharedInstance {
                modpack_project_id,
                modpack_version_id,
            } => (modpack_project_id.as_deref(), modpack_version_id.as_deref()),
            _ => return true,
        };
    let next_modpack_project_id = data
        .modpack
        .as_ref()
        .map(|modpack| modpack.project_id.as_str());
    let next_modpack_version_id = data
        .modpack
        .as_ref()
        .map(|modpack| modpack.version_id.as_str());

    // A share can leave the version open. One of a vanilla modpack comes as Fabric then.
    let has = &metadata.applied_content_set;
    let loader_changes = match &data.loader_version {
        Some(version) => {
            has.loader != data.loader
                || has.loader_version.as_ref() != Some(version)
        }
        None => {
            has.loader != data.loader
                && !(has.loader == ModLoader::Vanilla && data.modpack.is_some())
        }
    };
    current_modpack_project_id != next_modpack_project_id
        || current_modpack_version_id != next_modpack_version_id
        || metadata.applied_content_set.game_version != data.game_version
        || loader_changes
}

pub(super) fn shared_instance_pack_location(
    modpack: SharedInstanceInstallModpack,
) -> CreatePackLocation {
    CreatePackLocation::FromVersionId {
        project_id: modpack.project_id,
        version_id: modpack.version_id,
        title: modpack.title,
        icon_url: modpack.icon_url,
    }
}

pub(super) fn shared_instance_link(
    modpack: Option<&SharedInstanceInstallModpack>,
) -> InstanceLink {
    InstanceLink::SharedInstance {
        modpack_project_id: modpack.map(|modpack| modpack.project_id.clone()),
        modpack_version_id: modpack.map(|modpack| modpack.version_id.clone()),
    }
}

/// Whether the instance already has this exact shared file, so the download
/// can be skipped. Without a hash from the server it is treated as changed.
pub(crate) async fn instance_has_shared_file(
    writer: &InstanceFileWriter,
    file_name: &str,
    file_size: u64,
    sha1: Option<&str>,
) -> crate::Result<bool> {
    let Some(expected_sha1) = sha1 else {
        return Ok(false);
    };
    let path = writer.destination(file_name).await?;
    let is_same_size =
        tokio::fs::symlink_metadata(&path)
            .await
            .is_ok_and(|metadata| {
                metadata.is_file() && metadata.len() == file_size
            });
    if !is_same_size {
        return Ok(false);
    }

    let (_, sha1) = ::instances::content_hash::sha1_file_async(&path).await?;
    Ok(sha1.eq_ignore_ascii_case(expected_sha1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::instance::CONFIG_FILE_TYPE;
    use crate::state::tests::{add_instance, add_server, engine};

    fn sha1(text: &str) -> String {
        sha1_smol::Sha1::from(text).digest().to_string()
    }

    /// An instance that follows a share.
    struct Member {
        dir: tempfile::TempDir,
        engine: std::sync::Arc<Engine>,
        instance: std::path::PathBuf,
    }

    const MEMBER: &str = "local:member";

    impl Member {
        async fn new(is_server: bool) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let engine = engine(dir.path().join("app")).await;
            if is_server {
                add_server(&engine, MEMBER, "member", 25565).await;
            } else {
                add_instance(&engine, MEMBER, "member").await;
            }
            let link = ::instances::EditInstance {
                link: Some(shared_instance_link(None)),
                ..Default::default()
            };
            engine.instances.apply_edit(MEMBER, link).await.unwrap();
            let instance = engine.directories.instances_dir().join("member");
            std::fs::create_dir_all(&instance).unwrap();
            Self {
                dir,
                engine,
                instance,
            }
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.instance.join(path)).ok()
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.instance.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        /// Applies a version: the files it sends with their type, the configs that `stayed` the
        /// same and the ones that `left` it.
        async fn apply(
            &self,
            sent: &[(&str, &str, &str)],
            stayed: &[&str],
            left: &[(&str, &str)],
        ) {
            let metadata = ::instances::get_instance(MEMBER, &self.engine.pool)
                .await
                .unwrap();
            let set = metadata.unwrap().applied_content_set;
            let files = sent.iter().map(|(file_type, path, text)| {
                let local = self.dir.path().join(sha1(text));
                std::fs::write(&local, text).unwrap();
                serde_json::json!({
                    "file_name": path, "file_type": file_type, "url": "",
                    "file_size": text.len(), "sha1": sha1(text), "local": local,
                })
            });
            let left = left.iter().map(|(path, text)| {
                serde_json::json!({
                    "file_name": path, "file_size": text.len(), "sha1": sha1(text),
                })
            });
            let stayed = stayed.iter().map(|path| {
                serde_json::json!({
                    "fileName": path, "fileType": CONFIG_FILE_TYPE, "fileSize": 1,
                    "sha1": "0".repeat(40), "sha256": "0".repeat(64),
                    "object": "0".repeat(64), "objectSize": 1,
                })
            });
            let data = serde_json::from_value(serde_json::json!({
                "shared_instance_id": "share", "manager_id": null,
                "name": "Friends", "version": 2, "modrinth_ids": [],
                "external_files": files.collect::<Vec<_>>(),
                "removed_config_files": left.collect::<Vec<_>>(),
                "applied_files": stayed.collect::<Vec<_>>(),
                "modpack": null, "game_version": set.game_version,
                "loader": set.loader, "loader_version": set.loader_version,
            }))
            .unwrap();
            let progress = self.engine.workflows.runs.progress("run");
            apply_shared_instance_update(
                &progress,
                &self.engine,
                MEMBER,
                &data,
            )
            .await
            .unwrap();
        }
    }

    /// Members of an adventure map's share get the map once. Then it is theirs.
    #[tokio::test]
    async fn a_share_places_a_whole_world_and_leaves_one_played_in_alone() {
        const LEVEL: &str = "saves/Map/level.dat";
        const REGION: &str = "saves/Map/region/a.mca";
        const PLAYER: &str = "saves/Map/playerdata/me.dat";
        const CONFIG: &str = CONFIG_FILE_TYPE;
        let member = Member::new(false).await;
        let made = [
            (CONFIG, LEVEL, "made"),
            (CONFIG, REGION, "made"),
            (CONFIG, "a.txt", "one"),
        ];
        member.apply(&made, &[], &[]).await;
        assert_eq!(member.read(LEVEL).as_deref(), Some("made"));
        assert_eq!(member.read(REGION).as_deref(), Some("made"));

        member.write(LEVEL, "played");
        member.write(PLAYER, "played");
        let remade = [(CONFIG, LEVEL, "remade"), (CONFIG, "a.txt", "two")];
        member.apply(&remade, &[], &[(REGION, "made")]).await;
        assert_eq!(member.read("a.txt").as_deref(), Some("two"));
        assert_eq!(member.read(LEVEL).as_deref(), Some("played"));
        assert_eq!(member.read(REGION).as_deref(), Some("made"));
        assert_eq!(member.read(PLAYER).as_deref(), Some("played"));

        // Without the region that stayed the same, it would be half a world.
        std::fs::remove_dir_all(member.instance.join("saves/Map")).unwrap();
        let again = [(CONFIG, LEVEL, "again"), (CONFIG, "a.txt", "three")];
        member.apply(&again, &[REGION], &[]).await;
        assert_eq!(member.read("a.txt").as_deref(), Some("three"));
        assert!(!member.instance.join("saves/Map").exists());
    }

    /// They say who may join and run commands, so a friend's share must not have a say in them.
    #[tokio::test]
    async fn a_share_never_writes_or_removes_the_files_a_server_is_run_by() {
        const CONFIG: &str = CONFIG_FILE_TYPE;
        let sent = [
            (CONFIG, "ops.json", "sent"),
            (CONFIG, "Whitelist.json", "sent"),
            (CONFIG, "banned-players.json", "sent"),
            (CONFIG, "banned-ips.json", "sent"),
            (CONFIG, "server.properties", "sent"),
            (CONFIG, "eula.txt", "sent"),
            (CONFIG, "permissions.yml", "sent"),
            // What Windows also calls `banned-players.json`.
            (CONFIG, "BANNED~1.JSO", "sent"),
            (CONFIG, "config/ops.json", "sent"),
        ];
        let server = Member::new(true).await;
        server.apply(&sent, &[], &[]).await;
        for (_, path, _) in &sent[..8] {
            assert_eq!(server.read(path), None, "a new server got {path}");
        }

        let own = [
            "ops.json",
            "whitelist.json",
            "banned-players.json",
            "server.properties",
        ];
        for path in own {
            server.write(path, "own");
        }
        server.apply(&sent, &[], &[]).await;
        let left = own.map(|path| (path, "own"));
        server.apply(&[], &[], &left).await;
        for path in own {
            assert_eq!(server.read(path).as_deref(), Some("own"), "{path}");
        }
        assert_eq!(server.read("config/ops.json").as_deref(), Some("sent"));
    }

    /// Or it is offered again, and writes over the configs they edited on this computer.
    #[tokio::test]
    async fn an_owners_update_is_recorded_with_its_files() {
        let owner = Member::new(false).await;
        let pool = &owner.engine.pool;
        ::instances::commands::attach_shared_instance(
            MEMBER,
            SharedInstanceAttachmentInput {
                id: "share".into(),
                role: SharedInstanceRole::Owner,
                restored_from_remote: false,
                manager_id: None,
                server_manager_name: None,
                server_manager_icon_url: None,
                linked_user_id: None,
                status: ContentSetSyncStatus::UpToDate,
                applied_version: Some(1),
                applied_backtrack_version: None,
                latest_version: Some(1),
            },
            pool,
        )
        .await
        .unwrap();
        let data = serde_json::from_value(serde_json::json!({
            "shared_instance_id": "share", "manager_id": null,
            "name": "Friends", "version": 2, "modrinth_ids": [],
            "modpack": null, "game_version": "1.21.1", "loader": "vanilla",
            "loader_version": null,
        }));
        finalize_shared_instance_attachment(
            MEMBER,
            &data.unwrap(),
            &owner.engine,
        )
        .await
        .unwrap();
        let metadata = ::instances::get_instance(MEMBER, pool).await.unwrap();
        let attachment = metadata.unwrap().shared_instance.unwrap();
        assert_eq!(attachment.applied_version, Some(2));
        assert_eq!(attachment.latest_version, Some(2));
        assert_eq!(attachment.status, ContentSetSyncStatus::UpToDate);
        let files = || crate::api::instance::all_applied_files(MEMBER, pool);
        assert_eq!(files().await.unwrap().map(|(version, _)| version), Some(2));

        ::instances::commands::clear_shared_instance(MEMBER, pool)
            .await
            .unwrap();
        assert!(files().await.unwrap().is_none(), "for its next share");
    }

    /// A data pack goes in the server's world, and the first one makes the folder. A server gets a
    /// share's as Modrinth versions, which are placed at the same moment as this file.
    #[tokio::test]
    async fn a_servers_new_world_is_not_kept_out_by_the_shares_data_pack() {
        let server = Member::new(true).await;
        let sent = [
            ("datapack", "a.zip", "pack"),
            (CONFIG_FILE_TYPE, "world/level.dat", "made"),
        ];
        server.apply(&sent, &[], &[]).await;
        assert_eq!(server.read("world/level.dat").as_deref(), Some("made"));
        let pack = server.read("world/datapacks/a.zip");
        assert_eq!(pack.as_deref(), Some("pack"));
    }
}
