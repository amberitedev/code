use crate::modrinth::User;
use crate::state::Sessions;
use chrono::{DateTime, Utc};
use reqwest::Url;
use sharing_client::backend::Backend;

rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");

/// The account service the host routes Modrinth account calls to.
#[derive(Debug)]
pub struct AccountEndpoints {
    pub(crate) api: Url,
    web: String,
    socket: String,
}

impl AccountEndpoints {
    pub fn new(api: &str, web: Option<&str>) -> crate::Result<Self> {
        let api = Url::parse(api)?;
        if !matches!(api.scheme(), "http" | "https") || api.cannot_be_a_base() {
            return Err(crate::ErrorKind::InputError(
                "Invalid account service URL".into(),
            )
            .into());
        }
        let mut socket = api.clone();
        socket
            .set_scheme(if api.scheme() == "https" { "wss" } else { "ws" })
            .map_err(|_| {
                crate::ErrorKind::InputError("Invalid socket URL".into())
            })?;
        let api = format!("{}/", api.as_str().trim_end_matches('/'));
        let web = format!("{}/", web.unwrap_or(&api).trim_end_matches('/'));
        let socket = format!("{}/", socket.as_str().trim_end_matches('/'));
        Ok(Self {
            api: Url::parse(&api)?,
            web,
            socket,
        })
    }
}

pub fn enabled(sessions: &Sessions) -> bool {
    sessions.accounts.is_some()
}

/// The account service's API, when the host routes accounts to one.
pub fn api(sessions: &Sessions) -> Option<&Url> {
    sessions.accounts.as_ref().map(|config| &config.api)
}

pub fn login_url(sessions: &Sessions, sign_up: bool) -> Option<String> {
    sessions.accounts.as_ref().map(|config| {
        format!(
            "{}auth/{}",
            config.web,
            if sign_up { "sign-up" } else { "sign-in" }
        )
    })
}

pub fn socket_base(sessions: &Sessions) -> &str {
    sessions
        .accounts
        .as_ref()
        .map_or(env!("MODRINTH_SOCKET_URL"), |config| config.socket.as_str())
}

pub(crate) fn may_send_credentials(sessions: &Sessions, url: &str) -> bool {
    if let Some(config) = &sessions.accounts {
        return Url::parse(url).is_ok_and(|url| {
            url.origin() == config.api.origin()
                && url.path().starts_with(config.api.path())
        });
    }
    url.starts_with(env!("MODRINTH_API_URL"))
        || url.starts_with(env!("MODRINTH_API_URL_V3"))
        || crate::util::fetch::is_modrinth_cdn_url(url)
}

/// Local accounts bypass the public author cache, where the same ID could refer
/// to a completely different person embedded in a Modrinth project team.
pub async fn users(
    ids: &[&str],
    sessions: &Sessions,
) -> crate::Result<Vec<User>> {
    let Some(api) = api(sessions) else {
        return Ok(Vec::new());
    };
    // Signed in, staff see each account's lock.
    let session = sessions.modrinth_token(api.as_str());
    let backend = Backend::new(
        api.as_str(),
        session.as_deref(),
        &crate::launcher_user_agent(),
    )
    .map_err(anyhow::Error::new)?;
    let users = backend
        .call(backend_rpcs::GetUsers {
            ids: ids.iter().map(|id| (*id).to_owned()).collect(),
        })
        .await
        .map_err(anyhow::Error::new)?;
    Ok(users
        .into_iter()
        .map(|user| User {
            created: DateTime::parse_from_rfc3339(&user.created)
                .map_or_else(|_| Utc::now(), |date| date.with_timezone(&Utc)),
            role: serde_json::to_value(&user.role)
                .ok()
                .and_then(|role| role.as_str().map(str::to_owned))
                .unwrap_or_default(),
            id: user.id,
            username: user.username,
            avatar_url: user.avatar_url,
            bio: user.bio,
            badges: 0,
        })
        .collect())
}

pub fn origin(sessions: &Sessions) -> &str {
    sessions
        .accounts
        .as_ref()
        .map_or(env!("MODRINTH_API_URL"), |config| config.api.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ModrinthSession;

    fn signed_in(accounts: Option<&str>) -> Sessions {
        let sessions = Sessions::new(
            accounts.map(|api| AccountEndpoints::new(api, None).unwrap()),
        );
        sessions.set_modrinth_session(Some(ModrinthSession {
            token: "imported-session".into(),
        }));
        sessions
    }

    #[test]
    fn the_session_reaches_only_urls_that_may_receive_credentials() {
        let modrinth = concat!(env!("MODRINTH_API_URL"), "project/x");
        let modrinth_v3 = concat!(env!("MODRINTH_API_URL_V3"), "project/x");
        let cases = [
            (None, modrinth, true),
            (None, modrinth_v3, true),
            (None, "https://cdn.modrinth.com/data/x.jar", true),
            (None, "https://accounts.example/v2/user", false),
            (
                Some("https://accounts.example/api"),
                "https://accounts.example/api/v2/user",
                true,
            ),
            (
                Some("https://accounts.example/api"),
                "https://accounts.example/other",
                false,
            ),
            (
                Some("https://accounts.example/api"),
                "http://accounts.example/api/v2/user",
                false,
            ),
            (Some("https://accounts.example/api"), modrinth, false),
            (
                Some("https://accounts.example/api"),
                "https://cdn.modrinth.com/data/x.jar",
                false,
            ),
        ];
        for (accounts, url, allowed) in cases {
            let sessions = signed_in(accounts);
            assert_eq!(
                sessions.modrinth_token(url).as_deref(),
                allowed.then_some("imported-session"),
                "{url}"
            );
            sessions.set_modrinth_session(None);
            assert_eq!(sessions.modrinth_token(url), None, "{url}");
        }
    }
}
