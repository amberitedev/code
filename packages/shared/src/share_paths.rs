//! Which paths a share may name. Twin of `share-paths.ts`; both run
//! `cases/server-share-carries.json`.

use std::path::{Component, Path};

rsfx::import!({ SERVER_SHARE_FOLDER, SHAREABLE_CONFIG_EXTENSIONS } from "@amberite/contracts/rules");

/// A relative path with `/` separators that stays inside the folder: no empty, `.` or `..`
/// parts, no drive or `\`, and no part ending in a dot or space, which Windows drops. As the
/// content store's `validate_relative`.
pub fn is_safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.contains(['\\', ':'])
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with(['.', ' '])
        })
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

/// Whether a server's owner is shown the file at `path`, relative to the server's folder: any
/// file under `config/` outside hidden folders.
pub fn server_share_reaches(path: &str) -> bool {
    is_safe_relative(path)
        && path.split_once('/').is_some_and(|(root, rest)| {
            root == SERVER_SHARE_FOLDER
                && !rest.split('/').any(|name| name.starts_with('.'))
        })
}

/// Whether a server's share may carry the file at `path`: one it reaches with a config file's
/// extension.
pub fn server_share_carries(path: &str) -> bool {
    server_share_reaches(path)
        && extension(path).is_some_and(|extension| {
            SHAREABLE_CONFIG_EXTENSIONS.contains(&extension.as_str())
        })
}

/// The lowercase extension of the file `path` names, if its name has one.
pub fn extension(path: &str) -> Option<String> {
    let name = path.rsplit('/').next()?;
    let (_, extension) = name.rsplit_once('.')?;
    Some(extension.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        path: String,
        carries: bool,
    }

    #[test]
    fn a_server_share_carries_the_cases_answer() {
        let cases: Vec<Case> = serde_json::from_str(include_str!(
            "../cases/server-share-carries.json"
        ))
        .unwrap();
        for case in cases {
            assert_eq!(
                server_share_carries(&case.path),
                case.carries,
                "{}",
                case.path
            );
        }
    }
}
