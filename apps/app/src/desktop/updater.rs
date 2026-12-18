//! App updates. A check keeps what it found, a download keeps the update, and the App installs a
//! downloaded update when it exits. Only a build with the `updater` feature registers Tauri's
//! updater plugin, so only it can find an update. Where it stands is a `SubscriptionRef`.

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

use rsfx::SubscriptionRef;
use tauri::http::{HeaderValue, header::ACCEPT};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::time::Instant;

use super::AppSlot;

rsfx::import!({ AppUpdate, UpdateFailed, UpdatesUnsupported } from "@amberite/contracts/host");

/// Why an update call failed.
pub enum UpdateError {
    Unsupported,
    Failed(String),
}

impl From<UpdateError> for super::rpc::CheckForUpdateError {
    fn from(error: UpdateError) -> Self {
        match error {
            UpdateError::Unsupported => UpdatesUnsupported {}.into(),
            UpdateError::Failed(detail) => UpdateFailed { detail }.into(),
        }
    }
}

impl From<UpdateError> for super::rpc::DownloadUpdateError {
    fn from(error: UpdateError) -> Self {
        match error {
            UpdateError::Unsupported => UpdatesUnsupported {}.into(),
            UpdateError::Failed(detail) => UpdateFailed { detail }.into(),
        }
    }
}

fn failed(error: impl std::fmt::Display) -> UpdateError {
    UpdateError::Failed(error.to_string())
}

pub struct Updater {
    app: AppSlot,
    state: SubscriptionRef<AppUpdate>,
    /// What the last check found.
    available: Mutex<Option<Arc<Update>>>,
    /// Installed when the App exits.
    downloaded: Mutex<Option<(Arc<Update>, Vec<u8>)>>,
    restart_after: AtomicBool,
}

impl Updater {
    pub fn new(app: AppSlot) -> Self {
        Self {
            app,
            state: SubscriptionRef::new(AppUpdate::UpToDate {}),
            available: Mutex::default(),
            downloaded: Mutex::default(),
            restart_after: AtomicBool::default(),
        }
    }

    pub fn state(&self) -> &SubscriptionRef<AppUpdate> {
        &self.state
    }

    #[cfg(feature = "updater")]
    pub fn take_downloaded(&self) -> Option<(Arc<Update>, Vec<u8>)> {
        self.downloaded.lock().unwrap().take()
    }

    #[cfg(feature = "updater")]
    pub fn restarts_after(&self) -> bool {
        self.restart_after.load(Ordering::Relaxed)
    }

    /// Looks for a newer release, and how big its download is.
    pub async fn check(&self) -> Result<(), UpdateError> {
        if !cfg!(feature = "updater") {
            return Err(UpdateError::Unsupported);
        }
        let found = self
            .app
            .wait()
            .await
            .updater()
            .map_err(failed)?
            .check()
            .await
            .map_err(failed)?
            .map(Arc::new);
        let state = match &found {
            Some(update) => AppUpdate::Available {
                version: update.version.clone(),
                size: size(update).await.ok().flatten(),
            },
            None => AppUpdate::UpToDate {},
        };
        *self.available.lock().unwrap() = found;
        // A download in progress or done stays as it is.
        self.state.update(|current| {
            if matches!(
                current,
                AppUpdate::UpToDate {} | AppUpdate::Available { .. }
            ) {
                *current = state;
            }
        });
        Ok(())
    }

    /// Downloads the update the last check found, reporting through [`Self::state`].
    pub async fn download(&self) -> Result<(), UpdateError> {
        if !cfg!(feature = "updater") {
            return Err(UpdateError::Unsupported);
        }
        let update = self
            .available
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| failed("No update has been found"))?;
        let version = update.version.clone();
        let started = Instant::now();
        self.state.set(AppUpdate::Downloading {
            version: version.clone(),
            progress: 0.0,
        });
        let mut done = 0usize;
        let downloaded = update
            .download(
                |chunk, total| {
                    done += chunk;
                    let Some(total) = total else { return };
                    self.state.set(AppUpdate::Downloading {
                        version: version.clone(),
                        progress: done as f64 / total as f64,
                    });
                },
                || {},
            )
            .await;
        let bytes = match downloaded {
            Ok(bytes) => bytes,
            Err(error) => {
                self.state.set(AppUpdate::Available {
                    version,
                    size: None,
                });
                return Err(failed(error));
            }
        };
        tracing::info!("Downloaded update in {:?}", started.elapsed());
        *self.downloaded.lock().unwrap() = Some((update, bytes));
        self.state.set(AppUpdate::Downloaded { version });
        Ok(())
    }

    /// Restarts the App. A downloaded update installs on the way out and the App opens again:
    /// on Windows the installer ends the process itself, so the exit hook must ask for it.
    pub async fn restart(&self) {
        self.restart_after.store(true, Ordering::Relaxed);
        self.app.wait().await.restart()
    }
}

/// Asks for the headers alone, as `Update::download` would ask for the file.
async fn size(update: &Update) -> anyhow::Result<Option<u64>> {
    let mut headers = update.headers.clone();
    if !headers.contains_key(ACCEPT) {
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("application/octet-stream"),
        );
    }
    let mut request =
        reqwest::Client::builder().user_agent(crate::user_agent());
    if let Some(timeout) = update.timeout {
        request = request.timeout(timeout);
    }
    if let Some(proxy) = &update.proxy {
        request = request.proxy(reqwest::Proxy::all(proxy.as_str())?);
    }
    let response = request
        .build()?
        .head(update.download_url.clone())
        .headers(headers)
        .send()
        .await?
        .error_for_status()?;
    Ok(response
        .headers()
        .get("Content-Length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok()))
}

#[cfg(all(test, not(feature = "updater")))]
mod tests {
    use super::*;

    /// Without the feature nothing waits for the Tauri app, which a test never builds.
    #[tokio::test]
    async fn without_the_updater_no_update_is_found_or_downloaded() {
        let updater = Updater::new(AppSlot::default());

        assert!(matches!(
            updater.check().await,
            Err(UpdateError::Unsupported)
        ));
        assert!(matches!(
            updater.download().await,
            Err(UpdateError::Unsupported)
        ));
        assert!(matches!(updater.state().get(), AppUpdate::UpToDate {}));
    }
}
