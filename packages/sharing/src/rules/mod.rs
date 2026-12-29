//! Which files a share may carry besides its content set, decided once for the App and Core.
//!
//! A [`ShareScope`] says where the files come from. A file the scope *reaches* is one the owner
//! is shown, by its path in the instance or server folder. It is *blocked* when the share still
//! refuses it for what it is: an executable, by its name or by its leading bytes, or on a server
//! anything but a config file. Both sides list blocked files, so the UI can say why they cannot
//! be picked, and both refuse them in a push.
//!
//! The server's rules are [`shared::share_paths`], which TypeScript runs too.

mod listing;

pub use listing::{
    DiskFolder, FolderEntry, ShareFolder, ShareableFile, ShareableFiles,
    list_shareable,
};

rsfx::import!({ ContentType } from "@amberite/contracts/engine");
rsfx::import!({ SERVER_SHARE_FOLDER } from "@amberite/contracts/rules");
use shared::content::content_type_name;
use shared::share_paths::{
    extension, is_safe_relative, server_share_carries, server_share_reaches,
};

/// The manifest type of a single file the owner picked, named by its path.
pub const CONFIG_FILE_TYPE: &str = "config";
/// Leading bytes of each file passed to [`is_executable_content`].
pub const SCAN_HEAD_SIZE: usize = 8192;
/// The folder of each content type an instance or server folder holds. Plugins and modpacks have
/// none.
const CONTENT_FOLDERS: [(ContentType, &str); 4] = [
    (ContentType::Mod, "mods"),
    (ContentType::Datapack, "datapacks"),
    (ContentType::Resourcepack, "resourcepacks"),
    (ContentType::Shader, "shaderpacks"),
];

/// Extensions of executables, scripts and installers, which no share carries.
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe", "dll", "msi", "msix", "com", "scr", "cpl", "sys", "bat", "cmd",
    "ps1", "psm1", "vbs", "vbe", "jse", "wsf", "wsh", "hta", "lnk", "reg",
    "sh", "bash", "zsh", "command", "app", "dylib", "so", "appimage", "apk",
    "deb", "rpm", "dmg", "pkg", "class",
];

/// Where a share's picked files come from.
#[derive(Clone, Copy, Debug)]
pub enum ShareScope {
    /// An App instance: any path its `.mrpack` export would include, as `exportable` decides
    /// (app-lib's `export_mrpack::is_exportable_path`), outside the content folders, whose
    /// files the content set shares.
    Instance { exportable: fn(&str) -> bool },
    /// A Core's server: config files under `config/`.
    Server,
}

impl ShareScope {
    /// Whether the scope reaches the file at `path`, so the owner is shown it.
    pub fn reaches(self, path: &str) -> bool {
        match self {
            Self::Instance { exportable } => {
                is_safe_relative(path)
                    && exportable(path)
                    && path
                        .split_once('/')
                        .is_none_or(|(root, _)| !is_content_folder(root))
            }
            Self::Server => server_share_reaches(path),
        }
    }

    /// Whether a walk of the folder should enter the directory at `path`.
    pub fn enters(self, path: &str) -> bool {
        match self {
            Self::Instance { exportable } => {
                exportable(path) && !is_content_folder(path)
            }
            Self::Server => {
                path == SERVER_SHARE_FOLDER
                    || path
                        .strip_prefix(SERVER_SHARE_FOLDER)
                        .is_some_and(|rest| rest.starts_with('/'))
            }
        }
    }

    /// Whether a share may carry the file at `path`, judged by its path alone. Files the scope
    /// reaches but does not carry are listed as blocked.
    pub fn carries(self, path: &str) -> bool {
        match self {
            Self::Instance { .. } => {
                self.reaches(path) && !is_executable_name(path)
            }
            Self::Server => server_share_carries(path),
        }
    }

    /// Whether the file at `path`, whose leading bytes (up to [`SCAN_HEAD_SIZE`]) are `head`,
    /// is listed as blocked.
    pub fn blocked(self, path: &str, head: &[u8]) -> bool {
        !self.carries(path) || is_executable_content(head)
    }
}

