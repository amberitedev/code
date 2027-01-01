use crate::state::Desktop;
use chrono::{DateTime, Utc};
use futures::stream::{self, StreamExt, TryStreamExt};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use tokio::sync::OwnedMutexGuard;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::reconciliation::{
    list_source_screenshots, reconcile_source_screenshots,
    scan_source_screenshots,
};
use super::rows as screenshot_rows;
use anyhow::{Context, bail};
use engine::ErrorKind;
use engine::state::DirectoryInfo;
use engine::state::instances::adapters::sqlite::instance_rows::{
    self, InstanceScreenshotSource,
};
use engine::util::content_hash::sha1_file_async;
use engine::util::io::{self, IOError};

const SCREENSHOTS_DIRECTORY: &str = "screenshots";
const SCREENSHOT_SCAN_CONCURRENCY: usize = 8;

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct ScreenshotKey {
    pub instance_id: String,
    pub file_name: String,
}

#[derive(Clone, Debug)]
pub struct InstanceScreenshot {
    pub id: String,
    pub instance_id: String,
    pub instance_name: String,
    pub file_name: String,
    pub created_at: DateTime<Utc>,
    pub modified_at: i64,
    pub group_id: Option<String>,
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

    // One that can't be deleted leaves the rest to go.
    let mut failure = None;
    for key in keys {
        if let Err(error) = delete_screenshot(state, key).await {
            failure.get_or_insert(error);
        }
    }
    failure.map_or(Ok(()), Err)
}

/// One already gone from the folder counts as deleted.
async fn delete_screenshot(
    state: &Desktop,
    key: &ScreenshotKey,
) -> engine::Result<()> {
    let gone = |error: &IOError| error.kind() == std::io::ErrorKind::NotFound;
    match get_screenshot_path(state, key).await {
        Ok(path) => match io::remove_file(path).await {
            Err(error) if !gone(&error) => return Err(error.into()),
            _ => {}
        },
        Err(error) if error.downcast_ref().is_some_and(gone) => {}
        Err(error) => return Err(error),
    }
    screenshot_rows::delete_screenshot_by_key(
        &key.instance_id,
        &key.file_name,
        state.db(),
    )
    .await?;
    Ok(())
}

#[expect(clippy::disallowed_methods, reason = "made again with a click")]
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
        io::move_file(&source_path, &target_path).await.context(
            ErrorKind::InputError("could not move screenshot".to_string()),
        )?;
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

