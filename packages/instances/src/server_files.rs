//! What the files in a server's folder mean: which ones are the server's own, and its world.

use std::io::Read;

use copal_files::{Folder, clean, fold_case};

pub const PROPERTIES: &str = "server.properties";

/// Whether the file at `path` names who may join a server or run it, or says whose account a name
/// is. Minecraft takes the text ones in at its next start, whatever version it is.
pub fn is_player_list(path: &str) -> bool {
    [
        "ops.json",
        "ops.txt",
        "whitelist.json",
        "white-list.txt",
        "banned-players.json",
        "banned-players.txt",
        "banned-ips.json",
        "banned-ips.txt",
        "usercache.json",
    ]
    .iter()
    .any(|file| is_named(path, file))
}

/// Whether the file at `path` decides how a server runs, or who may join it or run commands. No
/// share writes or removes one. A server's pack may bring a `permissions.yml`, which Paper reads, to a
/// server that has none.
pub fn is_never_shared(path: &str) -> bool {
    is_player_list(path)
        || is_settings(path)
        || is_named(path, "permissions.yml")
}

fn is_settings(path: &str) -> bool {
    [PROPERTIES, "eula.txt"]
        .iter()
        .any(|file| is_named(path, file))
}

/// Whether `path` is the file called `name` or would be inside it, also by a short name Windows may
/// give it: `banned-players.json` can be `BANNED~1.JSO`, or `BA1B2C~1.JSO` when others took those.
fn is_named(path: &str, name: &str) -> bool {
    let (path, name) = (fold_case(path), fold_case(name));
    let path = path.split('/').next().unwrap_or_default();
    path == name || is_short_name(path, &name)
}

fn is_short_name(path: &str, name: &str) -> bool {
    let parts = || {
        let (stem, extension) = path.rsplit_once('.')?;
        let (start, number) = stem.split_once('~')?;
        let (name, long_extension) = name.rsplit_once('.')?;
        let is_short_already = name.len() <= 8 && long_extension.len() <= 3;
        Some(
            !is_short_already
                && stem.len() <= 8
                && !number.is_empty()
                && number.bytes().all(|byte| byte.is_ascii_digit())
                && start.chars().take(2).eq(name.chars().take(2))
                && extension.chars().eq(long_extension.chars().take(3)),
        )
    };
    parts().unwrap_or(false)
}

/// Files that belong to the server, not to its content: settings, the operator and ban lists,
/// the EULA, and the worlds. Pack overrides and uploads never replace them; the App edits them
/// on purpose through the file and properties routes. Matched without case, because Windows does.
///
/// Whether a server-owned file is at `path` for a server whose world is `level_name`. Compared
/// without case on every OS: protecting `World/` on Linux too costs nothing.
pub fn is_server_owned(path: &str, level_name: &str) -> bool {
    is_player_list(path) || is_settings(path) || is_in_level(path, level_name)
}

/// Whether `path` is in a folder of the world `level_name`, its nether and its end included, or is
/// one.
pub fn is_in_level(path: &str, level_name: &str) -> bool {
    let path = fold_case(path);
    let level = level_name.trim_matches('/');
    [
        level.to_owned(),
        format!("{level}_nether"),
        format!("{level}_the_end"),
    ]
    .iter()
    .map(|world| fold_case(world))
    .any(|world| path == world || path.starts_with(&format!("{world}/")))
}

/// The key of a `server.properties` line, or `None` for comments and blank lines.
pub fn property_key(line: &str) -> Option<&str> {
    let line = line.trim_start();
    if line.is_empty() || line.starts_with(['#', '!']) {
        return None;
    }
    let end = line.find(['=', ':']).unwrap_or(line.len());
    Some(line[..end].trim_end())
}

/// The world folder `server.properties` names, `world` by default. At most 1 MB of it is read.
pub fn level_name(folder: &Folder) -> String {
    let properties = folder.open_file(PROPERTIES).ok().flatten();
    let properties = properties.and_then(|file| {
        let mut text = Vec::new();
        file.take(1024 * 1024).read_to_end(&mut text).ok()?;
        Some(text)
    });
    level_name_in(&properties.unwrap_or_default())
}

/// The world folder these bytes of a `server.properties` name, `world` by default. An old one can be
/// in Latin-1.
pub fn level_name_in(properties: &[u8]) -> String {
    String::from_utf8_lossy(properties)
        .lines()
        .find(|line| property_key(line) == Some("level-name"))
        .and_then(|line| clean(line.split_once(['=', ':'])?.1.trim()).ok())
        .unwrap_or_else(|| "world".into())
}

/// [`level_name`] of the server whose folder is at `path`, `world` when it cannot be opened.
pub fn level_name_at(path: &std::path::Path) -> String {
    Folder::open(path)
        .map_or_else(|_| "world".into(), |folder| level_name(&folder))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_owned_files_and_worlds_are_denied() {
        for owned in [
            "server.properties",
            "Server.Properties",
            "ops.json",
            "whitelist.json",
            "banned-players.json",
            "banned-ips.json",
            "eula.txt",
            "BANNED~1.JSO",
            "wh1a2b~1.jso",
            "SERVER~1.PRO",
            "ops.json/a.txt",
            "world",
            "world/level.dat",
            "world_nether/DIM-1/region/r.0.0.mca",
            "world_the_end/level.dat",
        ] {
            assert!(is_server_owned(owned, "world"), "{owned}");
        }
        for content in [
            "mods/a.jar",
            "config/server.properties",
            "worldedit/config.yml",
            "world2/level.dat",
            "plugins/ops.json",
            "backup~old.txt",
        ] {
            assert!(!is_server_owned(content, "world"), "{content}");
        }
        assert!(is_server_owned("Survival/level.dat", "survival"));
        // Folded the way Windows and macOS fold names, not only ASCII.
        assert!(is_server_owned("w\u{f6}rld/level.dat", "W\u{d6}RLD"));
        assert!(is_server_owned("SERVER.PROPERTIES", "world"));
        assert!(!is_server_owned("world/level.dat", "survival"));
    }

    #[test]
    fn the_level_name_comes_from_server_properties() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(level_name_at(dir.path()), "world");
        std::fs::write(
            dir.path().join("server.properties"),
            "motd=x\nlevel-name=Survival\n",
        )
        .unwrap();
        assert_eq!(level_name_at(dir.path()), "Survival");
        std::fs::write(
            dir.path().join("server.properties"),
            "level-name=../../db\n",
        )
        .unwrap();
        assert_eq!(level_name_at(dir.path()), "world");
    }
}
