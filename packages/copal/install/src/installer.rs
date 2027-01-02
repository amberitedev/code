//! How a Forge or NeoForge server starts, worked out from what its installer would leave in a server
//! folder. The installer is only read, never run.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{self, Cursor, Read};
use std::path::Path;

use serde::Deserialize;
use zip::ZipArchive;
use zip::result::ZipError;

use crate::InstallError;
use crate::download::{
    DownloadError, Downloads, Hash, MAX_BYTES, Source, bytes, json,
};
use crate::loaders::Loader;
use crate::meta::minecraft::{Library, VersionManifest};
use crate::meta::profile::{
    Processor, ProfileMetadata, SERVER_CLASSPATH_SEPARATOR, SERVER_JAR,
    SERVER_LIBRARY_DIRECTORY, ServerProfile,
};
use crate::meta::util::{BadArtifact, MavenCoordinate, get_path_from_artifact};

const MODRINTH_MAVEN: &str = "https://launcher-meta.modrinth.com/maven/";
const FORGE_BUILDS: &str = "https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json";
const NEOFORGE_BUILDS: &str =
    "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/";

/// Where the libraries a server needs are published, most likely first.
const LIBRARY_HOSTS: &[&str] = &[
    "https://libraries.minecraft.net/",
    MODRINTH_MAVEN,
    "https://maven.minecraftforge.net/",
    "https://maven.neoforged.net/releases/",
    "https://repo1.maven.org/maven2/",
];

