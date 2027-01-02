use std::io::Write;
use std::path::Path;
use std::time::Duration;

use copal_install::download::{DownloadError, Downloads, Hash, Source};
use reqwest::{Client, StatusCode};
use tempfile::{NamedTempFile, TempPath};

const ATTEMPTS: u64 = 4;

/// Downloads for the generator, which asks for no file that has a published hash.
pub struct Remote(Client);

impl Remote {
    pub fn new() -> reqwest::Result<Self> {
        Client::builder()
            .user_agent("amberite-server-meta")
            .timeout(Duration::from_secs(120))
            .build()
            .map(Self)
    }

    async fn get(&self, url: &str) -> reqwest::Result<Vec<u8>> {
        let answer = self.0.get(url).send().await?.error_for_status()?;
        Ok(answer.bytes().await?.into())
    }
}

impl Downloads for Remote {
    async fn fetch(
        &self,
        source: &Source,
        folder: &Path,
        progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<TempPath, DownloadError> {
        assert_eq!(source.hash, Hash::NotPublished, "{}", source.url);
        let url = &source.url;
        let mut attempt = 0;
        let bytes = loop {
            attempt += 1;
            match self.get(url).await {
                Ok(bytes) => break bytes,
                Err(error) if error.status() == Some(StatusCode::NOT_FOUND) => {
                    return Err(DownloadError::NotFound { url: url.clone() });
                }
                Err(error) if attempt == ATTEMPTS => {
                    return Err(DownloadError::NoAnswer {
                        url: url.clone(),
                        source: error.into(),
                    });
                }
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(attempt)).await;
                }
            }
        };
        let size = bytes.len() as u64;
        if let Some(max_bytes) = source.max_bytes.filter(|max| size > *max) {
            return Err(DownloadError::TooLarge {
                url: url.clone(),
                max_bytes,
            });
        }
        progress(size);
        let mut file = NamedTempFile::new_in(folder)
            .map_err(|error| DownloadError::disk(folder, error))?;
        file.write_all(&bytes)
            .map_err(|error| DownloadError::disk(file.path(), error))?;
        Ok(file.into_temp_path())
    }
}
