//! Links and files the App is asked to open: at launch, from a second launch, or as a deep link.
//! A sign-in link finishes the sign-in waiting for it; anything else waits in [`OpenRequests`]
//! until a window takes it.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rsfx::SubscriptionRef;
use tauri::{Manager, Runtime};
use url::form_urlencoded;

use crate::accounts::oauth_utils::auth_code_reply::{
    normalize_deep_link_command, parse_auth_deeplink, submit_deeplink,
};

rsfx::import!({ OpenRequest, PendingOpenRequest } from "@amberite/contracts/host");

/// The requests no window took yet. Clones share them.
#[derive(Clone)]
pub struct OpenRequests {
    pending: SubscriptionRef<Vec<PendingOpenRequest>>,
    next: Arc<AtomicU64>,
}

impl Default for OpenRequests {
    fn default() -> Self {
        Self {
            pending: SubscriptionRef::new(Vec::new()),
            next: Arc::default(),
        }
    }
}

impl OpenRequests {
    pub fn pending(&self) -> &SubscriptionRef<Vec<PendingOpenRequest>> {
        &self.pending
    }

    fn push(&self, request: OpenRequest) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.pending.update(|pending| {
            pending.push(PendingOpenRequest { id, request });
        });
    }

    /// Whether this caller took the request, so it alone acts on it.
    pub fn take(&self, id: u64) -> bool {
        self.pending.update(|pending| {
            let before = pending.len();
            pending.retain(|pending| pending.id != id);
            pending.len() < before
        })
    }
}

/// A link or file the App was asked to open. Brings the window forward for anything but a
/// sign-in link, which only the sign-in waiting for it sees.
pub fn handle_command<R: Runtime>(app: &tauri::AppHandle<R>, command: &str) {
    let command = normalize_deep_link_command(command);
    if let Some((code, nonce)) = parse_auth_deeplink(&command) {
        if !submit_deeplink(code, &nonce) {
            tracing::warn!(
                "A sign-in link arrived with no sign-in waiting for it"
            );
        }
        return;
    }
    match parse(&command) {
        Some(request) => app.state::<OpenRequests>().push(request),
        None => tracing::warn!("The App cannot open {command:?}"),
    }
    if crate::dev::may_take_focus()
        && let Some(window) = app.get_window("main")
    {
        let _ = window.set_focus();
    }
}

/// What the App was launched to open: its first argument, a link or a file.
pub fn handle_launch<R: Runtime>(app: &tauri::AppHandle<R>) {
    if crate::dev::config().is_some() {
        return;
    }
    if let Some(command) = std::env::args_os().nth(1) {
        handle_command(app, &command.to_string_lossy());
    }
}

/// The request behind a link or a file, or `None` when the App has none for it.
fn parse(command: &str) -> Option<OpenRequest> {
    let link = command
        .strip_prefix("modrinth://")
        .or_else(|| command.strip_prefix("amberite://"));
    match link {
        Some(link) => parse_link(link.trim_end_matches('/')),
        None => {
            let path = Path::new(command);
            (path.extension()? == "mrpack").then(|| {
                OpenRequest::InstallModpackFile {
                    path: engine::util::io::canonicalize(path)
                        .unwrap_or_else(|_| path.to_path_buf())
                        .to_string_lossy()
                        .into_owned(),
                }
            })
        }
    }
}

