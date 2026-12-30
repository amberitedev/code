//! The libraries Minecraft and its loaders start with, and where each one is kept.

use std::path::{Path, PathBuf};

use itertools::Itertools;
use url::Url;

use crate::InstallError;
use crate::meta::minecraft::{Library, OperatingSystem};
use crate::meta::util::{MavenCoordinate, Sha1, get_path_from_artifact};
use crate::platform::classpath_separator;
use crate::rules::{QuickPlay, parse_rules};

/// The jar of a library's native code for one system.
pub struct NativeDownload {
    pub url: Url,
    pub sha1: Option<Sha1>,
    pub size: Option<u32>,
}

impl Library {
    /// Whether its rules want it for a game on this computer.
    pub fn applies(&self, java_arch: &str, minecraft_updated: bool) -> bool {
        self.rules.as_ref().is_none_or(|rules| {
            parse_rules(rules, java_arch, QuickPlay::None, minecraft_updated)
        })
    }

    /// Whether this library declares platform-specific native classifiers.
    pub fn is_native(&self) -> bool {
        self.natives
            .as_ref()
            .is_some_and(|natives| !natives.is_empty())
    }

    /// Native classification does not depend on classifier download metadata.
    pub fn native_classifier(&self, java_arch: &str) -> Option<String> {
        let natives = self.natives.as_ref()?;
        let os = OperatingSystem::native_arch(java_arch);
        let classifier = natives.get(&os)?;
        let width = if matches!(java_arch, "x86" | "i386" | "i686" | "arm") {
            "32"
        } else {
            "64"
        };
        Some(classifier.replace("${arch}", width))
    }

    /// Resolves explicit native metadata or derives its Maven classifier URL.
    pub fn native_download(
        &self,
        java_arch: &str,
    ) -> Result<Option<NativeDownload>, InstallError> {
        let Some(classifier) = self.native_classifier(java_arch) else {
            return Ok(None);
        };
        let explicit = self
            .downloads
            .as_ref()
            .and_then(|downloads| downloads.classifiers.as_ref())
            .and_then(|classifiers| classifiers.get(&classifier));
        if let Some(download) = explicit
            && let Some(url) = &download.url
        {
            return Ok(Some(NativeDownload {
                url: url.clone(),
                sha1: Some(download.sha1),
                size: Some(download.size),
            }));
        }
        let mut coordinate: MavenCoordinate = self.name.parse()?;
        coordinate.classifier = Some(classifier.parse()?);
        let path = coordinate.to_maven_path();
        let repository = self
            .url
            .as_deref()
            .filter(|url| !url.is_empty())
            .unwrap_or("https://libraries.minecraft.net/");
        let url = Url::parse(&format!(
            "{}/{relative}",
            repository.trim_end_matches('/'),
            relative = &path["maven/".len()..]
        ))?;
        Ok(Some(NativeDownload {
            url,
            sha1: explicit.map(|download| download.sha1),
            size: explicit.map(|download| download.size),
        }))
    }
}

/// The jars of `libraries` that go on the class path.
pub fn class_paths(
    libraries_path: &Path,
    libraries: &[Library],
    java_arch: &str,
    minecraft_updated: bool,
) -> Result<Vec<PathBuf>, InstallError> {
    libraries
        .iter()
        .filter_map(|library| {
            if !library.applies(java_arch, minecraft_updated)
                || !library.include_in_classpath
                || library.is_native()
            {
                return None;
            }

            Some(
                path_of(libraries_path, &library.name, false)
                    .map(PathBuf::from),
            )
        })
        .process_results(|iter| iter.unique().collect())
}

/// The class path of the named libraries.
pub fn class_path_of<T: AsRef<str>>(
    libraries_path: &Path,
    libraries: &[T],
    java_arch: &str,
) -> Result<String, InstallError> {
    let cps = libraries
        .iter()
        .map(|library| path_of(libraries_path, library.as_ref(), false))
        .collect::<Result<Vec<_>, _>>()?;

    Ok(cps.join(classpath_separator(java_arch)))
}

/// Where the library named `lib` is kept.
pub fn path_of(
    libraries_path: &Path,
    lib: &str,
    allow_not_exist: bool,
) -> Result<String, InstallError> {
    let path = libraries_path.join(get_path_from_artifact(lib)?);

    let path = match dunce::canonicalize(&path) {
        Ok(path) => path,
        Err(error)
            if error.kind() == std::io::ErrorKind::NotFound
                && allow_not_exist =>
        {
            path
        }
        Err(source) => return Err(InstallError::Library { path, source }),
    };

    Ok(path.to_string_lossy().to_string())
}

/// `path` in full, as Java has to be given it.
pub(crate) fn canonical(path: &Path) -> Result<String, InstallError> {
    dunce::canonicalize(path)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|source| InstallError::Library {
            path: path.to_owned(),
            source,
        })
}
