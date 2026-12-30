//! The icons of instances, each kept once under the hash of its bytes.

use std::fs::File as StdFile;
use std::io::{BufRead, BufReader, Cursor, Seek};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use bytes::Bytes;
use image::imageops::FilterType;

use crate::util::fetch::{IoSemaphore, sha1_async};
use crate::util::io::{self, IOError};

const INSTANCE_ICON_MAX_BYTES: usize = 4 * 1024 * 1024;
const INSTANCE_ICON_MAX_DIMENSION: u32 = 512;
const INSTANCE_ICON_MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
static INSTANCE_ICON_DECODES: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new(2);
const REMOTE_ICON_MAX_BYTES: usize = 4 * 1024 * 1024;
const REMOTE_ICON_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(24 * 60 * 60);
static REMOTE_ICON_DOWNLOADS: tokio::sync::Semaphore =
    tokio::sync::Semaphore::const_new(4);

/// Why an icon was not kept or read.
#[derive(Debug, thiserror::Error)]
pub(crate) enum IconError {
    #[error("could not read instance icon {path}")]
    Unreadable {
        path: String,
        source: std::io::Error,
    },
    #[error("could not identify instance icon format")]
    UnknownFormat(#[source] std::io::Error),
    #[error("could not decode instance icon")]
    Undecodable(#[source] image::ImageError),
    #[error("could not encode instance icon as PNG")]
    Unencodable(#[source] image::ImageError),
    #[error(
        "instance icons must be smaller than {INSTANCE_ICON_MAX_BYTES} bytes"
    )]
    TooLarge,
    #[error("SVG instance icons are not supported")]
    Svg,
    #[error("remote icons must use https")]
    NotHttps,
    #[error("remote icons must be at most 4 MiB")]
    RemoteTooLarge,
    #[error(transparent)]
    Download(#[from] reqwest::Error),
    #[error(transparent)]
    Files(#[from] IOError),
}

impl From<std::io::Error> for IconError {
    fn from(error: std::io::Error) -> Self {
        Self::Files(error.into())
    }
}

impl IconError {
    /// Whether the image is at fault, not the download or the disk.
    pub(crate) fn is_refusal(&self) -> bool {
        !matches!(self, Self::Download(_) | Self::Files(_))
    }
}

#[derive(Clone)]
pub(crate) struct Icons {
    dir: PathBuf,
    io_semaphore: Arc<IoSemaphore>,
}

impl Icons {
    pub(crate) fn new(dir: PathBuf, io_semaphore: Arc<IoSemaphore>) -> Self {
        Self { dir, io_semaphore }
    }

    /// The icon an instance's `icon_path` names, read only from the cache, so a path naming any
    /// other file is never served.
    pub(crate) async fn read(
        &self,
        icon_path: &str,
    ) -> Result<Option<Vec<u8>>, IconError> {
        let Some(name) = Path::new(icon_path)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| is_cached_icon_filename(name))
        else {
            return Ok(None);
        };
        let path = self.dir.join(name);
        match tokio::fs::read(&path).await {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(None)
            }
            Err(error) => Err(IOError::with_path(error, &path).into()),
        }
    }

    pub(crate) async fn cache(
        &self,
        bytes: Bytes,
    ) -> Result<PathBuf, IconError> {
        let permit = INSTANCE_ICON_DECODES
            .acquire()
            .await
            .map_err(std::io::Error::other)?;
        let bytes = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            if looks_like_svg(&bytes) {
                return Err(IconError::Svg);
            }

            normalize_raster(Cursor::new(bytes))
        })
        .await
        .map_err(std::io::Error::from)??;