fn parse_link(link: &str) -> Option<OpenRequest> {
    let (path, query) = link.split_once('?').unwrap_or((link, ""));
    let (kind, rest) = path.split_once('/')?;
    let rest = urlencoding::decode(rest).ok()?.into_owned();
    // Each id becomes part of a route, and Effect's router throws on these.
    let no_id = |id: &str| matches!(id, "" | "." | "..");
    if no_id(&rest) {
        return None;
    }
    Some(match kind {
        "mod" | "modpack" => OpenRequest::InstallProject { project_id: rest },
        "version" => OpenRequest::InstallVersion { version_id: rest },
        "server" => OpenRequest::PlayServerProject { project_id: rest },
        "share" => OpenRequest::AcceptInvite { invite_id: rest },
        "approve" => {
            let valid = rest.len() <= 9
                && rest.chars().all(|character| {
                    character.is_ascii_alphanumeric() || character == '-'
                });
            if !valid {
                return None;
            }
            OpenRequest::ApproveCore {
                code: rest.to_uppercase(),
            }
        }
        "hosting" => {
            let (server_id, world_id) = rest.split_once('/')?;
            let world_id = uuid::Uuid::parse_str(world_id).ok()?;
            if no_id(server_id) {
                return None;
            }
            OpenRequest::PlayHostingServer {
                server_id: server_id.to_owned(),
                world_id: world_id.to_string(),
            }
        }
        "launch" => {
            let instance_id = rest.strip_prefix("instance/")?.to_owned();
            if no_id(&instance_id) {
                return None;
            }
            let mut server = None;
            let mut singleplayer_world = None;
            for (key, value) in form_urlencoded::parse(query.as_bytes()) {
                match &*key {
                    "server" => server = Some(value.into_owned()),
                    "singleplayer_world" => {
                        singleplayer_world = Some(value.into_owned());
                    }
                    _ => {}
                }
            }
            if server.is_some() && singleplayer_world.is_some() {
                return None;
            }
            OpenRequest::LaunchInstance {
                instance_id,
                server,
                singleplayer_world,
            }
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_link_becomes_its_request() {
        let rows = [
            (
                "modrinth://mod/sodium",
                Some(OpenRequest::InstallProject {
                    project_id: "sodium".into(),
                }),
            ),
            (
                "amberite://modpack/fabulously-optimized/",
                Some(OpenRequest::InstallProject {
                    project_id: "fabulously-optimized".into(),
                }),
            ),
            (
                "modrinth://version/abc",
                Some(OpenRequest::InstallVersion {
                    version_id: "abc".into(),
                }),
            ),
            (
                "modrinth://share/invite%20one",
                Some(OpenRequest::AcceptInvite {
                    invite_id: "invite one".into(),
                }),
            ),
            (
                "amberite://approve/ab-cd",
                Some(OpenRequest::ApproveCore {
                    code: "AB-CD".into(),
                }),
            ),
            ("amberite://approve/not;a;code", None),
            ("modrinth://share/..", None),
            ("modrinth://launch/instance/?server=play.example.com", None),
            (
                "modrinth://hosting/../0e2ff1f5-7a5b-4b43-9d5c-3f0c3d1b8a11",
                None,
            ),
            (
                "modrinth://launch/instance/one?server=play.example.com",
                Some(OpenRequest::LaunchInstance {
                    instance_id: "one".into(),
                    server: Some("play.example.com".into()),
                    singleplayer_world: None,
                }),
            ),
            (
                "modrinth://launch/instance/one?server=a&singleplayer_world=b",
                None,
            ),
            (
                "modrinth://hosting/core/0b6bdf43-5d5c-4dd2-9f0e-26b2e4b3b5c1",
                Some(OpenRequest::PlayHostingServer {
                    server_id: "core".into(),
                    world_id: "0b6bdf43-5d5c-4dd2-9f0e-26b2e4b3b5c1".into(),
                }),
            ),
            ("modrinth://hosting/core/not-a-world", None),
            ("modrinth://unknown/thing", None),
            ("C:/Downloads/readme.txt", None),
        ];
        for (link, request) in rows {
            assert_eq!(parse(link), request, "{link}");
        }
    }

    #[test]
    fn only_one_caller_takes_a_request() {
        let requests = OpenRequests::default();
        requests.push(OpenRequest::ApproveCore {
            code: "ABCD".into(),
        });
        let id = requests.pending().get()[0].id;

        assert!(requests.take(id));
        assert!(!requests.take(id));
        assert!(requests.pending().get().is_empty());
    }
}
