use super::client::check_removed_files;
use super::diff::remote_configuration;
use super::*;
use crate::api::pack::install_from::{
    EnvType, PackDependency, PackFileHash, PackFormat,
};
use crate::api::pack::sandboxed_install::{
    instance_dir, instance_metadata, open_folder,
};
use crate::util::fetch::{DownloadMeta, DownloadReason};
use sharing::diff::{CarriedFile, ShareContent};
use sharing::install::{ConfigUpdate, ModpackFile, config_update};
use std::collections::BTreeMap;

rsfx::import!({ DependencyType, SideSupport } from "@amberite/contracts/modrinth");

/// What reaching `latest` does to a member's config files (see
/// `sharing::install::config_update`), from the manifest of the version their instance
/// applied, which the App keeps beside its attachment. Every config is written on a first install
/// (no `instance_id`, or no version applied). An owner's update deletes none: what they stopped
/// sharing on their other computer is still theirs on this one.
pub(super) async fn remote_config_update(
    instance_id: Option<&str>,
    attachment: Option<&SharedInstanceAttachment>,
    latest: &SharedVersion,
    state: &Engine,
) -> crate::Result<ConfigUpdate> {
    let applied_version =
        attachment.and_then(|attachment| attachment.applied_version);
    let applied = match (instance_id, applied_version) {
        (_, Some(version)) if version >= latest.version => {
            return Ok(ConfigUpdate::default());
        }
        (Some(instance_id), Some(version)) => {
            let files = &latest.manifest.external_files;
            match applied_files(instance_id, version, &state.pool).await? {
                None => {
                    return only_new_configs(instance_id, files, state).await;
                }
                applied => applied,
            }
        }
        _ => None,
    };
    let mut update =
        config_update(&latest.manifest.external_files, applied.as_deref());
    if attachment.is_some_and(|attachment| !attachment.role.is_member()) {
        update.left.clear();
    }
    Ok(update)
}

/// What an update does to an instance's configs while it is not known what its version sent: a
/// config that is there may be one the player edited, so only those that are not are written.
async fn only_new_configs(
    instance_id: &str,
    latest: &[ExternalFile],
    state: &Engine,
) -> crate::Result<ConfigUpdate> {
    let metadata = instance_metadata(state, instance_id).await?;
    let folder = open_folder(&instance_dir(state, &metadata)).await?;
    let mut update = config_update(latest, None);
    Ok(tokio::task::spawn_blocking(move || {
        update.write.retain(|file| {
            matches!(
                folder.metadata(&file.file_name),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound
            )
        });
        update
    })
    .await?)
}

