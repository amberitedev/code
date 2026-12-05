use crate::ErrorKind;
use crate::event::InstancePayloadType;
use crate::event::emit::emit_instance;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::{EditInstance, Engine, IconConfig};
use crate::util::fetch::{sha1_async, write_atomic};
use crate::util::io;
use anyhow::{Context, bail};
use bytes::Bytes;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, ImageReader, Rgba, RgbaImage};
use modrinth_content_management::icons::ValidatedIconBackground;
use std::fs::File as StdFile;
use std::io::{BufRead, BufReader, Cursor, Seek};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const INSTANCE_ICON_MAX_BYTES: usize = 4 * 1024 * 1024;
const INSTANCE_ICON_MAX_DIMENSION: u32 = 512;
const INSTANCE_ICON_MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
static INSTANCE_ICON_DECODES: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new(2);
const GENERATED_ICON_SIZE: u32 = 256;
const MAX_SYMBOL_BYTES: usize = 4 * 1024 * 1024;
const MAX_SYMBOL_DIMENSION: u32 = 4096;

const REMOTE_ICON_MAX_BYTES: usize = 4 * 1024 * 1024;
const REMOTE_ICON_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(24 * 60 * 60);
static REMOTE_ICON_DOWNLOADS: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new(4);

pub async fn edit_icon(
    state: &Engine,
    instance_id: &str,
    icon_path: Option<&Path>,
) -> crate::Result<()> {
    let icon_path = if let Some(icon_path) = icon_path {
        Some(
            cache_icon_from_path(icon_path, state)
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
    if let Some(config) = &config {
        validate_icon_config(config)?;
    }
    let icon_path = cache_icon(Bytes::from(image), state).await?;
    apply_instance_icon(
        instance_id,
        Some(icon_path.to_string_lossy().to_string()),
        config,
        state,
    )
    .await
}

/// The instance's icon, read only from the icon cache, so an `icon_path` naming any other file
/// is never served.
pub async fn read_icon(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<Option<Vec<u8>>> {
    let instance = instance_rows::get_instance_by_id(instance_id, &state.pool)
        .await?
        .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    let Some(name) = instance
        .icon_path
        .as_deref()
        .and_then(|path| Path::new(path).file_name()?.to_str())
        .filter(|name| is_cached_icon_filename(name))
    else {
        return Ok(None);
    };
    let path = state.directories.caches_dir().join("icons").join(name);
    match tokio::fs::read(&path).await {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io::IOError::with_path(error, &path).into()),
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

pub async fn cache_icon_bytes(
    state: &Engine,
    icon_bytes: Vec<u8>,
) -> crate::Result<String> {
    let icon_path = cache_icon(Bytes::from(icon_bytes), state).await?;
    Ok(icon_path.to_string_lossy().to_string())
}

pub async fn cache_remote_icon(
    state: &Arc<Engine>,
    source: &str,
) -> crate::Result<PathBuf> {
    if !source.starts_with("https://") {
        bail!(ErrorKind::InputError(
            "remote icons must use https".to_string(),
        ));
    }
    let icons = state.directories.caches_dir().join("icons");
    let source_hash =
        sha1_async(Bytes::copy_from_slice(source.as_bytes())).await?;
    let mapping = icons.join(format!("remote-{source_hash}.txt"));
    if let Ok(metadata) = tokio::fs::metadata(&mapping).await
        && let Ok(filename) = tokio::fs::read_to_string(&mapping).await
        && is_cached_icon_filename(&filename)
    {
        let path = icons.join(filename);
        if tokio::fs::try_exists(&path).await? {
            let fresh = metadata
                .modified()
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age < REMOTE_ICON_MAX_AGE);
            if !fresh {
                let source = source.to_string();
                let state = Arc::clone(state);
                tokio::spawn(async move {
                    if let Err(error) =
                        refresh_remote_icon(&state, &source, &mapping).await
                    {
                        tracing::warn!(
                            source,
                            %error,
                            "Could not refresh cached icon"
                        );
                    }
                });
            }
            return Ok(io::canonicalize(path)?);
        }
    }

    refresh_remote_icon(state, source, &mapping).await
}

async fn refresh_remote_icon(
    state: &Engine,
    source: &str,
    mapping: &Path,
) -> crate::Result<PathBuf> {
    let _permit = REMOTE_ICON_DOWNLOADS.acquire().await?;
    let bytes = download_remote_icon(source).await?;
    let path = cache_icon(bytes, state).await?;
    let filename = path
        .file_name()
        .ok_or(ErrorKind::InputError(
            "cached icon has no filename".to_string(),
        ))?
        .to_string_lossy();
    write_atomic(mapping, filename.as_bytes(), &state.io_semaphore).await?;
    Ok(path)
}

async fn download_remote_icon(source: &str) -> crate::Result<Bytes> {
    let mut response = crate::util::fetch::REQWEST_CLIENT
        .get(source)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await?
        .error_for_status()?;
    if response
        .content_length()
        .is_some_and(|length| length > REMOTE_ICON_MAX_BYTES as u64)
    {
        bail!(ErrorKind::InputError(
            "remote icons must be at most 4 MiB".to_string(),
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if bytes.len() + chunk.len() > REMOTE_ICON_MAX_BYTES {
            bail!(ErrorKind::InputError(
                "remote icons must be at most 4 MiB".to_string(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(bytes))
}

fn is_cached_icon_filename(filename: &str) -> bool {
    filename.strip_suffix(".png").is_some_and(|hash| {
        hash.len() == 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

pub async fn edit_generated_icon(
    state: &Engine,
    instance_id: &str,
    config: IconConfig,
    symbol_bytes: Vec<u8>,
) -> crate::Result<String> {
    let icon_path =
        cache_generated_icon_with_state(config.clone(), symbol_bytes, state)
            .await?;

    apply_instance_icon(
        instance_id,
        Some(icon_path.clone()),
        Some(config),
        state,
    )
    .await?;

    Ok(icon_path)
}

pub async fn edit_generated_icon_if_empty(
    state: &Engine,
    instance_id: &str,
    config: IconConfig,
    symbol_bytes: Vec<u8>,
) -> crate::Result<Option<String>> {
    let icon_path =
        cache_generated_icon_with_state(config.clone(), symbol_bytes, state)
            .await?;
    let instance =
        instance_rows::get_instance_display_info(instance_id, &state.pool)
            .await?
            .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;

    let applied = instance_rows::update_instance_icon_if_empty(
        instance_id,
        &icon_path,
        &config,
        &state.pool,
    )
    .await?;
    if !applied {
        return Ok(None);
    }

    if let Err(error) = super::shared::sync_shared_instance_icon(
        instance_id,
        Some(&icon_path),
        Some(&config),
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

    emit_instance(&state.events, &instance.id, InstancePayloadType::Edited)
        .await?;

    Ok(Some(icon_path))
}

pub async fn cache_generated_icon(
    state: &Engine,
    config: IconConfig,
    symbol_bytes: Vec<u8>,
) -> crate::Result<String> {
    cache_generated_icon_with_state(config, symbol_bytes, state).await
}

async fn cache_generated_icon_with_state(
    config: IconConfig,
    symbol_bytes: Vec<u8>,
    state: &Engine,
) -> crate::Result<String> {
    let background = validate_icon_config(&config)?;
    let icon_bytes = tokio::task::spawn_blocking(move || {
        render_generated_icon(background, &symbol_bytes)
    })
    .await??;
    let file = write_cached_icon(Bytes::from(icon_bytes), state).await?;

    Ok(file.to_string_lossy().to_string())
}

pub(crate) async fn cache_icon(
    bytes: Bytes,
    state: &Engine,
) -> crate::Result<PathBuf> {
    let permit = INSTANCE_ICON_DECODES.acquire().await?;
    let bytes = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if looks_like_svg(&bytes) {
            return Err(svg_not_supported_error());
        }

        normalize_raster(Cursor::new(bytes))
    })
    .await??;

    write_cached_icon(bytes, state).await
}

pub(crate) async fn cache_icon_from_path(
    icon_path: &Path,
    state: &Engine,
) -> crate::Result<PathBuf> {
    let icon_path = icon_path.to_path_buf();
    let permit = INSTANCE_ICON_DECODES.acquire().await?;
    let bytes = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let file = StdFile::open(&icon_path).context(ErrorKind::InputError(
            format!("could not open instance icon {}", icon_path.display()),
        ))?;
        let mut reader = BufReader::new(file);
        let looks_like_svg = {
            let bytes =
                reader.fill_buf().context(ErrorKind::InputError(format!(
                    "could not inspect instance icon {}",
                    icon_path.display()
                )))?;
            looks_like_svg(bytes)
        };
        if has_svg_extension(&icon_path) || looks_like_svg {
            return Err(svg_not_supported_error());
        }

        normalize_raster(reader)
    })
    .await??;

    write_cached_icon(bytes, state).await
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
    crate::state::edit_instance(
        instance_id,
        EditInstance {
            icon_path: Some(icon_path.clone()),
            icon_config: Some(icon_config.clone()),
            ..EditInstance::default()
        },
        state,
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

    emit_instance(&state.events, &instance.id, InstancePayloadType::Edited)
        .await?;

    Ok(())
}

async fn write_cached_icon(
    bytes: Bytes,
    state: &Engine,
) -> crate::Result<PathBuf> {
    if bytes.len() >= INSTANCE_ICON_MAX_BYTES {
        return Err(icon_too_large_error());
    }

    let hash = sha1_async(bytes.clone()).await?;
    let path = state
        .directories
        .caches_dir()
        .join("icons")
        .join(format!("{hash}.png"));
    let already_cached = tokio::fs::metadata(&path)
        .await
        .is_ok_and(|metadata| metadata.len() == bytes.len() as u64);
    if !already_cached {
        write_atomic(&path, &bytes, &state.io_semaphore).await?;
    }

    Ok(io::canonicalize(path)?)
}

fn normalize_raster<R>(reader: R) -> crate::Result<Bytes>
where
    R: BufRead + Seek,
{
    let mut reader = image::ImageReader::new(reader)
        .with_guessed_format()
        .context(ErrorKind::InputError(
            "could not identify instance icon format".to_string(),
        ))?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(INSTANCE_ICON_MAX_DECODE_BYTES);
    reader.limits(limits);

    let image = reader.decode().context(ErrorKind::InputError(
        "could not decode instance icon".to_string(),
    ))?;
    let image = if image.width() > INSTANCE_ICON_MAX_DIMENSION
        || image.height() > INSTANCE_ICON_MAX_DIMENSION
    {
        image.resize(
            INSTANCE_ICON_MAX_DIMENSION,
            INSTANCE_ICON_MAX_DIMENSION,
            FilterType::Lanczos3,
        )
    } else {
        image
    };
    let mut normalized = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image.to_rgba8())
        .write_to(&mut normalized, image::ImageFormat::Png)
        .context(ErrorKind::InputError(
            "could not encode instance icon as PNG".to_string(),
        ))?;

    validate_normalized_icon(normalized.into_inner())
}

fn validate_normalized_icon(normalized: Vec<u8>) -> crate::Result<Bytes> {
    if normalized.len() >= INSTANCE_ICON_MAX_BYTES {
        return Err(icon_too_large_error());
    }

    Ok(Bytes::from(normalized))
}

fn validate_icon_config(
    config: &IconConfig,
) -> crate::Result<ValidatedIconBackground> {
    config
        .validate()
        .map_err(|error| ErrorKind::InputError(error.to_string()).into())
}

pub(crate) fn validate_generated_icon_config(
    config: &IconConfig,
) -> crate::Result<()> {
    validate_icon_config(config).map(drop)
}

fn render_generated_icon(
    background: ValidatedIconBackground,
    symbol_bytes: &[u8],
) -> crate::Result<Vec<u8>> {
    if symbol_bytes.is_empty() || symbol_bytes.len() > MAX_SYMBOL_BYTES {
        bail!(ErrorKind::InputError(
            "instance icon symbol must be a PNG smaller than 4 MiB".to_string(),
        ));
    }

    let reader =
        ImageReader::with_format(Cursor::new(symbol_bytes), ImageFormat::Png);
    let (width, height) =
        reader.into_dimensions().context(invalid_symbol_error())?;
    if width == 0
        || height == 0
        || width > MAX_SYMBOL_DIMENSION
        || height > MAX_SYMBOL_DIMENSION
    {
        bail!(ErrorKind::InputError(format!(
            "instance icon symbol dimensions must be between 1 and {MAX_SYMBOL_DIMENSION} pixels"
        )));
    }

    let symbol =
        image::load_from_memory_with_format(symbol_bytes, ImageFormat::Png)
            .context(invalid_symbol_error())?
            .resize_exact(
                GENERATED_ICON_SIZE,
                GENERATED_ICON_SIZE,
                FilterType::Lanczos3,
            )
            .to_rgba8();
    let mut icon = match background {
        ValidatedIconBackground::Color(color) => RgbaImage::from_pixel(
            GENERATED_ICON_SIZE,
            GENERATED_ICON_SIZE,
            Rgba([color[0], color[1], color[2], 255]),
        ),
        ValidatedIconBackground::LinearTopDownGradient {
            top_color,
            bottom_color,
        } => RgbaImage::from_fn(
            GENERATED_ICON_SIZE,
            GENERATED_ICON_SIZE,
            |_, y| {
                let interpolate = |top: u8, bottom: u8| {
                    let distance = i32::from(bottom) - i32::from(top);
                    (i32::from(top)
                        + distance * y as i32
                            / (GENERATED_ICON_SIZE - 1) as i32)
                        as u8
                };
                Rgba([
                    interpolate(top_color[0], bottom_color[0]),
                    interpolate(top_color[1], bottom_color[1]),
                    interpolate(top_color[2], bottom_color[2]),
                    255,
                ])
            },
        ),
    };
    image::imageops::overlay(&mut icon, &symbol, 0, 0);
    for pixel in icon.pixels_mut() {
        pixel[3] = 255;
    }

    let mut encoded = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(icon)
        .write_to(&mut encoded, ImageFormat::Png)
        .context(invalid_symbol_error())?;

    Ok(encoded.into_inner())
}

fn invalid_symbol_error() -> ErrorKind {
    ErrorKind::InputError("invalid instance icon symbol".to_string())
}

fn looks_like_svg(bytes: &[u8]) -> bool {
    if image::guess_format(bytes).is_ok() {
        return false;
    }

    bytes[..bytes.len().min(1_024)]
        .windows(4)
        .any(|window| window.eq_ignore_ascii_case(b"<svg"))
}

fn has_svg_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("svg"))
}

fn icon_too_large_error() -> crate::Error {
    ErrorKind::InputError(format!(
        "instance icons must be smaller than {INSTANCE_ICON_MAX_BYTES} bytes"
    ))
    .into()
}

fn svg_not_supported_error() -> crate::Error {
    ErrorKind::InputError("SVG instance icons are not supported".to_string())
        .into()
}

#[cfg(test)]
mod tests {
    use super::{
        GENERATED_ICON_SIZE, ValidatedIconBackground, render_generated_icon,
    };
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;

    fn png(pixel: Rgba<u8>) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(RgbaImage::from_pixel(1, 1, pixel))
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    #[test]
    fn generated_icon_renders_background_and_symbol() {
        let bytes = render_generated_icon(
            ValidatedIconBackground::Color([10, 20, 30]),
            &png(Rgba([200, 100, 50, 128])),
        )
        .unwrap();
        let icon =
            image::load_from_memory_with_format(&bytes, ImageFormat::Png)
                .unwrap()
                .to_rgba8();

        assert_eq!(
            icon.dimensions(),
            (GENERATED_ICON_SIZE, GENERATED_ICON_SIZE)
        );
        assert_eq!(icon.get_pixel(0, 0), &Rgba([105, 60, 40, 255]));
    }

    #[test]
    fn generated_icon_rejects_invalid_symbol_data() {
        assert!(
            render_generated_icon(
                ValidatedIconBackground::Color([0, 0, 0]),
                b"not a png",
            )
            .is_err()
        );
    }

    #[test]
    fn generated_icon_renders_linear_top_down_gradient() {
        let bytes = render_generated_icon(
            ValidatedIconBackground::LinearTopDownGradient {
                top_color: [10, 20, 30],
                bottom_color: [110, 120, 130],
            },
            &png(Rgba([0, 0, 0, 0])),
        )
        .unwrap();
        let icon =
            image::load_from_memory_with_format(&bytes, ImageFormat::Png)
                .unwrap()
                .to_rgba8();

        assert_eq!(icon.get_pixel(0, 0), &Rgba([10, 20, 30, 255]));
        assert_eq!(
            icon.get_pixel(0, GENERATED_ICON_SIZE - 1),
            &Rgba([110, 120, 130, 255])
        );
    }
}