/// Why no [`ServerProfile`] can be made from an installer.
#[derive(Debug, thiserror::Error)]
pub enum BadInstaller {
    #[error("a jar cannot be read")]
    Jar(#[from] ZipError),
    #[error("a file in a jar cannot be read")]
    File(#[from] io::Error),
    #[error("a file in a jar is not text")]
    Text(#[from] std::string::FromUtf8Error),
    #[error("install_profile.json cannot be read")]
    Profile(#[from] serde_json::Error),
    #[error(transparent)]
    Artifact(#[from] BadArtifact),
    #[error("it has no {0}")]
    Missing(String),
    #[error("its Windows arguments differ by more than the separator")]
    PlatformsDiffer,
    #[error("no maven has {0}")]
    OnlyInInstaller(String),
    #[error("the server step {0} writes into the server folder")]
    WritesToServer(String),
}

fn missing(what: &str) -> BadInstaller {
    BadInstaller::Missing(what.to_owned())
}

/// The jar that installs one build of Forge or NeoForge.
#[derive(Clone, Debug)]
pub struct Installer {
    maven: &'static str,
    group: &'static str,
    artifact: &'static str,
    /// The build's version on its maven, such as `1.7.10-10.13.4.1614-1.7.10`.
    version: String,
}

type Jar = ZipArchive<Cursor<Vec<u8>>>;

/// The installers of every build of `loader` by launcher-meta's id for it. Only Forge and NeoForge
/// have any. `folder` holds what is downloaded until it is read.
pub async fn installers(
    downloads: &impl Downloads,
    loader: Loader,
    folder: &Path,
) -> Result<HashMap<String, Installer>, InstallError> {
    #[derive(Deserialize)]
    struct NeoForgeBuilds {
        versions: Vec<String>,
    }

    let mut found = HashMap::new();
    match loader {
        Loader::Fabric | Loader::Quilt => {}
        Loader::Forge => {
            let builds: HashMap<String, Vec<String>> =
                json(downloads, FORGE_BUILDS.to_owned(), folder).await?;
            for version in builds.into_values().flatten() {
                let id = version.split('-').nth(1).unwrap_or(&version);
                found.insert(
                    id.to_owned(),
                    Installer {
                        maven: "https://maven.minecraftforge.net/",
                        group: "net/minecraftforge",
                        artifact: "forge",
                        version,
                    },
                );
            }
        }
        Loader::NeoForge => {
            // It was published as `forge` for Minecraft 1.20.1.
            for artifact in ["forge", "neoforge"] {
                let url = format!("{NEOFORGE_BUILDS}{artifact}");
                let builds: NeoForgeBuilds =
                    json(downloads, url, folder).await?;
                for version in builds.versions {
                    found.insert(
                        neoforge_id(&version).to_owned(),
                        Installer {
                            maven: "https://maven.neoforged.net/releases/",
                            group: "net/neoforged",
                            artifact,
                            version,
                        },
                    );
                }
            }
        }
    }
    Ok(found)
}

/// launcher-meta's id for a NeoForge build: the loader version alone, also for the 1.20.1
/// builds published as `1.20.1-47.1.106`.
fn neoforge_id(version: &str) -> &str {
    let numeric = |part: &str| {
        part.contains('.')
            && part.bytes().all(|b| b.is_ascii_digit() || b == b'.')
    };
    match version.split_once('-') {
        Some((game, id)) if numeric(game) && numeric(id) => id,
        _ => version,
    }
}

impl Installer {
    /// The build's version on its maven, such as `1.20.1-47.2.0`.
    pub fn version(&self) -> &str {
        &self.version
    }

    /// The maven folder of the build.
    fn path(&self) -> String {
        format!("{}/{}/{}", self.group, self.artifact, self.version)
    }

    /// The name of one of the build's jars, which ends in `suffix`.
    fn jar(&self, suffix: &str) -> String {
        format!("{}-{}{suffix}.jar", self.artifact, self.version)
    }

    /// How the build's server starts. `profile` is launcher-meta's of the build, and `vanilla` that
    /// of its Minecraft version. `folder` holds what is downloaded until it is read.
    pub async fn server_profile(
        &self,
        downloads: &impl Downloads,
        profile: &ProfileMetadata,
        vanilla: &VersionManifest,
        folder: &Path,
    ) -> Result<ServerProfile, InstallError> {
        let bad = |source| InstallError::Installer {
            version: self.version.clone(),
            source,
        };
        let open = async |url| {
            let bytes = bytes(downloads, url, folder).await?;
            ZipArchive::new(Cursor::new(bytes))
                .map_err(|error| bad(error.into()))
        };

        let url =
            format!("{}{}/{}", self.maven, self.path(), self.jar("-installer"));
        let mut installer: Jar = open(url).await?;
        let args = match self.arguments(&mut installer).map_err(bad)? {
            Some(args) => args,
            // Before 1.17, the server starts from the Forge jar. launcher-meta mirrors it.
            None => {
                let path = format!("{}/{}", self.path(), self.jar(""));
                let mut jar = open(format!("{MODRINTH_MAVEN}{path}")).await?;
                jar_arguments(&path, &mut jar).map_err(bad)?
            }
        };
        let (arguments, referenced) = placeholders(&args);

        let known = known_libraries(profile, vanilla);
        let mut libraries = Vec::new();
        let mut dangling = Vec::new();
        for path in referenced.difference(&known) {
            match library_host(downloads, path, folder).await? {
                Some(host) => libraries.push(Library {
                    downloads: None,
                    extract: None,
                    name: coordinate(path).map_err(bad)?,
                    url: Some(host.to_owned()),
                    natives: None,
                    rules: None,
                    checksums: None,
                    include_in_classpath: false,
                    downloadable: true,
                }),
                None => dangling.push(path),
            }
        }
        // Some installers also name files that nothing makes, which Java ignores. What the
        // installer does have or make would be lost.
        if !dangling.is_empty() {
            let made = made_by(&mut installer).map_err(bad)?;
            if let Some(path) = dangling.into_iter().find(|path| {
                made.contains(*path)
                    || installer
                        .index_for_name(&format!("maven/{path}"))
                        .is_some()
            }) {
                return Err(bad(BadInstaller::OnlyInInstaller(path.clone())));
            }
        }

        Ok(ServerProfile {
            arguments,
            libraries,
            processors: server_steps(profile).map_err(bad)?,
        })
    }

    /// What the server starts with, where the installer itself says so.
    fn arguments(
        &self,
        installer: &mut Jar,
    ) -> Result<Option<Vec<String>>, BadInstaller> {
        // From Forge 1.17, the installer ships the arguments the server starts with.
        if let Some(unix) = text(installer, "data/unix_args.txt")? {
            let windows = text(installer, "data/win_args.txt")?
                .ok_or_else(|| missing("data/win_args.txt"))?;
            if !same_but_separator(&unix, &windows) {
                return Err(BadInstaller::PlatformsDiffer);
            }
            let mut args: Vec<String> =
                unix.split_whitespace().map(str::to_owned).collect();
            // Forge 1.20.6 on starts a shim jar that lists its libraries.
            if let Some(index) = args.iter().position(|arg| arg == "-jar") {
                let shim = args
                    .get(index + 1)
                    .ok_or_else(|| missing("jar after -jar"))?;
                let shim = self.shim_arguments(installer, shim)?;
                args.truncate(index);
                args.extend(shim);
            }
            return Ok(Some(args));
        }
        // Early Forge 1.20.3 and 1.20.4 ship only the shim.
        let shim = self.jar("-shim");
        installer
            .index_for_name(&format!("maven/{}/{shim}", self.path()))
            .map(|_| self.shim_arguments(installer, &shim))
            .transpose()
    }

    /// What `java -jar` on a Forge shim jar runs: the shim's classpath and listed libraries, then
    /// the main class and arguments it names.
    fn shim_arguments(
        &self,
        installer: &mut Jar,
        jar: &str,
    ) -> Result<Vec<String>, BadInstaller> {
        let bytes = entry(installer, &format!("maven/{}/{jar}", self.path()))?
            .ok_or_else(|| missing(jar))?;
        let mut shim = ZipArchive::new(Cursor::new(bytes))?;
        let mut file =
            |name| text(&mut shim, name)?.ok_or_else(|| missing(name));
        let manifest = manifest_attributes(&file(MANIFEST)?);
        let list = file("bootstrap-shim.list")?;
        let properties = file("bootstrap-shim.properties")?;
        let properties: HashMap<_, _> = properties
            .lines()
            .filter_map(|line| line.split_once('='))
            .collect();
        let listed = list.lines().filter_map(|line| {
            line.split('\t')
                .nth(2)
                .map(|path| format!("libraries/{path}"))
        });
        let main = properties
            .get("Main-Class")
            .ok_or_else(|| missing("main class in the shim"))?;
        let arguments =
            properties.get("Arguments").copied().unwrap_or_default();
        Ok([
            "-cp".to_owned(),
            class_path(&manifest)
                .chain(listed)
                .collect::<Vec<_>>()
                .join(":"),
            (*main).to_owned(),
        ]
        .into_iter()
        .chain(arguments.split_whitespace().map(str::to_owned))
        .collect())
    }
}

/// What `java -jar` on the Forge jar at the maven `path` runs, which its manifest names.
fn jar_arguments(
    path: &str,
    jar: &mut Jar,
) -> Result<Vec<String>, BadInstaller> {
    let manifest = text(jar, MANIFEST)?.ok_or_else(|| missing(MANIFEST))?;
    let manifest = manifest_attributes(&manifest);
    let main = manifest
        .get("Main-Class")
        .ok_or_else(|| missing("main class"))?;
    let class_path = std::iter::once(format!("libraries/{path}"))
        .chain(class_path(&manifest))
        .collect::<Vec<_>>()
        .join(":");
    Ok(vec!["-cp".to_owned(), class_path, main.clone()])
}

const MANIFEST: &str = "META-INF/MANIFEST.MF";

/// What a jar's manifest puts on the class path.
fn class_path(
    manifest: &HashMap<String, String>,
) -> impl Iterator<Item = String> {
    manifest
        .get("Class-Path")
        .into_iter()
        .flat_map(|paths| paths.split_whitespace().map(str::to_owned))
}

/// The profile's install steps a server runs, with the installer gone: the steps that read it are
/// dropped, and what they extract into the server folder's `libraries/` goes to the shared one.
fn server_steps(
    profile: &ProfileMetadata,
) -> Result<Vec<Processor>, BadInstaller> {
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
                return Err(BadInstaller::WritesToServer(step.jar));
            }
            Ok(step)
        })
        .collect()
}

/// Whether the Windows arguments are the Unix ones with `;` for `:`, token by token. Some lists
/// use `;` in both.
fn same_but_separator(unix: &str, windows: &str) -> bool {
    let unix: Vec<_> = unix.split_whitespace().collect();
    let windows: Vec<_> = windows.split_whitespace().collect();
    unix.len() == windows.len()
        && unix.iter().zip(&windows).all(|(unix, windows)| {
            unix.replace(':', ";") == windows.replace(':', ";")
        })
}

fn entry(jar: &mut Jar, name: &str) -> Result<Option<Vec<u8>>, BadInstaller> {
    let mut file = match jar.by_name(name) {
        Ok(file) => file,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}

fn text(jar: &mut Jar, name: &str) -> Result<Option<String>, BadInstaller> {
    Ok(entry(jar, name)?.map(String::from_utf8).transpose()?)
}

/// The main section of a jar's manifest.
fn manifest_attributes(text: &str) -> HashMap<String, String> {
    let mut attributes = HashMap::new();
    let mut last: Option<String> = None;
    for line in text.lines() {
        if line.is_empty() {
            break;
        }
        if let Some(rest) = line.strip_prefix(' ') {
            if let Some(key) = &last {
                attributes
                    .entry(key.clone())
                    .and_modify(|value: &mut String| value.push_str(rest));
            }
        } else if let Some((key, value)) = line.split_once(": ") {
            attributes.insert(key.to_owned(), value.to_owned());
            last = Some(key.to_owned());
        }
    }
    attributes
}

/// The arguments with paths into a server folder's `libraries/` and its vanilla jar made
/// placeholders, and the library paths they reference.
fn placeholders(args: &[String]) -> (Vec<String>, BTreeSet<String>) {
    let mut referenced = BTreeSet::new();
    let arguments = args
        .iter()
        .map(|token| {
            let (prefix, value) = match token.split_once('=') {
                Some((key, value)) if key.starts_with("-D") => {
                    (&token[..=key.len()], value)
                }
                _ => ("", token.as_str()),
            };
            let mut changed = false;
            let parts: Vec<String> = value
                .split(':')
                .map(|part| {
                    if part == "libraries" {
                        changed = true;
                        SERVER_LIBRARY_DIRECTORY.to_owned()
                    } else if let Some(path) = part.strip_prefix("libraries/") {
                        changed = true;
                        referenced.insert(path.to_owned());
                        format!("{SERVER_LIBRARY_DIRECTORY}/{path}")
                    } else if part.starts_with("minecraft_server.")
                        && part.ends_with(".jar")
                    {
                        changed = true;
                        SERVER_JAR.to_owned()
                    } else {
                        part.to_owned()
                    }
                })
                .collect();
            if changed {
                format!("{prefix}{}", parts.join(SERVER_CLASSPATH_SEPARATOR))
            } else {
                token.clone()
            }
        })
        .collect();
    (arguments, referenced)
}

/// The maven paths of what launcher-meta already gives a server of the build.
fn known_libraries(
    profile: &ProfileMetadata,
    vanilla: &VersionManifest,
) -> BTreeSet<String> {
    let listed = profile
        .libraries
        .iter()
        .chain(&vanilla.libraries)
        .filter_map(|library| get_path_from_artifact(&library.name).ok());
    let made = profile
        .data
        .iter()
        .flatten()
        .filter_map(|(_, entry)| made_path(&entry.server));
    listed.chain(made).collect()
}

/// The repository that hosts the maven `path`.
async fn library_host(
    downloads: &impl Downloads,
    path: &str,
    folder: &Path,
) -> Result<Option<&'static str>, InstallError> {
    for host in LIBRARY_HOSTS {
        let source = Source {
            url: format!("{host}{path}"),
            hash: Hash::NotPublished,
            max_bytes: Some(MAX_BYTES),
        };
        match downloads.fetch(&source, folder, &|_| ()).await {
            Ok(_) => return Ok(Some(host)),
            Err(DownloadError::NotFound { .. }) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(None)
}

/// The maven path that an install step makes, when its data names one as `[coordinate]`.
fn made_path(data: &str) -> Option<String> {
    let coordinate = data.strip_prefix('[')?.strip_suffix(']')?;
    get_path_from_artifact(coordinate).ok()
}

/// What the installer's own install steps make on a server.
fn made_by(installer: &mut Jar) -> Result<HashSet<String>, BadInstaller> {
    #[derive(Deserialize)]
    struct Steps {
        #[serde(default)]
        data: HashMap<String, Sided>,
    }
    #[derive(Deserialize)]
    struct Sided {
        server: String,
    }

    let Some(bytes) = entry(installer, "install_profile.json")? else {
        return Ok(HashSet::new());
    };
    let steps: Steps = serde_json::from_slice(&bytes)?;
    Ok(steps
        .data
        .values()
        .filter_map(|data| made_path(&data.server))
        .collect())
}

/// The maven coordinate of a repository-relative jar path.
fn coordinate(path: &str) -> Result<String, BadInstaller> {
    let mut coordinate =
        MavenCoordinate::from_maven_path(&format!("maven/{path}"))?;
    // A coordinate is for a jar when it names nothing else.
    coordinate.extension.take_if(|it| it.as_str() == "jar");
    Ok(coordinate.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neoforge_ids_match_launcher_meta() {
        for (version, id) in [
            ("1.20.1-47.1.106", "47.1.106"),
            ("47.1.82", "47.1.82"),
            ("21.1.77", "21.1.77"),
            ("20.2.3-beta", "20.2.3-beta"),
            ("26.1.0.0-alpha.1+snapshot-1", "26.1.0.0-alpha.1+snapshot-1"),
        ] {
            assert_eq!(neoforge_id(version), id);
        }
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn server_folder_paths_become_placeholders() {
        // Shapes from real installers: a module path, a -D classpath, a plain option, and the
        // classpath an old Forge jar's manifest names.
        let (arguments, referenced) = placeholders(&strings(&[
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
            referenced.into_iter().collect::<Vec<_>>(),
            ["cpw/a.jar", "net/c.jar", "net/forge.jar", "org/b.jar"]
        );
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

    #[test]
    fn library_paths_map_back_to_coordinates() {
        for (path, name) in [
            ("org/ow2/asm/asm/9.1/asm-9.1.jar", "org.ow2.asm:asm:9.1"),
            (
                "net/minecraftforge/forge/1.20.6-50.2.15/forge-1.20.6-50.2.15-server.jar",
                "net.minecraftforge:forge:1.20.6-50.2.15:server",
            ),
        ] {
            assert_eq!(coordinate(path).unwrap(), name);
        }
    }
}
