//! How a Forge or NeoForge server starts, worked out from what its installer would leave in a
//! server folder, without running it. launcher-meta only says how a client starts.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap};
use std::io::{self, Read, Seek};
use std::path::Path;

use zip::ZipArchive;
use zip::result::ZipError;

use crate::InstallError;
use crate::download::{DownloadError, Downloads, Hash, Source, text};
use crate::meta::minecraft::{Library, VersionManifest};
use crate::meta::profile::{
    Processor, ProfileMetadata, SERVER_CLASSPATH_SEPARATOR, SERVER_JAR,
    SERVER_LIBRARY_DIRECTORY,
};
use crate::meta::util::{Sha1, get_path_from_artifact};

const MAX_INSTALLER_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;

/// What launcher-meta's profile of a build has as a library, with the maven its installer is on.
/// NeoForge for 1.20.1 is called `forge` too.
const BUILDS: [(&str, &str, &str); 3] = [
    (
        "net.minecraftforge",
        "forge",
        "https://maven.minecraftforge.net/",
    ),
    (
        "net.neoforged",
        "forge",
        "https://maven.neoforged.net/releases/",
    ),
    (
        "net.neoforged",
        "neoforge",
        "https://maven.neoforged.net/releases/",
    ),
];

/// Why it is not known how a server starts.
#[derive(Debug, thiserror::Error)]
pub enum InstallerError {
    #[error("launcher-meta does not say which installer it has")]
    NotNamed,
    #[error("{0} publishes no checksum for it")]
    NoChecksum(String),
    #[error("its installer could not be read")]
    Zip(#[from] ZipError),
    #[error("its installer could not be read")]
    Io(#[from] io::Error),
    #[error("its installer has no {0}")]
    Missing(String),
    #[error("{0} in its installer is too large")]
    TooLarge(String),
    #[error("it starts differently on Windows")]
    Windows,
    #[error("the install step {0} writes into the server folder")]
    WritesIntoServer(String),
    #[error("only its installer has {0}")]
    OnlyInInstaller(String),
}

/// One build of Forge or NeoForge.
#[derive(PartialEq, Eq)]
pub(crate) struct Build {
    /// Its folder in a maven, such as `net/neoforged/neoforge/21.1.77`.
    folder: String,
    /// The start of its files' names, such as `neoforge-21.1.77`.
    file: String,
    maven: &'static str,
}

impl Build {
    /// The build that has `libraries`, for the Minecraft version `game`.
    pub fn of(
        libraries: &[Library],
        game: &str,
    ) -> Result<Self, InstallerError> {
        libraries
            .iter()
            .find_map(|library| {
                let mut parts = library.name.split(':');
                let (group, artifact) = (parts.next()?, parts.next()?);
                let mut version = parts.next()?;
                // launcher-meta has betas of 20.2 as `1.20.2-20.2.3-beta`, which no maven does.
                if artifact == "neoforge" {
                    version = version
                        .strip_prefix(game)
                        .and_then(|rest| rest.strip_prefix('-'))
                        .unwrap_or(version);
                }
                let (.., maven) = BUILDS
                    .iter()
                    .find(|(g, a, _)| (*g, *a) == (group, artifact))?;
                Some(Self {
                    folder: format!(
                        "{}/{artifact}/{version}",
                        group.replace('.', "/")
                    ),
                    file: format!("{artifact}-{version}"),
                    maven,
                })
            })
            .ok_or(InstallerError::NotNamed)
    }
}

/// Downloads the installer of `build` into `folder`, and reads from it the Java arguments that
/// start a server, after the host's own, with the `SERVER_*` placeholders.
pub(crate) async fn server_arguments(
    downloads: &impl Downloads,
    folder: &Path,
    build: Build,
    profile: &ProfileMetadata,
    minecraft: &VersionManifest,
) -> Result<Vec<String>, InstallError> {
    let known = known_libraries(profile, minecraft);

    let url = format!(
        "{}{}/{}-installer.jar",
        build.maven, build.folder, build.file
    );
    let source = Source {
        hash: published_hash(downloads, folder, &url).await?,
        url,
        max_bytes: Some(MAX_INSTALLER_BYTES),
    };
    let installer = downloads.fetch(&source, folder, &|_| ()).await?;

    Ok(tokio::task::spawn_blocking(move || {
        let file = std::fs::File::open(&installer)?;
        let mut installer = ZipArchive::new(io::BufReader::new(file))?;
        let (arguments, libraries) =
            placeholders(&java_arguments(&mut installer, &build)?);
        for path in libraries.difference(&known) {
            if installer.index_for_name(&format!("maven/{path}")).is_some() {
                return Err(InstallerError::OnlyInInstaller(path.clone()));
            }
        }
        Ok(arguments)
    })
    .await
    .map_err(|_| DownloadError::Stopped)??)
}

/// The hash published beside `url`. The newest Forge for 1.12.2, 1.14.4 and 1.15.2 has no SHA-256.
async fn published_hash(
    downloads: &impl Downloads,
    folder: &Path,
    url: &str,
) -> Result<Hash, InstallError> {
    let none = || InstallerError::NoChecksum(url.to_owned());
    match text(downloads, format!("{url}.sha256"), folder).await {
        Ok(hash) => {
            let mut bytes = [0; 32];
            hex::decode_to_slice(hash.trim(), &mut bytes)
                .map_err(|_| none())?;
            Ok(Hash::Sha256(bytes))
        }
        Err(DownloadError::NoAnswer { .. }) => {
            let hash = text(downloads, format!("{url}.sha1"), folder).await?;
            let mut bytes = [0; 20];
            hex::decode_to_slice(hash.trim(), &mut bytes)
                .map_err(|_| none())?;
            Ok(Hash::Sha1(Sha1(bytes)))
        }
        Err(error) => Err(error.into()),
    }
}

/// The Java arguments that start the server in a folder its installer ran in.
fn java_arguments<R: Read + Seek>(
    installer: &mut ZipArchive<R>,
    build: &Build,
) -> Result<Vec<String>, InstallerError> {
    let shim = format!("{}-shim.jar", build.file);
    // From Forge 1.17, the installer ships the arguments the server starts with.
    if let Some(unix) = entry(installer, "data/unix_args.txt")? {
        let windows = needed(installer, "data/win_args.txt")?;
        if !same_but_separator(&unix, &windows) {
            return Err(InstallerError::Windows);
        }
        let mut arguments: Vec<String> =
            unix.split_whitespace().map(str::to_owned).collect();
        // Forge 1.20.6 on starts a shim jar that lists its libraries.
        if let Some(index) = arguments.iter().position(|arg| arg == "-jar") {
            let jar = arguments.get(index + 1).unwrap_or(&shim);
            let shimmed = shim_arguments(installer, build, jar)?;
            arguments.truncate(index);
            arguments.extend(shimmed);
        }
        return Ok(arguments);
    }
    // Early Forge 1.20.3 and 1.20.4 ship only the shim.
    if installer
        .index_for_name(&format!("maven/{}/{shim}", build.folder))
        .is_some()
    {
        return shim_arguments(installer, build, &shim);
    }
    // Before 1.17, the server starts from the Forge jar, which names its main class and classpath.
    let path = format!("{}/{}.jar", build.folder, build.file);
    let in_maven = format!("maven/{path}");
    let jar = installer
        .file_names()
        .filter_map(Result::ok)
        .find(|name| {
            *name == in_maven
                || name.ends_with("-universal.jar") && !name.contains('/')
        })
        .map_or_else(|| in_maven.clone(), Cow::into_owned);
    let manifest = manifest(&mut nested(installer, &jar)?)?;
    let classpath = std::iter::once(format!("libraries/{path}"))
        .chain(words(&manifest, "Class-Path"))
        .collect::<Vec<_>>()
        .join(":");
    let main = manifest
        .get("Main-Class")
        .ok_or_else(|| InstallerError::Missing("main class".to_owned()))?;
    Ok(vec!["-cp".to_owned(), classpath, main.clone()])
}

/// What `java -jar` on a Forge shim jar runs: the shim's classpath and listed libraries, then the
/// main class and arguments it names.
fn shim_arguments<R: Read + Seek>(
    installer: &mut ZipArchive<R>,
    build: &Build,
    jar: &str,
) -> Result<Vec<String>, InstallerError> {
    let mut shim = nested(installer, &format!("maven/{}/{jar}", build.folder))?;
    let manifest = manifest(&mut shim)?;
    let list = needed(&mut shim, "bootstrap-shim.list")?;
    let properties: HashMap<_, _> =
        needed(&mut shim, "bootstrap-shim.properties")?
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .collect();
    let classpath = words(&manifest, "Class-Path")
        .chain(list.lines().filter_map(|line| {
            let path = line.split('\t').nth(2)?;
            Some(format!("libraries/{path}"))
        }))
        .collect::<Vec<_>>()
        .join(":");
    let main = properties
        .get("Main-Class")
        .ok_or_else(|| InstallerError::Missing("main class".to_owned()))?;
    Ok(["-cp".to_owned(), classpath, main.clone()]
        .into_iter()
        .chain(words(&properties, "Arguments"))
        .collect())
}

/// The profile's install steps a server runs, with the installer gone: the steps that read it are
/// dropped, and what they extract into the server folder's `libraries/` goes to the shared one.
pub(crate) fn server_steps(
    profile: &ProfileMetadata,
) -> Result<Vec<Processor>, InstallerError> {
    profile
        .processors
        .iter()
        .flatten()
        .filter(|step| {
            step.sides
                .as_ref()
                .is_none_or(|sides| sides.iter().any(|side| side == "server"))
        })
        .filter(|step| !step.args.iter().any(|arg| arg.contains("{INSTALLER}")))
        .map(|step| {
            let mut step = step.clone();
            for arg in &mut step.args {
                *arg = arg.replace("{ROOT}/libraries/", "{LIBRARY_DIR}/");
            }
            if step.args.iter().any(|arg| arg.contains("{ROOT}")) {
                return Err(InstallerError::WritesIntoServer(step.jar));
            }
            Ok(step)
        })
        .collect()
}

/// The paths of the libraries that are downloaded or that an install step makes.
fn known_libraries(
    profile: &ProfileMetadata,
    minecraft: &VersionManifest,
) -> BTreeSet<String> {
    let made = profile.data.iter().flatten().filter_map(|(_, entry)| {
        entry.server.strip_prefix('[')?.strip_suffix(']')
    });
    profile
        .libraries
        .iter()
        .chain(&minecraft.libraries)
        .map(|library| library.name.as_str())
        .chain(made)
        .filter_map(|name| get_path_from_artifact(name).ok())
        .collect()
}

/// Whether the Windows arguments are the Unix ones with `;` for `:`. Some lists use `;` in both.
fn same_but_separator(unix: &str, windows: &str) -> bool {
    let plain = |arguments: &str| {
        arguments
            .split_whitespace()
            .map(|argument| argument.replace(':', ";"))
            .collect::<Vec<_>>()
    };
    plain(unix) == plain(windows)
}

/// The arguments with the paths into a server folder's `libraries/` and its vanilla jar made
/// placeholders, and the library paths they have.
fn placeholders(arguments: &[String]) -> (Vec<String>, BTreeSet<String>) {
    let mut libraries = BTreeSet::new();
    let arguments = arguments
        .iter()
        .map(|argument| {
            let (key, value) = match argument.split_once('=') {
                Some((key, value)) if key.starts_with("-D") => {
                    (&argument[..=key.len()], value)
                }
                _ => ("", argument.as_str()),
            };
            let mut changed = false;
            let parts: Vec<String> = value
                .split(':')
                .map(|part| {
                    let placed = if part == "libraries" {
                        SERVER_LIBRARY_DIRECTORY.to_owned()
                    } else if let Some(path) = part.strip_prefix("libraries/") {
                        libraries.insert(path.to_owned());
                        format!("{SERVER_LIBRARY_DIRECTORY}/{path}")
                    } else if part.starts_with("minecraft_server.")
                        && part.ends_with(".jar")
                    {
                        SERVER_JAR.to_owned()
                    } else {
                        return part.to_owned();
                    };
                    changed = true;
                    placed
                })
                .collect();
            if changed {
                format!("{key}{}", parts.join(SERVER_CLASSPATH_SEPARATOR))
            } else {
                argument.clone()
            }
        })
        .collect();
    (arguments, libraries)
}

fn nested<R: Read + Seek>(
    installer: &mut ZipArchive<R>,
    jar: &str,
) -> Result<ZipArchive<io::Cursor<Vec<u8>>>, InstallerError> {
    let bytes = bytes(installer, jar)?
        .ok_or_else(|| InstallerError::Missing(jar.to_owned()))?;
    Ok(ZipArchive::new(io::Cursor::new(bytes))?)
}

fn needed<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<String, InstallerError> {
    entry(archive, name)?
        .ok_or_else(|| InstallerError::Missing(name.to_owned()))
}

fn entry<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Option<String>, InstallerError> {
    bytes(archive, name)?
        .map(String::from_utf8)
        .transpose()
        .map_err(|error| {
            io::Error::new(io::ErrorKind::InvalidData, error).into()
        })
}

fn bytes<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Option<Vec<u8>>, InstallerError> {
    let file = match archive.by_name(name) {
        Ok(file) => file,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_ENTRY_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_ENTRY_BYTES {
        return Err(InstallerError::TooLarge(name.to_owned()));
    }
    Ok(Some(bytes))
}

fn words<'a>(
    attributes: &'a HashMap<String, String>,
    key: &str,
) -> impl Iterator<Item = String> + 'a {
    attributes
        .get(key)
        .into_iter()
        .flat_map(|value| value.split_whitespace().map(str::to_owned))
}

/// The main section of a jar's manifest.
fn manifest<R: Read + Seek>(
    jar: &mut ZipArchive<R>,
) -> Result<HashMap<String, String>, InstallerError> {
    Ok(manifest_attributes(&needed(jar, "META-INF/MANIFEST.MF")?))
}

/// A line that starts with a space continues the one before it.
fn manifest_attributes(text: &str) -> HashMap<String, String> {
    let mut lines: Vec<String> = Vec::new();
    for line in text.lines().take_while(|line| !line.is_empty()) {
        match (line.strip_prefix(' '), lines.last_mut()) {
            (Some(rest), Some(last)) => last.push_str(rest),
            _ => lines.push(line.to_owned()),
        }
    }
    lines
        .iter()
        .filter_map(|line| line.split_once(": "))
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect()
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use zip::write::SimpleFileOptions;

    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn server_folder_paths_become_placeholders() {
        // Shapes from real installers: a module path, a -D classpath, a plain option, and the
        // classpath an old Forge jar's manifest names.
        let (arguments, libraries) = placeholders(&strings(&[
            "-p",
            "libraries/cpw/a.jar:libraries/org/b.jar",
            "--add-opens",
            "java.base/java.util.jar=cpw.mods.securejarhandler",
            "-DignoreList=a.jar,b.jar",
            "-DlibraryDirectory=libraries",
            "-DlegacyClassPath=libraries/net/c.jar",
            "-cp",
            "libraries/net/forge.jar:minecraft_server.1.7.10.jar",
            "cpw.mods.fml.relauncher.ServerLaunchWrapper",
        ]));
        assert_eq!(
            arguments,
            strings(&[
                "-p",
                "${library_directory}/cpw/a.jar${classpath_separator}${library_directory}/org/b.jar",
                "--add-opens",
                "java.base/java.util.jar=cpw.mods.securejarhandler",
                "-DignoreList=a.jar,b.jar",
                "-DlibraryDirectory=${library_directory}",
                "-DlegacyClassPath=${library_directory}/net/c.jar",
                "-cp",
                "${library_directory}/net/forge.jar${classpath_separator}${server_jar}",
                "cpw.mods.fml.relauncher.ServerLaunchWrapper",
            ])
        );
        assert_eq!(
            libraries.into_iter().collect::<Vec<_>>(),
            ["cpw/a.jar", "net/c.jar", "net/forge.jar", "org/b.jar"]
        );
    }

    #[test]
    fn a_build_has_the_name_its_maven_has() {
        for (library, game, file) in [
            (
                "net.minecraftforge:forge:1.20.1-47.4.0:universal",
                "1.20.1",
                "forge-1.20.1-47.4.0",
            ),
            (
                "net.neoforged:forge:1.20.1-47.1.57:universal",
                "1.20.1",
                "forge-1.20.1-47.1.57",
            ),
            (
                "net.neoforged:neoforge:1.20.2-20.2.3-beta:universal",
                "1.20.2",
                "neoforge-20.2.3-beta",
            ),
            (
                "net.neoforged:neoforge:21.1.77:universal",
                "1.21.1",
                "neoforge-21.1.77",
            ),
        ] {
            let library: Library =
                serde_json::from_value(serde_json::json!({"name": library}))
                    .unwrap();
            assert_eq!(Build::of(&[library], game).unwrap().file, file);
        }
    }

    fn jar(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut jar = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        for (name, bytes) in files {
            jar.start_file(*name, SimpleFileOptions::default()).unwrap();
            jar.write_all(bytes).unwrap();
        }
        jar.finish().unwrap().into_inner()
    }

    #[test]
    fn a_server_starts_from_what_its_installer_has() {
        let shim = jar(&[
            ("META-INF/MANIFEST.MF", b"Class-Path: libraries/boot.jar\n"),
            ("bootstrap-shim.list", b"hash\ta:b:1\ta/b.jar\n"),
            (
                "bootstrap-shim.properties",
                b"Main-Class=a.Boot\nArguments=--target server\n",
            ),
        ]);
        let old = jar(&[(
            "META-INF/MANIFEST.MF",
            b"Main-Class: a.Main\nClass-Path: libraries/c.jar minecraft_server.1.0.jar\n",
        )]);
        let arguments = b"-Xa=b -jar forge-1.0-9-shim.jar";
        let shim_path =
            "maven/net/minecraftforge/forge/1.0-9/forge-1.0-9-shim.jar";
        let jar_path = "maven/net/minecraftforge/forge/1.0-9/forge-1.0-9.jar";
        let shimmed: &[&str] = &[
            "-cp",
            "libraries/boot.jar:libraries/a/b.jar",
            "a.Boot",
            "--target",
            "server",
        ];
        let from_forge: &[&str] = &[
            "-cp",
            "libraries/net/minecraftforge/forge/1.0-9/forge-1.0-9.jar:libraries/c.jar:minecraft_server.1.0.jar",
            "a.Main",
        ];
        for (files, expected) in [
            (
                jar(&[
                    ("data/unix_args.txt", arguments),
                    ("data/win_args.txt", arguments),
                    (shim_path, &shim),
                ]),
                [&["-Xa=b"], shimmed].concat(),
            ),
            (jar(&[(shim_path, &shim)]), shimmed.to_vec()),
            (jar(&[(jar_path, &old)]), from_forge.to_vec()),
            (
                jar(&[("forge-1.0-9-universal.jar", &old)]),
                from_forge.to_vec(),
            ),
        ] {
            let library: Library = serde_json::from_value(
                serde_json::json!({"name": "net.minecraftforge:forge:1.0-9"}),
            )
            .unwrap();
            let build = Build::of(&[library], "1.0").unwrap();
            let mut installer =
                ZipArchive::new(io::Cursor::new(files)).unwrap();
            assert_eq!(
                java_arguments(&mut installer, &build).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn windows_arguments_differ_only_by_the_separator() {
        for (unix, windows, same) in [
            ("-p a.jar:b.jar Main", "-p a.jar;b.jar Main", true),
            // Early NeoForge 1.20.1 writes this list with `;` in both files.
            ("-Dlist=a.jar;b.jar Main", "-Dlist=a.jar;b.jar Main", true),
            ("-p a.jar:b.jar Main", "-p a.jar;c.jar Main", false),
            ("-p a.jar Main", "-p a.jar Main --extra", false),
        ] {
            assert_eq!(same_but_separator(unix, windows), same, "{unix}");
        }
    }

    #[test]
    fn server_steps_need_no_installer_and_write_to_the_shared_store() {
        let profile = |steps: serde_json::Value| -> ProfileMetadata {
            serde_json::from_value(serde_json::json!({
                "id": "1.21.10-21.10.64",
                "inheritsFrom": "1.21.10",
                "releaseTime": "2025-10-07T00:00:00Z",
                "time": "2025-10-07T00:00:00Z",
                "type": "release",
                "libraries": [],
                "processors": steps
            }))
            .unwrap()
        };
        // Shapes from NeoForge 21.10's profile.
        let steps = server_steps(&profile(serde_json::json!([
            {"jar": "a:extract:1", "classpath": [], "sides": ["server"], "args": ["--archive", "{INSTALLER}", "--to", "{ROOT}/run.sh"]},
            {"jar": "a:split:1", "classpath": [], "sides": ["client"], "args": ["--input", "{MINECRAFT_JAR}"]},
            {"jar": "a:patch:1", "classpath": [], "args": ["--output", "{PATCHED}", "--extract-libraries-to", "{ROOT}/libraries/"]}
        ])))
        .unwrap();
        assert_eq!(
            steps
                .iter()
                .map(|step| (step.jar.as_str(), step.args.join(" ")))
                .collect::<Vec<_>>(),
            [(
                "a:patch:1",
                "--output {PATCHED} --extract-libraries-to {LIBRARY_DIR}/"
                    .to_owned()
            )]
        );
        assert!(
            server_steps(&profile(serde_json::json!([
                {"jar": "a:write:1", "classpath": [], "args": ["--to", "{ROOT}/server.properties"]}
            ])))
            .is_err()
        );
    }

    #[test]
    fn manifests_join_continued_lines() {
        let text = "Manifest-Version: 1.0\r\nClass-Path: libraries/a.jar libr\r\n aries/b.jar\r\nMain-Class: a.Main\r\n\r\nName: other\r\nMain-Class: b.Main\r\n";
        let attributes = manifest_attributes(text);
        assert_eq!(attributes["Class-Path"], "libraries/a.jar libraries/b.jar");
        assert_eq!(attributes["Main-Class"], "a.Main");
    }
}