/// The manifest files of `version` of the share, as the instance applied it, while the App keeps
/// them.
pub(super) async fn applied_files(
    instance_id: &str,
    version: i32,
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<Option<Vec<ExternalFile>>> {
    let files: Option<String> = sqlx::query_scalar(
        "SELECT files FROM shared_instance_applied_files WHERE instance_id = ? AND version = ?",
    )
    .bind(instance_id)
    .bind(version)
    .fetch_optional(pool)
    .await?;
    files
        .map(|files| serde_json::from_str(&files))
        .transpose()
        .map_err(Into::into)
}

/// The version of the share an instance applied last, and its manifest files.
pub(crate) type AppliedFiles = (i32, Vec<ExternalFile>);

pub(crate) async fn all_applied_files(
    instance_id: &str,
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<Option<AppliedFiles>> {
    let row: Option<(i32, String)> = sqlx::query_as(
        "SELECT version, files FROM shared_instance_applied_files WHERE instance_id = ?",
    )
    .bind(instance_id)
    .fetch_optional(pool)
    .await?;
    row.map(|(version, files)| Ok((version, serde_json::from_str(&files)?)))
        .transpose()
}

/// Puts back what [`all_applied_files`] answered before an update.
pub(crate) async fn restore_applied_files(
    instance_id: &str,
    applied: Option<&AppliedFiles>,
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<()> {
    if let Some((version, files)) = applied {
        return set_applied_files(instance_id, *version, files, pool).await;
    }
    sqlx::query(
        "DELETE FROM shared_instance_applied_files WHERE instance_id = ?",
    )
    .bind(instance_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Keeps the manifest files of `version`, which the instance just applied, for its next update.
pub(crate) async fn set_applied_files(
    instance_id: &str,
    version: i32,
    files: &[ExternalFile],
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<()> {
    sqlx::query(
        "INSERT INTO shared_instance_applied_files (instance_id, version, files) VALUES (?, ?, ?)          ON CONFLICT (instance_id) DO UPDATE SET version = excluded.version, files = excluded.files",
    )
    .bind(instance_id)
    .bind(version)
    .bind(serde_json::to_string(files)?)
    .execute(pool)
    .await?;
    Ok(())
}

/// Keeps which files of its modpack the version leaves out that the instance just applied, for a repair
/// of the modpack.
pub(crate) async fn set_removed_files(
    instance_id: &str,
    removed: &[RemovedFile],
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<()> {
    sqlx::query(
        "UPDATE shared_instance_applied_files SET removed_files = ? WHERE instance_id = ?",
    )
    .bind(serde_json::to_string(removed)?)
    .bind(instance_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub(crate) async fn removed_files(
    instance_id: &str,
    pool: &rsfx::sql_sqlite::SqliteClient,
) -> crate::Result<Vec<RemovedFile>> {
    let removed: Option<String> = sqlx::query_scalar(
        "SELECT removed_files FROM shared_instance_applied_files WHERE instance_id = ?",
    )
    .bind(instance_id)
    .fetch_optional(pool)
    .await?;
    Ok(removed
        .map(|removed| serde_json::from_str(&removed))
        .transpose()?
        .unwrap_or_default())
}

/// Reads the client content from the cached pack archive, including unresolved overrides.
#[tracing::instrument(skip(state))]
pub(crate) async fn shared_modpack_files(
    modpack_id: &str,
    state: &Engine,
) -> crate::Result<Vec<ModpackFile>> {
    let version = state.modrinth.version(modpack_id).await?.ok_or(
        crate::ErrorKind::InputError(
            "shared instance modpack version was not found".to_string(),
        ),
    )?;
    let file = version
        .files
        .iter()
        .find(|file| file.primary)
        .or_else(|| version.files.first())
        .ok_or(crate::ErrorKind::InputError(
            "shared instance modpack has no files".to_string(),
        ))?;
    let download_meta = DownloadMeta {
        reason: DownloadReason::Modpack,
        game_version: version
            .game_versions
            .first()
            .cloned()
            .unwrap_or_default(),
        loader: version.loaders.first().cloned().unwrap_or_default(),
        dependent_on: Some(modpack_id.to_string()),
    };
    let archive = crate::util::fetch::fetch_content_file(
        state,
        &[&file.url],
        file.hashes.get("sha512").map(String::as_str),
        u64::try_from(file.size).ok(),
        Some(&download_meta),
        None,
    )
    .await?;
    let archive_path = archive.path().to_path_buf();
    let (manifest, override_hashes) =
        tokio::task::spawn_blocking(move || -> crate::Result<_> {
            use std::io::Read;

            let mut zip = zip::ZipArchive::new(std::io::BufReader::new(
                std::fs::File::open(archive_path)?,
            ))?;
            let mut manifest_index = None;
            let mut overrides = Vec::new();
            for index in 0..zip.len() {
                let entry = zip.by_index_raw(index)?;
                let Ok(filename) = entry.name() else {
                    continue;
                };
                if filename == "modrinth.index.json" {
                    manifest_index.get_or_insert(index);
                } else if let Some(path) = filename
                    .strip_prefix("overrides/")
                    .or_else(|| filename.strip_prefix("client-overrides/"))
                    && is_content_path(path)
                {
                    overrides.push((index, path.to_string()));
                }
            }
            let manifest_index =
                manifest_index.ok_or(crate::ErrorKind::InputError(
                    "no modrinth.index.json found in shared modpack"
                        .to_string(),
                ))?;
            let mut manifest = String::new();
            zip.by_index(manifest_index)?
                .read_to_string(&mut manifest)?;
            let mut buffer = vec![0_u8; 256 * 1024];
            let mut override_hashes = Vec::with_capacity(overrides.len());
            for (index, path) in overrides {
                let mut reader = zip.by_index(index)?;
                let mut hash = sha1_smol::Sha1::new();
                loop {
                    let read = reader.read(&mut buffer)?;
                    if read == 0 {
                        break;
                    }
                    hash.update(&buffer[..read]);
                }
                override_hashes.push((path, hash.hexdigest()));
            }
            Ok((manifest, override_hashes))
        })
        .await??;
    let pack: PackFormat = serde_json::from_str(&manifest)?;
    let default_parent = if pack
        .dependencies
        .keys()
        .any(|loader| *loader != PackDependency::Minecraft)
    {
        "mods"
    } else {
        "datapacks"
    };
    let unresolved_basenames = version
        .dependencies
        .iter()
        .filter(|dependency| {
            matches!(dependency.dependency_type, DependencyType::Embedded)
                && dependency.version_id.clone().flatten().is_none()
        })
        .filter_map(|dependency| {
            dependency.file_name.as_ref().and_then(Option::as_deref)
        })
        .filter(|filename| !filename.contains('/'))
        .collect::<HashSet<_>>();
    let mut files = BTreeMap::new();
    for file in pack.files {
        if file.env.as_ref().is_some_and(|env| {
            env.get(&EnvType::Client) == Some(&SideSupport::Unsupported)
        }) {
            continue;
        }
        let path = file.path.as_str();
        if is_content_path(path) {
            files.insert(
                path.to_string(),
                file.hashes.get(&PackFileHash::Sha1).cloned(),
            );
        }
    }
    for (path, hash) in override_hashes {
        files.insert(path, Some(hash));
    }
    let hashes = files
        .values()
        .filter_map(|hash| hash.as_deref())
        .collect::<Vec<_>>();
    let metadata = state.modrinth.files(&hashes, Freshness::Fresh).await?;
    Ok(files
        .into_iter()
        .map(|(relative_path, hash)| {
            let metadata = hash.as_ref().and_then(|hash| metadata.get(hash));
            // Hosting uses the loader's default directory when Labrinth supplies only an unresolved basename.
            let removed_path_alias =
                relative_path.rsplit_once('/').and_then(|(_, filename)| {
                    unresolved_basenames
                        .contains(filename)
                        .then(|| format!("{default_parent}/{filename}"))
                });
            ModpackFile {
                path: relative_path,
                sha1: hash,
                version_id: metadata.map(|file| file.version_id.clone()),
                alias: removed_path_alias,
                source: (),
            }
        })
        .collect())
}

fn is_content_path(path: &str) -> bool {
    ::instances::paths::is_managed_content_path(path)
        && !path.ends_with(".disabled")
}

/// The share content `version` gives members, as the share diff reads it.
pub(super) async fn remote_shared_content(
    version: &SharedVersion,
    state: &Engine,
) -> crate::Result<ShareContent> {
    let manifest = &version.manifest;
    let files = manifest.external_files.iter().map(CarriedFile::from);
    shared_content(&manifest.content, files, state).await
}

/// The share content a version with `content` and `files` gives members.
pub(super) async fn shared_content(
    content: &VersionContent,
    files: impl IntoIterator<Item = CarriedFile<'_>>,
    state: &Engine,
) -> crate::Result<ShareContent> {
    check_removed_files(content)?;
    let modpack = match sharing::versions::modpack_id(content) {
        Some(modpack_id) => shared_modpack_files(modpack_id, state).await?,
        None => Vec::new(),
    };
    ShareContent::of(content, files, modpack, remote_configuration(content))
        .map_err(|error| crate::ErrorKind::InputError(error.to_string()).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_instance, engine};

    #[tokio::test]
    async fn an_owners_update_keeps_their_configs() {
        let dir = tempfile::tempdir().unwrap();
        let engine = engine(dir.path().to_path_buf()).await;
        add_instance(&engine, "mine", "mine").await;
        let config = engine.directories.instances_dir().join("mine/config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("edited.txt"), "mine").unwrap();
        let file = |path: &str| {
            serde_json::json!({
                "fileName": path, "fileType": CONFIG_FILE_TYPE, "fileSize": 1,
                "sha1": "0".repeat(40), "sha256": "0".repeat(64),
                "object": "0".repeat(64), "objectSize": 1,
            })
        };
        let manifest = serde_json::json!({
            "content": {
                "modrinthIds": [], "modpackId": null, "removedFiles": [],
                "gameVersion": "1.21.1", "loader": "vanilla",
                "loaderVersion": "",
            },
            "versionHash": "0".repeat(64),
            "externalFiles": [file("config/edited.txt"), file("config/new/new.txt")],
        });
        let latest = SharedVersion {
            manifest: serde_json::from_value(manifest).unwrap(),
            version: 2,
            ready: true,
            download: None,
            reports: None,
        };

        let owner = SharedInstanceAttachment {
            id: "share".into(),
            role: SharedInstanceRole::Owner,
            manager_id: None,
            server_manager_name: None,
            server_manager_icon_url: None,
            linked_user_id: None,
            status: ContentSetSyncStatus::UpdateAvailable,
            applied_version: Some(1),
            applied_backtrack_version: None,
            latest_version: Some(2),
            restored_from_remote: false,
        };

        let writes_only_the_new_one = async || {
            let update = remote_config_update(
                Some("mine"),
                Some(&owner),
                &latest,
                &engine,
            );
            let update = update.await.unwrap();
            let written: Vec<_> =
                update.write.iter().map(|file| &file.file_name).collect();
            assert_eq!(written, ["config/new/new.txt"]);
            assert!(update.left.is_empty());
        };
        // Nothing says what version 1 sent.
        writes_only_the_new_one().await;
        let sent = ["config/edited.txt", "config/unshared.txt"]
            .map(|path| serde_json::from_value(file(path)).unwrap());
        set_applied_files("mine", 1, &sent, &engine.pool)
            .await
            .unwrap();
        writes_only_the_new_one().await;
    }
}