pub async fn save_edited_screenshot(
    state: &Desktop,
    key: ScreenshotKey,
    png_bytes: Vec<u8>,
    replace: bool,
) -> engine::Result<String> {
    validate_file_name(&key.file_name)?;

    let source = instance_rows::get_instance_screenshot_source(
        &key.instance_id,
        state.pool(),
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let _lock = state.lock_screenshots(&source.id).await;

    let scanned = scan_source_screenshots(&state.directories, &source).await?;
    let current = reconcile_source_screenshots(state, &source, scanned).await?;
    let source_screenshot = current
        .iter()
        .find(|screenshot| screenshot.file_name == key.file_name)
        .ok_or(ErrorKind::InputError("unknown screenshot".to_string()))?;
    let source_row = screenshot_rows::get_screenshot_by_key(
        &key.instance_id,
        &key.file_name,
        state.db(),
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown screenshot".to_string()))?;

    let source_path = source_screenshot.path.clone();
    let (source_dimensions, edited_dimensions, png_bytes) =
        tokio::task::spawn_blocking(move || {
            let source = std::fs::File::open(&source_path)
                .map_err(|error| IOError::with_path(error, &source_path))?;
            let source_dimensions = image::ImageReader::with_format(
                std::io::BufReader::new(source),
                image::ImageFormat::Png,
            )
            .into_dimensions()
            .context(ErrorKind::InputError(
                "could not read screenshot dimensions".to_string(),
            ))?;
            let edited_dimensions = validate_png_dimensions(&png_bytes)?;
            Ok::<_, engine::Error>((
                source_dimensions,
                edited_dimensions,
                png_bytes,
            ))
        })
        .await??;
    if edited_dimensions.0 > source_dimensions.0
        || edited_dimensions.1 > source_dimensions.1
    {
        bail!(ErrorKind::InputError(format!(
            "edited screenshot dimensions cannot exceed {}x{}",
            source_dimensions.0, source_dimensions.1,
        )));
    }

    let screenshots_dir =
        source_screenshots_dir(&state.directories, &source).await?;
    let target_path = if replace {
        source_screenshot.path.clone()
    } else {
        available_target_path(&screenshots_dir, &source_row.file_name).await?
    };
    let copy_group = !replace;
    let target_file_name = target_path
        .file_name()
        .and_then(|file_name| file_name.to_str())
        .ok_or(ErrorKind::InputError(
            "could not determine edited screenshot file name".to_string(),
        ))?
        .to_string();

    io::write(&target_path, png_bytes).await?;
    if !copy_group {
        let (file_size, content_hash) = sha1_file_async(&target_path).await?;
        let file_size =
            i64::try_from(file_size).context(ErrorKind::InputError(
                "screenshot is too large to index".to_string(),
            ))?;
        let mut source_row = source_row.clone();
        source_row.content_hash = content_hash;
        source_row.file_size = file_size;
        let mut tx = state.db().begin_with("BEGIN IMMEDIATE").await?;
        screenshot_rows::update_screenshot(&source_row, &mut tx).await?;
        tx.commit().await?;
    }
    let scanned = scan_source_screenshots(&state.directories, &source).await?;
    let reconciled =
        reconcile_source_screenshots(state, &source, scanned).await?;
    let saved = reconciled
        .into_iter()
        .find(|screenshot| screenshot.file_name == target_file_name)
        .ok_or(ErrorKind::InputError(
            "could not index edited screenshot".to_string(),
        ))?;

    if copy_group {
        let result: engine::Result<()> = async {
            let mut tx = state.db().begin_with("BEGIN IMMEDIATE").await?;
            screenshot_rows::copy_group_membership(
                &source_row.id,
                &saved.id,
                &mut tx,
            )
            .await?;
            tx.commit().await?;
            Ok(())
        }
        .await;
        if let Err(error) = result {
            let _ = io::remove_file(&target_path).await;
            let _ = screenshot_rows::delete_screenshot_by_key(
                &source.id,
                &target_file_name,
                state.db(),
            )
            .await;
            return Err(error);
        }
    }

    if !copy_group {
        let mut saved_row = screenshot_rows::get_screenshot_by_key(
            &saved.instance_id,
            &saved.file_name,
            state.db(),
        )
        .await?
        .ok_or(ErrorKind::InputError(
            "could not load edited screenshot".to_string(),
        ))?;
        if saved_row.created_at != source_row.created_at {
            saved_row.created_at = source_row.created_at;
            let mut tx = state.db().begin_with("BEGIN IMMEDIATE").await?;
            screenshot_rows::update_screenshot(&saved_row, &mut tx).await?;
            tx.commit().await?;
        }
    }

    engine::changes::screenshots(state.pool());

    Ok(saved.id)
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

fn validate_png_dimensions(bytes: &[u8]) -> engine::Result<(u32, u32)> {
    let validate = || -> Result<_, png::DecodingError> {
        let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info()?;
        let dimensions = (reader.info().width, reader.info().height);
        while reader.next_row()?.is_some() {}
        reader.finish()?;
        Ok(dimensions)
    };
    validate().context(ErrorKind::InputError(
        "could not decode screenshot as PNG".to_string(),
    ))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hooks::tests::{create, offline_engine};

    #[tokio::test(flavor = "multi_thread")]
    async fn one_screenshot_that_cannot_be_deleted_leaves_the_rest_to_go() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = offline_engine(dir.path()).await;
        let instance_id = create(&desktop).await.instance.id;
        let folder = engine::instance::get_full_path(&desktop, &instance_id)
            .await
            .unwrap()
            .join("screenshots");
        std::fs::create_dir_all(folder.join("folder.png")).unwrap();
        std::fs::write(folder.join("b.png"), b"png").unwrap();
        let key = |file_name: &str| ScreenshotKey {
            instance_id: instance_id.clone(),
            file_name: file_name.into(),
        };

        // Deleted outside the App already.
        delete_screenshots(&desktop, &[key("gone.png")])
            .await
            .unwrap();
        let deleted = delete_screenshots(
            &desktop,
            &[key("gone.png"), key("folder.png"), key("b.png")],
        )
        .await;
        assert!(deleted.is_err());
        assert!(!folder.join("b.png").exists());
    }
}
