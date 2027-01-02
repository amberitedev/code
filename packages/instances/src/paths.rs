use crate::addon_files::{is_scannable_project_file, server_addon_type};
use itertools::Itertools;
use std::path::{Component, Path, PathBuf};

/// Why a path cannot be one of an instance's folder or of a file in it.
#[derive(Debug, thiserror::Error)]
pub enum PathError {
    #[error("invalid instance-relative path {0:?}")]
    Relative(String),
    #[error("invalid instance folder path {0:?}")]
    Folder(String),
    #[error(
        "“{0}” is a link to somewhere else, or a file. Amberite changes nothing behind a link: put a normal folder there and try again"
    )]
    NotAFolder(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn validate_relative(path: &str) -> Result<(), PathError> {
    if path.is_empty()
        || path.contains('\\')
        || path.contains(':')
        || path.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.ends_with('.')
                || part.ends_with(' ')
        })
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(PathError::Relative(path.to_owned()));
    }
    Ok(())
}

pub fn validate_instance_path(path: &str) -> Result<(), PathError> {
    // Legacy instance names can end in dots or spaces; preserve their on-disk path.
    let normalized = path
        .split('/')
        .map(|part| part.trim_end_matches(['.', ' ']))
        .join("/");
    validate_relative(&normalized)
        .map_err(|_| PathError::Folder(path.to_owned()))
}

pub fn is_managed_content_path(path: &str) -> bool {
    if validate_relative(path).is_err() {
        return false;
    }
    let Some((directory, filename)) = path.split('/').collect_tuple() else {
        return false;
    };
    let extension = Path::new(filename.trim_end_matches(".disabled"))
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    match directory {
        "mods" => extension.eq_ignore_ascii_case("jar"),
        "resourcepacks" | "shaderpacks" | "datapacks" => {
            extension.eq_ignore_ascii_case("zip")
                || extension.eq_ignore_ascii_case("jar")
        }
        _ => false,
    }
}

/// Whether the file at `path` is content of an instance or a server, whose plugins and world data
/// packs are content too.
pub fn is_content_path(path: &str) -> bool {
    is_managed_content_path(path)
        || (validate_relative(path).is_ok()
            && server_addon_type(path)
                .is_some_and(|kind| is_scannable_project_file(kind, path)))
}

pub fn relative_link(source: &Path, parent: &Path) -> PathBuf {
    if source.components().next() != parent.components().next() {
        return source.to_path_buf();
    }
    pathdiff::diff_paths(source, parent).unwrap_or_else(|| source.to_path_buf())
}

pub fn normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            part => normalized.push(part.as_os_str()),
        }
    }
    normalized
}

use crate::InstanceFile;

pub fn content_file_path(file: &InstanceFile) -> String {
    file_path_on_disk(&file.relative_path, file.enabled)
}

pub fn file_path_on_disk(relative_path: &str, enabled: bool) -> String {
    let canonical = relative_path.trim_end_matches(".disabled");
    if enabled {
        canonical.to_string()
    } else {
        format!("{canonical}.disabled")
    }
}

/// The folders `path` is in, outermost first.
pub fn folders_of(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/').map(|(end, _)| &path[..end])
}

/// Where the file at `path` is while it is on, or turned off. Only an addon can be off: in the name of
/// any other file, `.disabled` is a part like the rest.
pub fn place_on_disk(path: &str, on: bool) -> String {
    if is_content_path(path.trim_end_matches(".disabled")) {
        file_path_on_disk(path, on)
    } else {
        path.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::is_content_path;

    #[test]
    fn only_content_files_can_be_changed_as_content() {
        for path in [
            "mods/a.jar",
            "plugins/a.jar.disabled",
            "world/datapacks/a.zip",
        ] {
            assert!(is_content_path(path), "{path}");
        }
        for path in [
            "plugins/config.yml",
            "world/datapacks/notes.txt",
            "../plugins/a.jar",
        ] {
            assert!(!is_content_path(path), "{path}");
        }
    }
}