        self.write(bytes).await
    }

    pub(crate) async fn cache_file(
        &self,
        icon_path: &Path,
    ) -> Result<PathBuf, IconError> {
        let icon_path = icon_path.to_path_buf();
        let permit = INSTANCE_ICON_DECODES
            .acquire()
            .await
            .map_err(std::io::Error::other)?;
        let bytes = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let unreadable = |source| IconError::Unreadable {
                path: icon_path.display().to_string(),
                source,
            };
            let file = StdFile::open(&icon_path).map_err(unreadable)?;
            let mut reader = BufReader::new(file);
            let looks_like_svg = {
                let bytes = reader.fill_buf().map_err(unreadable)?;
                looks_like_svg(bytes)
            };
            if has_svg_extension(&icon_path) || looks_like_svg {
                return Err(IconError::Svg);
            }

            normalize_raster(reader)
        })
        .await
        .map_err(std::io::Error::from)??;

        self.write(bytes).await
    }

    pub(crate) async fn cache_remote(
        &self,
        source: &str,
    ) -> Result<PathBuf, IconError> {
        if !source.starts_with("https://") {
            return Err(IconError::NotHttps);
        }
        let source_hash =
            sha1_async(Bytes::copy_from_slice(source.as_bytes())).await?;
        let mapping = self.dir.join(format!("remote-{source_hash}.txt"));
        if let Ok(metadata) = tokio::fs::metadata(&mapping).await
            && let Ok(filename) = tokio::fs::read_to_string(&mapping).await
            && is_cached_icon_filename(&filename)
        {
            let path = self.dir.join(filename);
            if tokio::fs::try_exists(&path).await? {
                let fresh = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.elapsed().ok())
                    .is_some_and(|age| age < REMOTE_ICON_MAX_AGE);
                if !fresh {
                    let source = source.to_string();
                    let icons = self.clone();
                    tokio::spawn(async move {
                        if let Err(error) =
                            icons.refresh_remote(&source, &mapping).await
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

        self.refresh_remote(source, &mapping).await
    }

    async fn refresh_remote(
        &self,
        source: &str,
        mapping: &Path,
    ) -> Result<PathBuf, IconError> {
        let _permit = REMOTE_ICON_DOWNLOADS
            .acquire()
            .await
            .map_err(std::io::Error::other)?;
        let bytes = download_remote_icon(source).await?;
        let path = self.cache(bytes).await?;
        let filename = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        self.write_file(mapping, filename.as_bytes()).await?;
        Ok(path)
    }

    async fn write(&self, bytes: Bytes) -> Result<PathBuf, IconError> {
        if bytes.len() >= INSTANCE_ICON_MAX_BYTES {
            return Err(IconError::TooLarge);
        }

        let hash = sha1_async(bytes.clone()).await?;
        let path = self.dir.join(format!("{hash}.png"));
        let already_cached = tokio::fs::metadata(&path)
            .await
            .is_ok_and(|metadata| metadata.len() == bytes.len() as u64);
        if !already_cached {
            self.write_file(&path, &bytes).await?;
        }

        Ok(io::canonicalize(path)?)
    }

    async fn write_file(
        &self,
        path: &Path,
        bytes: &[u8],
    ) -> Result<(), IOError> {
        let _permit = self
            .io_semaphore
            .0
            .acquire()
            .await
            .map_err(std::io::Error::other)?;
        io::create_dir_all(&self.dir).await?;
        io::write(path, bytes).await
    }
}

async fn download_remote_icon(source: &str) -> Result<Bytes, IconError> {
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
        return Err(IconError::RemoteTooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if bytes.len() + chunk.len() > REMOTE_ICON_MAX_BYTES {
            return Err(IconError::RemoteTooLarge);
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

fn normalize_raster<R>(reader: R) -> Result<Bytes, IconError>
where
    R: BufRead + Seek,
{
    let mut reader = image::ImageReader::new(reader)
        .with_guessed_format()
        .map_err(IconError::UnknownFormat)?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(INSTANCE_ICON_MAX_DECODE_BYTES);
    reader.limits(limits);

    let image = reader.decode().map_err(IconError::Undecodable)?;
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
        .map_err(IconError::Unencodable)?;

    validate_normalized_icon(normalized.into_inner())
}

fn validate_normalized_icon(normalized: Vec<u8>) -> Result<Bytes, IconError> {
    if normalized.len() >= INSTANCE_ICON_MAX_BYTES {
        return Err(IconError::TooLarge);
    }

    Ok(Bytes::from(normalized))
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