/// Whether a file's leading bytes are an executable, script or installer, as the shared
/// instances backend checks uploads.
pub fn is_executable_content(head: &[u8]) -> bool {
    infer::get(head).is_some_and(|kind| match kind.matcher_type() {
        infer::MatcherType::App => {
            !matches!(kind.extension(), "der" | "pem" | "obj" | "bc")
        }
        _ => matches!(
            kind.extension(),
            "sh" | "msi" | "cab" | "deb" | "rpm" | "crx"
        ),
    })
}

/// Whether `path` names an executable, script or installer by its extension.
pub fn is_executable_name(path: &str) -> bool {
    extension(path).is_some_and(|extension| {
        EXECUTABLE_EXTENSIONS.contains(&extension.as_str())
    })
}

/// The content type with a folder that `name` names, by its manifest type (`shader`) or its
/// folder (`shaderpacks`).
pub(crate) fn content_type(name: &str) -> Option<ContentType> {
    CONTENT_FOLDERS
        .into_iter()
        .find(|(content_type, folder)| {
            content_type_name(content_type) == name || *folder == name
        })
        .map(|(content_type, _)| content_type)
}

/// The folder content of `content_type` goes in.
pub(crate) fn content_folder(
    content_type: ContentType,
) -> Option<&'static str> {
    CONTENT_FOLDERS
        .into_iter()
        .find(|(listed, _)| *listed == content_type)
        .map(|(_, folder)| folder)
}

/// Whether a share carries content of `content_type`: never a plugin, which runs only on the
/// server, or a modpack, which is not content.
pub fn shares_content(content_type: ContentType) -> bool {
    content_folder(content_type).is_some()
}

fn is_content_folder(path: &str) -> bool {
    CONTENT_FOLDERS.iter().any(|(_, folder)| *folder == path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exportable(path: &str) -> bool {
        path != "profile.json"
    }

    const INSTANCE: ShareScope = ShareScope::Instance { exportable };

    #[test]
    fn a_server_shares_config_files_only() {
        let server = ShareScope::Server;
        assert!(server.carries("config/a.toml"));
        assert!(server.carries("config/mod/b.JSON"));
        assert!(!server.reaches("config"));
        assert!(!server.reaches("mods/a.toml"));
        assert!(!server.reaches("config/.hidden/a.toml"));
        assert!(!server.reaches("config/a.toml."));
        assert!(server.reaches("config/a.jar"));
        assert!(!server.carries("config/a.jar"));
        assert!(server.enters("config/sub"));
        assert!(!server.enters("configs"));
    }

    #[test]
    fn an_instance_shares_exportable_files_outside_content_folders() {
        assert!(INSTANCE.carries("options.txt"));
        assert!(INSTANCE.carries("config/a.toml"));
        assert!(!INSTANCE.reaches("profile.json"));
        assert!(!INSTANCE.reaches("mods/a.jar"));
        assert!(!INSTANCE.enters("mods"));
        assert!(INSTANCE.reaches("tool.exe"));
        assert!(!INSTANCE.carries("tool.exe"));
        assert!(!INSTANCE.reaches("../a.txt"));
    }

    #[test]
    fn content_types_are_named_by_type_or_folder() {
        assert_eq!(content_type("shader"), Some(ContentType::Shader));
        assert_eq!(content_type("shaderpacks"), Some(ContentType::Shader));
        assert_eq!(content_folder(ContentType::Datapack), Some("datapacks"));
        assert_eq!(content_type("plugin"), None);
        assert_eq!(content_folder(ContentType::Modpack), None);
        assert!(!shares_content(ContentType::Plugin));
        assert!(shares_content(ContentType::Mod));
    }

    #[test]
    fn executables_are_blocked_by_their_bytes() {
        assert!(INSTANCE.blocked("options.txt", b"MZ\x90\x00\x03\x00\x00\x00"));
        assert!(!INSTANCE.blocked("options.txt", b"fov:90"));
    }
}
