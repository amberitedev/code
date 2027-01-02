use crate::ErrorKind;
use crate::util::fetch::{REQWEST_CLIENT, fetch_error};
use ::instances::icons::Icons;
use anyhow::bail;
use bytes::Bytes;
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::Semaphore;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);
static DOWNLOADS: Semaphore = Semaphore::const_new(4);

/// The icon at `url`, from the cache when it is there. An old one is downloaded again behind it.
pub(super) async fn remote_icon(
    icons: &Icons,
    url: &str,
) -> crate::Result<PathBuf> {
    if !url.starts_with("https://") {
        bail!(ErrorKind::InputError(
            "remote icons must use https".to_owned()
        ));
    }
    let Some((path, age)) = icons.cached_from(url).await? else {
        return refresh(icons, url).await;
    };
    if age.is_none_or(|age| age >= MAX_AGE) {
        let (icons, url) = (icons.clone(), url.to_owned());
        tokio::spawn(async move {
            if let Err(error) = refresh(&icons, &url).await {
                tracing::warn!(url, %error, "Could not refresh cached icon");
            }
        });
    }
    Ok(path)
}

async fn refresh(icons: &Icons, url: &str) -> crate::Result<PathBuf> {
    let _permit = DOWNLOADS.acquire().await?;
    let bytes = download(url).await?;
    Ok(icons.cache_from(url, bytes).await?)
}

async fn download(url: &str) -> crate::Result<Bytes> {
    let mut response = REQWEST_CLIENT
        .get(url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| fetch_error(url, &error))?;
    let too_large = || {
        ErrorKind::InputError("remote icons must be at most 4 MiB".to_owned())
    };
    if response
        .content_length()
        .is_some_and(|length| length > MAX_BYTES as u64)
    {
        bail!(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| fetch_error(url, &error))?
    {
        if bytes.len() + chunk.len() > MAX_BYTES {
            bail!(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(bytes))
}
