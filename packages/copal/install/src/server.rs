//! What Java is started with to run a server.

use itertools::Itertools;

use crate::folders::Folders;
use crate::library::{canonical, class_paths};
use crate::loaders::Loader;
use crate::meta::profile::{
    SERVER_CLASSPATH_SEPARATOR, SERVER_JAR, SERVER_LIBRARY_DIRECTORY,
};
use crate::platform::classpath_separator;
use crate::version::ResolvedVersion;
use crate::{InstallError, paper};

const FABRIC_MAIN: &str = "net.fabricmc.loader.impl.launch.knot.KnotServer";
const QUILT_MAIN: &str = "org.quiltmc.loader.impl.launch.knot.KnotServer";
const NO_WINDOW: &str = "--nogui";

/// The arguments of an installed server on `game_version`, without the ones that choose its memory.
/// `loader` is `None` for a server without one.
pub fn arguments(
    folders: &Folders,
    game_version: &str,
    version: &ResolvedVersion,
    loader: Option<Loader>,
    java_arch: &str,
) -> Result<Vec<String>, InstallError> {
    let server_jar = canonical(&folders.server_jar(game_version))?;
    let main = match loader {
        None => return Ok(jar_arguments(server_jar)),
        Some(Loader::Fabric) => FABRIC_MAIN,
        Some(Loader::Quilt) => QUILT_MAIN,
        Some(Loader::Forge | Loader::NeoForge) => {
            let arguments =
                version.server_arguments.as_ref().ok_or_else(|| {
                    InstallError::NoServerProfile(version.id.to_string())
                })?;
            let libraries = canonical(&folders.libraries())?;
            return Ok(arguments
                .iter()
                .map(|argument| {
                    argument
                        .replace(SERVER_LIBRARY_DIRECTORY, &libraries)
                        .replace(
                            SERVER_CLASSPATH_SEPARATOR,
                            classpath_separator(java_arch),
                        )
                        .replace(SERVER_JAR, &server_jar)
                })
                .chain([NO_WINDOW.to_owned()])
                .collect());
        }
    };
    let libraries =
        class_paths(&folders.libraries(), &version.libraries, java_arch, true)?;
    let class_path = std::iter::once(server_jar)
        .chain(
            libraries
                .into_iter()
                .map(|path| path.to_string_lossy().into_owned()),
        )
        .unique()
        .join(classpath_separator(java_arch));
    Ok(["-cp", &class_path, main, NO_WINDOW]
        .map(str::to_owned)
        .into())
}

/// The arguments of a server on Paper `build`, which starts from Paper's own jar.
pub fn paper_arguments(
    folders: &Folders,
    game_version: &str,
    build: &str,
) -> Result<Vec<String>, InstallError> {
    let jar = paper::jar(folders, game_version, build)?;
    if !jar.is_file() {
        return Err(InstallError::NoPaperJar {
            build: build.to_owned(),
            game_version: game_version.to_owned(),
        });
    }
    Ok(jar_arguments(jar.to_string_lossy().into_owned()))
}

fn jar_arguments(jar: String) -> Vec<String> {
    vec!["-jar".to_owned(), jar, NO_WINDOW.to_owned()]
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use serde_json::json;

    use super::*;

    const JAVA_ARCH: &str = std::env::consts::ARCH;
    const SEPARATOR: &str = if cfg!(windows) { ";" } else { ":" };

    /// A server on 1.21.1 in `folder`, with one library for another system and one listed twice.
    fn installed(folder: &Path) -> (Folders, ResolvedVersion, Vec<String>) {
        let folders = Folders::new(folder);
        let library = |name: &str, rules| json!({"name": name, "rules": rules});
        let other = if cfg!(windows) { "osx" } else { "windows" };
        let version = serde_json::from_value(json!({
            "assetIndex": {"id": "17", "sha1": "0".repeat(40), "size": 1, "totalSize": 1, "url": "https://mojang.test/17.json"},
            "assets": "17",
            "downloads": {},
            "id": "1.21.1-0.16.14",
            "libraries": [
                library("org.ow2.asm:asm:9.8", json!([])),
                library("net.fabricmc:intermediary:1.21.1", json!([{"action": "allow"}])),
                library("org.lwjgl:lwjgl:3.3.3", json!([{"action": "allow", "os": {"name": other}}])),
                library("org.ow2.asm:asm:9.8", json!([])),
            ],
            "mainClass": "net.fabricmc.loader.impl.launch.knot.KnotClient",
            "minimumLauncherVersion": 21,
            "releaseTime": "2024-08-08T12:24:45Z",
            "time": "2024-08-08T12:24:45Z",
            "type": "release",
        }))
        .unwrap();
        let libraries = folders.libraries();
        let files: [PathBuf; 3] = [
            folders.server_jar("1.21.1"),
            libraries.join("org/ow2/asm/asm/9.8/asm-9.8.jar"),
            libraries.join(
                "net/fabricmc/intermediary/1.21.1/intermediary-1.21.1.jar",
            ),
        ];
        let files = files.map(|file| {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "").unwrap();
            canonical(&file).unwrap()
        });
        (folders, version, files.into())
    }

    #[test]
    fn a_server_without_a_loader_starts_from_its_jar() {
        let folder = tempfile::tempdir().unwrap();
        let (folders, version, files) = installed(folder.path());
        assert_eq!(
            arguments(&folders, "1.21.1", &version, None, JAVA_ARCH).unwrap(),
            ["-jar", &files[0], "--nogui"]
        );
    }

    #[test]
    fn a_fabric_server_starts_knot_with_the_server_jar_first() {
        let folder = tempfile::tempdir().unwrap();
        let (folders, version, files) = installed(folder.path());
        let fabric = Some(Loader::Fabric);
        assert_eq!(
            arguments(&folders, "1.21.1", &version, fabric, JAVA_ARCH).unwrap(),
            ["-cp", &files.join(SEPARATOR), FABRIC_MAIN, "--nogui"]
        );
    }

    #[test]
    fn a_forge_server_starts_as_its_profile_says() {
        let folder = tempfile::tempdir().unwrap();
        let (folders, mut version, files) = installed(folder.path());
        let forge = Some(Loader::Forge);
        assert!(matches!(
            arguments(&folders, "1.21.1", &version, forge, JAVA_ARCH),
            Err(InstallError::NoServerProfile(id)) if id == "1.21.1-0.16.14"
        ));

        version.server_arguments = Some(vec![
            "-cp".to_owned(),
            "${library_directory}/a.jar${classpath_separator}${server_jar}"
                .to_owned(),
            "-DlibraryDirectory=${library_directory}".to_owned(),
            "Main".to_owned(),
        ]);
        let libraries = canonical(&folders.libraries()).unwrap();
        assert_eq!(
            arguments(&folders, "1.21.1", &version, forge, JAVA_ARCH).unwrap(),
            [
                "-cp",
                &format!("{libraries}/a.jar{SEPARATOR}{}", files[0]),
                &format!("-DlibraryDirectory={libraries}"),
                "Main",
                "--nogui",
            ]
        );
    }
}
