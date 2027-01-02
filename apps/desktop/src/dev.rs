use crate::accounts::state::Credentials;
#[cfg(debug_assertions)]
use crate::state::Desktop;
use engine::AccountEndpoints;
use engine::instance::QuickPlayType;
#[cfg(debug_assertions)]
use engine::server_address::ServerAddress;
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
    /// Where the developer's own Minecraft login is kept, in an App that may play as them.
    pub saved_login: Option<std::path::PathBuf>,
}

static CONFIG: OnceLock<Option<DevAppConfig>> = OnceLock::new();

pub fn prepare() {
    #[cfg(debug_assertions)]
    let config = parse_config();
    #[cfg(not(debug_assertions))]
    let config = None;
    let _ = CONFIG.set(config);
}

/// The account service the engine sends Amberite account calls to, when one is configured.
pub fn accounts() -> engine::Result<Option<AccountEndpoints>> {
    config()
        .and_then(|config| config.backend_url.clone())
        .or_else(|| env::var("ACCOUNT_API_URL").ok())
        .map(|backend_url| AccountEndpoints::new(&backend_url))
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

/// Whether `account` is a person's own in a dev App, not one a fixture made up.
#[cfg(debug_assertions)]
fn is_real(account: &Credentials) -> bool {
    config().is_some() && !account.access_token.starts_with("dev:")
}

/// Refuses to change the skin or cape of a person's own account from a dev App.
pub fn allow_skin_change(account: &Credentials) -> engine::Result<()> {
    #[cfg(debug_assertions)]
    if is_real(account) {
        anyhow::bail!(
            "This is a development build, so it does not change the skin or cape of a real Minecraft account."
        );
    }
    #[cfg(not(debug_assertions))]
    let _ = account;
    Ok(())
}

/// Refuses to take a person's own account to a server on another computer from a hidden App,
/// which is how agents run one. It cannot see what someone does in the game's own menus.
pub fn allow_join(
    account: &Credentials,
    quick_play: &QuickPlayType,
) -> engine::Result<()> {
    #[cfg(debug_assertions)]
    if window_hidden()
        && is_real(account)
        && let QuickPlayType::Server(ServerAddress::Unresolved(address)) =
            quick_play
        && !is_this_computer(address)
    {
        anyhow::bail!(
            "This App was started with --hide-windows, so it takes a real Minecraft account only to servers on this computer."
        );
    }
    #[cfg(not(debug_assertions))]
    let _ = (account, quick_play);
    Ok(())
}

#[cfg(debug_assertions)]
fn is_this_computer(address: &str) -> bool {
    engine::server_address::parse_server_address(address).is_ok_and(
        |(host, _)| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        },
    )
}

/// Plays as the developer's saved login, when this App has one, and links it to the account the
/// App is signed in to, so the stack's own servers let it in.
#[cfg(debug_assertions)]
pub async fn play_as_saved_login(state: &Desktop) {
    let played = async {
        let db = state.accounts();
        let Some(id) = Credentials::play_as_dev_login(db).await? else {
            return Ok(());
        };
        let linked: bool = sqlx::query_scalar(
            "SELECT proven_name IS NOT NULL FROM minecraft_users WHERE uuid = $1",
        )
        .bind(id.as_hyphenated().to_string())
        .fetch_one(db.pool())
        .await?;
        if !linked
            && let Some(mut account) = Credentials::renewed(id, db).await?
            && !crate::accounts::amberite::link(state, &mut account).await?
        {
            tracing::warn!(
                "The Minecraft account is linked to someone else's Amberite account on this stack"
            );
        }
        anyhow::Ok(())
    };
    if let Err(error) = played.await {
        tracing::warn!(
            "Could not play as the saved Minecraft login: {error:#}"
        );
    }
}

/// Sign a dev App in to its scenario account, so every App the dev runner starts is signed in
/// without a Minecraft account. Does nothing when an account is already active. The backend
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
    if state.sessions.backend().is_some() {
        return Ok(());
    }
    rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
    let mut headers = rsfx::rpc::Headers::new();
    headers.set("user-agent", crate::user_agent());
    headers.set("x-local-dev-secret", secret);
    // Startup waits on this, so a backend that is reloading must not hold the App on its splash.
    let backend =
        sharing::backend::Backend::with_headers(backend_url, headers)?
            .timeout(std::time::Duration::from_secs(10));
    let username = username.to_owned();
    let session = backend.call(backend_rpcs::Session { username }).await?;
    crate::accounts::mr_auth::save_session(state, presence, session).await?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_addresses_are_this_computer() {
        for address in ["localhost", "127.0.0.1:25565", "[::1]:25565"] {
            assert!(is_this_computer(address), "{address}");
        }
        for address in [
            "play.example.com",
            "192.168.1.5",
            "localhost.example.com",
            "",
        ] {
            assert!(!is_this_computer(address), "{address}");
        }
    }
}
