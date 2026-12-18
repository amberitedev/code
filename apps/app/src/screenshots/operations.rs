use crate::state::Desktop;
use chrono::{DateTime, Utc};
use futures::stream::{self, StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use tokio::sync::OwnedMutexGuard;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::reconciliation::list_source_screenshots;
use super::rows as screenshot_rows;
use anyhow::{Context, bail};
use engine::ErrorKind;
use engine::state::DirectoryInfo;
use engine::state::instances::adapters::sqlite::instance_rows::{
    self, InstanceScreenshotSource,
};
use engine::util::io::{self, IOError};

const SCREENSHOTS_DIRECTORY: &str = "screenshots";
const SCREENSHOT_SCAN_CONCURRENCY: usize = 8;

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct ScreenshotKey {
    pub instance_id: String,
    pub file_name: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct InstanceScreenshot {
    pub id: String,
    pub instance_id: String,
    pub instance_name: String,
    pub file_name: String,
    pub created_at: DateTime<Utc>,
    pub modified_at: i64,
    pub group_id: Option<String>,
    #[serde(skip)]
    pub path: PathBuf,
}

pub async fn list_all_screenshots(
    state: &Desktop,
) -> engine::Result<Vec<InstanceScreenshot>> {
    let sources = instance_rows::list_screenshot_sources(state.pool()).await?;
    list_source_screenshot_sets(state, sources).await
}

async fn list_source_screenshot_sets(
    state: &Desktop,
    sources: Vec<InstanceScreenshotSource>,
) -> engine::Result<Vec<InstanceScreenshot>> {
    let mut screenshots =
        stream::iter(sources.into_iter().map(|source| async move {
            list_source_screenshots(state, source).await
        }))
        .buffer_unordered(SCREENSHOT_SCAN_CONCURRENCY)
        .try_collect::<Vec<Vec<InstanceScreenshot>>>()
        .await?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

    sort_screenshots(&mut screenshots);
    Ok(screenshots)
}

async fn lock_instance_screenshots<'a>(
    state: &Desktop,
    instance_ids: impl IntoIterator<Item = &'a str>,
) -> Vec<OwnedMutexGuard<()>> {
    let mut locks = Vec::new();
    for instance_id in instance_ids {
        locks.push(state.lock_screenshots(instance_id).await);
    }
    locks
}

pub async fn delete_screenshots(
    state: &Desktop,
    keys: &[ScreenshotKey],
) -> engine::Result<()> {
    ensure_unique_keys(keys)?;
    let mut instance_ids = keys
        .iter()
        .map(|key| key.instance_id.as_str())
        .collect::<Vec<_>>();
    instance_ids.sort_unstable();
    instance_ids.dedup();
    let _locks = lock_instance_screenshots(state, instance_ids).await;

    for key in keys {
        io::remove_file(get_screenshot_path(state, key).await?).await?;
        screenshot_rows::delete_screenshot_by_key(
            &key.instance_id,
            &key.file_name,
            state.db(),
        )
        .await?;
    }

    Ok(())
}

pub async fn export_screenshots(
    state: &Desktop,
    keys: &[ScreenshotKey],
    export_path: PathBuf,
) -> engine::Result<()> {
    ensure_unique_keys(keys)?;
    if keys.is_empty() {
        bail!(ErrorKind::InputError(
            "at least one screenshot must be selected".to_string(),
        ));
    }

    let mut sources = HashMap::new();
    let mut archive_folders = HashMap::<String, String>::new();
    let mut used_archive_folders = HashSet::new();
    let mut screenshots = Vec::with_capacity(keys.len());

    for key in keys {
        let source = match sources.get(&key.instance_id) {
            Some(source) => source,
            None => {
                let source = instance_rows::get_instance_screenshot_source(
                    &key.instance_id,
                    state.pool(),
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
                sources.insert(key.instance_id.clone(), source);
                &sources[&key.instance_id]
            }
        };
        let archive_folder = match archive_folders.get(&key.instance_id) {
            Some(folder) => folder.clone(),
            None => {
                let folder = unique_archive_folder(
                    &sanitize_archive_component(&source.name),
                    &mut used_archive_folders,
                );
                archive_folders.insert(key.instance_id.clone(), folder.clone());
                folder
            }
        };
        let archive_name = format!("{archive_folder}/{}", key.file_name);
        screenshots
            .push((archive_name, get_screenshot_path(state, key).await?));
    }

    tokio::task::spawn_blocking(move || -> engine::Result<()> {
        let file = std::fs::File::create(&export_path)
            .map_err(|error| IOError::with_path(error, &export_path))?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored);

        for (archive_name, path) in screenshots {
            writer
                .start_file(archive_name, options)
                .map_err(std::io::Error::from)?;
            let mut source = std::fs::File::open(&path)
                .map_err(|error| IOError::with_path(error, &path))?;
            std::io::copy(&mut source, &mut writer).map_err(IOError::from)?;
        }

        writer.finish().map_err(std::io::Error::from)?;
        Ok(())
    })
    .await??;

    Ok(())
}

pub async fn move_screenshots(
    state: &Desktop,
    keys: &[ScreenshotKey],
    target_instance_id: &str,
) -> engine::Result<Vec<ScreenshotKey>> {
    ensure_unique_keys(keys)?;
    if keys.is_empty() {
        return Ok(Vec::new());
    }

    let mut instance_ids = keys
        .iter()
        .map(|key| key.instance_id.as_str())
        .chain(std::iter::once(target_instance_id))
        .collect::<Vec<_>>();
    instance_ids.sort_unstable();
    instance_ids.dedup();
    let _locks = lock_instance_screenshots(state, instance_ids).await;
    let target_source = instance_rows::get_instance_screenshot_source(
        target_instance_id,
        state.pool(),
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown target instance".to_string()))?;
    let target_dir =
        source_screenshots_dir(&state.directories, &target_source).await?;
    io::create_dir_all(&target_dir).await?;
    ensure_directory_is_not_symlink(&target_dir).await?;

    let mut moved_keys = Vec::with_capacity(keys.len());
    for key in keys {
        if key.instance_id == target_instance_id {
            continue;
        }

        let source_path = get_screenshot_path(state, key).await?;
        let target_path =
            available_target_path(&target_dir, &key.file_name).await?;
        io::rename_or_move(&source_path, &target_path)
            .await
            .context(ErrorKind::InputError(
                "could not move screenshot".to_string(),
            ))?;
        let file_name = target_path
            .file_name()
            .and_then(|file_name| file_name.to_str())
            .ok_or(ErrorKind::InputError(
                "could not determine moved screenshot file name".to_string(),
            ))?
            .to_string();
        screenshot_rows::move_screenshot(
            &key.instance_id,
            &key.file_name,
            target_instance_id,
            &file_name,
            state.db(),
        )
        .await?;
        moved_keys.push(ScreenshotKey {
            instance_id: target_instance_id.to_string(),
            file_name,
        });
    }

    Ok(moved_keys)
}

async fn get_screenshot_path(
    state: &Desktop,
    key: &ScreenshotKey,
) -> engine::Result<PathBuf> {
    validate_file_name(&key.file_name)?;

    let source = instance_rows::get_instance_screenshot_source(
        &key.instance_id,
        state.pool(),
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let screenshots_dir =
        source_screenshots_dir(&state.directories, &source).await?;
    let canonical_dir = tokio::fs::canonicalize(&screenshots_dir)
        .await
        .map_err(|error| IOError::with_path(error, &screenshots_dir))?;
    let requested_path = screenshots_dir.join(&key.file_name);
    let metadata = tokio::fs::symlink_metadata(&requested_path)
        .await
        .map_err(|error| IOError::with_path(error, &requested_path))?;

    if !metadata.is_file() || metadata.file_type().is_symlink() {
        bail!(ErrorKind::InputError(
            "screenshot must be a regular file".to_string(),
        ));
    }

    let canonical_path = tokio::fs::canonicalize(&requested_path)
        .await
        .map_err(|error| IOError::with_path(error, &requested_path))?;
    if !canonical_path.starts_with(&canonical_dir) {
        bail!(ErrorKind::InputError(
            "screenshot path is outside the instance screenshots directory"
                .to_string(),
        ));
    }

    Ok(canonical_path)
}

pub(super) async fn source_screenshots_dir(
    directories: &DirectoryInfo,
    source: &InstanceScreenshotSource,
) -> engine::Result<PathBuf> {
    let instance_dir = directories.instances_dir().join(&source.path);
    let canonical_instance_dir =
        tokio::fs::canonicalize(&instance_dir)
            .await
            .map_err(|error| IOError::with_path(error, &instance_dir))?;
    let screenshots_dir = canonical_instance_dir.join(SCREENSHOTS_DIRECTORY);
    let screenshots_dir = match tokio::fs::canonicalize(&screenshots_dir).await
    {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            screenshots_dir
        }
        Err(error) => {
            return Err(IOError::with_path(error, &screenshots_dir).into());
        }
    };

    ensure_directory_is_not_symlink(&screenshots_dir).await?;
    Ok(screenshots_dir)
}

async fn ensure_directory_is_not_symlink(path: &Path) -> engine::Result<()> {
    match tokio::fs::symlink_metadata(path).await {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            bail!(ErrorKind::InputError(
                "instance screenshots directory cannot be a symbolic link"
                    .to_string(),
            ))
        }
        Ok(metadata) if !metadata.is_dir() => bail!(ErrorKind::InputError(
            "instance screenshots path must be a directory".to_string(),
        )),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(IOError::with_path(error, path).into()),
    }
}

async fn available_target_path(
    target_dir: &Path,
    file_name: &str,
) -> engine::Result<PathBuf> {
    validate_file_name(file_name)?;
    let original = target_dir.join(file_name);
    if !tokio::fs::try_exists(&original)
        .await
        .map_err(|error| IOError::with_path(error, &original))?
    {
        return Ok(original);
    }

    let path = Path::new(file_name);
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap();
    let extension = path.extension().and_then(|value| value.to_str()).unwrap();

    for suffix in 1_u32.. {
        let candidate =
            target_dir.join(format!("{stem} ({suffix}).{extension}"));
        if !tokio::fs::try_exists(&candidate)
            .await
            .map_err(|error| IOError::with_path(error, &candidate))?
        {
            return Ok(candidate);
        }
    }

    unreachable!()
}

fn ensure_unique_keys(keys: &[ScreenshotKey]) -> engine::Result<()> {
    let mut unique = HashSet::new();
    if keys.iter().all(|key| unique.insert(key)) {
        return Ok(());
    }

    bail!(ErrorKind::InputError(
        "screenshot selection contains duplicates".to_string(),
    ))
}

fn validate_file_name(file_name: &str) -> engine::Result<()> {
    let path = Path::new(file_name);
    let mut components = path.components();
    let is_single_file =
        matches!(components.next(), Some(Component::Normal(_)))
            && components.next().is_none();

    if !is_single_file || !has_png_extension(path) {
        bail!(ErrorKind::InputError(
            "invalid screenshot file name".to_string(),
        ));
    }

    Ok(())
}

pub(super) fn has_png_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("png"))
}

pub(super) fn sort_screenshots(screenshots: &mut [InstanceScreenshot]) {
    screenshots.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.instance_name.cmp(&right.instance_name))
            .then_with(|| left.file_name.cmp(&right.file_name))
    });
}

fn sanitize_archive_component(value: &str) -> String {
    let sanitized = value
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => character,
        })
        .collect::<String>();

    if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        "Instance".to_string()
    } else {
        sanitized
    }
}

fn unique_archive_folder(
    base: &str,
    used_folders: &mut HashSet<String>,
) -> String {
    if used_folders.insert(base.to_string()) {
        return base.to_string();
    }

    for suffix in 2_u32.. {
        let candidate = format!("{base} ({suffix})");
        if used_folders.insert(candidate.clone()) {
            return candidate;
        }
    }

    unreachable!()
}
