#[cfg(debug_assertions)]
use crate::state::Desktop;
use contracts::{
    Json,
    backend::dev::{ScenarioLogin, Session},
    client::{Remote, call},
};
use engine::AccountEndpoints;
use serde::Deserialize;
use std::env;
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevAppConfig {
    pub credential_namespace: String,
    pub auth_mode: String,
    pub branch: String,
    pub title: String,
    pub data_dir: String,
    pub backend_url: Option<String>,
    pub username: Option<String>,
    /// Where the frontend is served. One dev build then works with any checkout's ports.
    pub dev_url: Option<tauri::Url>,
    /// Keeps the native window off the desktop; the App is used from a browser tab.
    #[serde(default)]
    pub hide_window: bool,
    /// The local server's address, which the runner prints in tab URLs.
    pub local_port: Option<u16>,
    pub local_secret: Option<String>,
}

static CONFIG: OnceLock<Option<DevAppConfig>> = OnceLock::new();

pub fn prepare() {
    #[cfg(debug_assertions)]
    let config = parse_config();
    #[cfg(not(debug_assertions))]
    let config = None;
    let _ = CONFIG.set(config);
}

/// The account service the engine sends Modrinth account calls to, when one is configured.
pub fn accounts() -> engine::Result<Option<AccountEndpoints>> {
    config()
        .and_then(|config| config.backend_url.clone())
        .or_else(|| env::var("ACCOUNT_API_URL").ok())
        .map(|backend_url| {
            AccountEndpoints::new(
                &backend_url,
                env::var("ACCOUNT_WEB_URL").ok().as_deref(),
            )
        })
        .transpose()
}

pub fn config() -> Option<&'static DevAppConfig> {
    CONFIG.get().and_then(Option::as_ref)
}

/// Whether this App runs with no window on the desktop. It then never shows, raises or focuses
/// one: agents use it from browser tabs while the developer uses the computer.
pub fn window_hidden() -> bool {
    config().is_some_and(|config| config.hide_window)
}

/// Whether this App may raise or focus its window on its own. A dev App never does: it restarts
/// and reloads on every change while the developer works in another window.
pub fn may_take_focus() -> bool {
    config().is_none()
}

/// Sign a dev App in to its scenario account, so every App the dev runner starts is signed in
/// without going through the website. Does nothing when an account is already active. The backend
/// opens the session only for the runner's secret, which arrives in the environment.
#[cfg(debug_assertions)]
pub async fn sign_in(state: &Desktop, presence: &crate::presence::Presence) {
    let Some(config) = config().filter(|config| config.auth_mode == "dev")
    else {
        return;
    };
    let (Some(username), Some(backend_url), Ok(secret)) = (
        &config.username,
        &config.backend_url,
        env::var("LOCAL_DEV_SECRET"),
    ) else {
        return;
    };
    if let Err(error) =
        open_session(state, presence, username, backend_url, &secret).await
    {
        tracing::warn!("Could not sign in as {username}: {error}");
    }
}

#[cfg(debug_assertions)]
async fn open_session(
    state: &Desktop,
    presence: &crate::presence::Presence,
    username: &str,
    backend_url: &str,
    secret: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    if crate::accounts::mr_auth::get_credentials(state, presence)
        .await?
        .is_some()
    {
        return Ok(());
    }
    let http = reqwest::Client::builder()
        .default_headers(reqwest::header::HeaderMap::from_iter([(
            reqwest::header::HeaderName::from_static("x-local-dev-secret"),
            reqwest::header::HeaderValue::from_str(secret)?,
        )]))
        .build()?;
    let backend = Remote {
        http: &http,
        base: backend_url,
        bearer: None,
        ticket: None,
        // Startup waits on this, so a backend that is reloading must not hold the App on its splash.
        timeout: Some(std::time::Duration::from_secs(10)),
    };
    let login = ScenarioLogin {
        username: username.to_owned(),
    };
    let session = call::<Session>(&backend, &(), &(), Json(login)).await?;
    crate::accounts::mr_auth::authenticate_finish_flow(
        state,
        presence,
        &session.session,
    )
    .await?;
    Ok(())
}

#[cfg(debug_assertions)]
fn parse_config() -> Option<DevAppConfig> {
    let mut args = env::args();
    while let Some(arg) = args.next() {
        if arg != "--amberite-dev-config" {
            continue;
        }
        let raw = args
            .next()
            .unwrap_or_else(|| panic!("--amberite-dev-config requires JSON"));
        let config: DevAppConfig =
            serde_json::from_str(&raw).unwrap_or_else(|error| {
                panic!("invalid Amberite dev config: {error}")
            });
        assert!(
            !config.branch.trim().is_empty(),
            "dev branch cannot be empty"
        );
        assert!(
            !config.credential_namespace.trim().is_empty(),
            "dev credential namespace cannot be empty"
        );
        assert!(
            !config.data_dir.trim().is_empty(),
            "dev data directory cannot be empty"
        );
        unsafe {
            env::set_var("AMBERITE_CONFIG_DIR", &config.data_dir);
            env::set_var(
                "WEBVIEW2_USER_DATA_FOLDER",
                format!("{}/webview2", config.data_dir),
            );
        }
        return Some(config);
    }
    None
}
