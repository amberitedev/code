use crate::ErrorKind;
use crate::state::{DirectoryInfo, JavaVersion};
use ::instances::{
    InstanceLaunchContext, ModLoader, adapters::sqlite::instance_rows,
    paths::normalize,
};
use anyhow::bail;
use copal_install::meta::minecraft::{AssetsIndex, LoggingConfiguration};
use copal_install::version::ResolvedVersion as VersionInfo;
use rsfx::sql_sqlite::SqliteClient;
use serde::de::DeserializeOwned;
use shared::Side;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub(crate) struct RuntimeFile {
    pub path: PathBuf,
    pub size: u64,
    pub last_used_at: i64,
    pub references: usize,
    pub directory: bool,
}

pub(crate) struct RuntimeStorage {
    pub root: PathBuf,
    pub files: Vec<RuntimeFile>,
}

impl RuntimeStorage {
    pub async fn read(
        pool: &SqliteClient,
        directories: &DirectoryInfo,
    ) -> crate::Result<Self> {
        let mut contexts = Vec::new();
        let mut incomplete = false;
        for instance in instance_rows::list_instances(pool).await? {
            match instance_rows::get_instance_launch_context(&instance.id, pool)
                .await
            {
                Ok(Some(context)) => contexts.push(context),
                Ok(None) => incomplete = true,
                Err(error) => {
                    tracing::debug!(instance_id = %instance.id, "Retaining runtime files without an instance launch context: {error}");
                    incomplete = true;
                }
            }
        }
        let java = JavaVersion::get_all(pool)
            .await?
            .into_iter()
            .collect::<HashMap<_, _>>();
        let mut dirs = directories.clone();
        dirs.config_dir = tokio::fs::canonicalize(&dirs.config_dir).await?;
        tokio::task::spawn_blocking(move || {
            Self::scan(dirs, contexts, java, incomplete)
        })
        .await?
    }

    fn scan(
        dirs: DirectoryInfo,
        contexts: Vec<InstanceLaunchContext>,
        java: HashMap<u32, JavaVersion>,
        incomplete: bool,
    ) -> crate::Result<Self> {
        let root = dirs.metadata_dir();
        match fs::symlink_metadata(&root) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => {
                bail!(ErrorKind::InputError(
                    "runtime storage must be a directory, not a symlink"
                        .to_string(),
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    root,
                    files: Vec::new(),
                });
            }
            Err(error) => return Err(error.into()),
        }

        let mut references = References::default();
        if incomplete {
            references.tree(&root, "unresolved-instance");
        }
        for context in contexts {
            if let Err(error) = references.instance(&dirs, &context, &java) {
                tracing::debug!(instance_id = %context.instance.id, "Retaining runtime files with unresolved dependencies: {error}");
                references.tree(&root, &context.instance.id);
            }
        }
        let mut files = Vec::new();
        let mut pending = vec![
            dirs.versions_dir(),
            dirs.assets_dir(),
            dirs.libraries_dir(),
            dirs.java_versions_dir(),
            dirs.natives_dir(),
            dirs.log_configs_dir(),
            dirs.legacy_assets_dir(),
            dirs.game_folders().paper_jars(),
        ];
        let java_versions = dirs.java_versions_dir();
        while let Some(path) = pending.pop() {
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            if metadata.is_symlink() && path.parent() == Some(root.as_path()) {
                continue;
            }
            if metadata.is_dir() {
                for entry in fs::read_dir(&path)? {
                    pending.push(entry?.path());
                }
            } else if path.parent() == Some(java_versions.as_path()) {
                // The locks of installs, and the marks of Javas that are not whole.
                continue;
            } else if metadata.is_file() || metadata.is_symlink() {
                let last_used_at = metadata
                    .accessed()
                    .ok()
                    .into_iter()
                    .chain(metadata.modified().ok())
                    .filter_map(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|time| time.as_secs() as i64)
                    .max()
                    .unwrap_or(i64::MAX);
                files.push(RuntimeFile {
                    references: if is_unfinished(&path) {
                        0
                    } else {
                        references.count(&path)
                    },
                    path,
                    size: if metadata.is_file() {
                        metadata.len()
                    } else {
                        0
                    },
                    last_used_at,
                    directory: false,
                });
            }
        }
        let mut distributions: HashMap<PathBuf, RuntimeFile> = HashMap::new();
        let mut individual_files = Vec::new();
        for file in files {
            let distribution = file
                .path
                .strip_prefix(dirs.java_versions_dir())
                .ok()
                .filter(|relative| relative.components().count() > 1)
                .and_then(|relative| relative.components().next())
                .map(|name| dirs.java_versions_dir().join(name));
            if let Some(path) = distribution {
                let entry =
                    distributions.entry(path.clone()).or_insert(RuntimeFile {
                        path,
                        size: 0,
                        last_used_at: 0,
                        references: 0,
                        directory: true,
                    });
                entry.size += file.size;
                entry.last_used_at = entry.last_used_at.max(file.last_used_at);
                entry.references = entry.references.max(file.references);
            } else {
                individual_files.push(file);
            }
        }
        individual_files.extend(distributions.into_values());
        Ok(Self {
            root,
            files: individual_files,
        })
    }

    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|file| file.size).sum()
    }

    pub fn shared_bytes(&self) -> u64 {
        self.files
            .iter()
            .filter(|file| file.references > 1)
            .map(|file| file.size)
            .sum()
    }

    pub fn unused_bytes(&self) -> u64 {
        self.files
            .iter()
            .filter(|file| file.references == 0)
            .map(|file| file.size)
            .sum()
    }

    pub fn saved_bytes(&self) -> u64 {
        self.files
            .iter()
            .map(|file| {
                file.size
                    .saturating_mul(file.references.saturating_sub(1) as u64)
            })
            .sum()
    }
}

#[derive(Default)]
struct References {
    files: HashMap<PathBuf, HashSet<String>>,
    trees: HashMap<PathBuf, HashSet<String>>,
}

impl References {
    fn file(&mut self, path: PathBuf, owner: &str) {
        self.files
            .entry(normalize(&path))
            .or_default()
            .insert(owner.to_owned());
    }

    fn tree(&mut self, path: &Path, owner: &str) {
        self.trees
            .entry(normalize(path))
            .or_default()
            .insert(owner.to_owned());
    }

    fn count(&self, path: &Path) -> usize {
        let mut owners = self.files.get(path).cloned().unwrap_or_default();
        for (tree, references) in &self.trees {
            if path.starts_with(tree) {
                owners.extend(references.iter().cloned());
            }
        }
        owners.len()
    }

    fn instance(
        &mut self,
        dirs: &DirectoryInfo,
        context: &InstanceLaunchContext,
        java: &HashMap<u32, JavaVersion>,
    ) -> crate::Result<()> {
        let owner = &context.instance.id;
        let content = &context.applied_content_set;
        let side = context.instance.kind.side();
        let loader_version = content
            .loader_version
            .as_deref()
            .filter(|version| !matches!(*version, "latest" | "stable"))
            .ok_or(ErrorKind::InputError(
                "the installed loader version is unresolved".to_string(),
            ));
        let (has_loader, version_id) = match content.loader {
            ModLoader::Vanilla => (false, content.game_version.clone()),
            // It has no version info of its own.
            ModLoader::Paper => {
                let jar = dirs
                    .game_folders()
                    .paper_jar(&content.game_version, loader_version?);
                self.file(jar, owner);
                (false, content.game_version.clone())
            }
            _ => (
                true,
                crate::games::installed_as(
                    &content.game_version,
                    content.loader,
                    Some(loader_version?),
                ),
            ),
        };
        let version_dir = dirs.version_dir(&version_id);
        let version: VersionInfo =
            read_json(&dirs.version_info_file(&version_id, has_loader, side))?;
        self.tree(&version_dir, owner);
        self.tree(&dirs.version_natives_dir(&version_id), owner);
        for library in &version.libraries {
            self.file(
                dirs.libraries_dir().join(
                    copal_install::meta::util::get_path_from_artifact(
                        &library.name,
                    )?,
                ),
                owner,
            );
        }
        if version
            .processors
            .as_ref()
            .is_some_and(|processors| !processors.is_empty())
        {
            // Loader installers can generate libraries that the version metadata does not list.
            // Keep the whole library directory so cleanup does not remove those dependencies.
            self.tree(&dirs.libraries_dir(), owner);
        }
        if side == Side::Server {
            // Every loader's server runs the plain version's `server.jar`.
            self.tree(&dirs.version_dir(&content.game_version), owner);
            // The Core picks a server's Java and runs it, and neither shows here.
            self.tree(&dirs.java_versions_dir(), owner);
            return Ok(());
        }
        if let Some(logging) = &version.logging {
            for LoggingConfiguration::Log4j2Xml { file, .. } in logging.values()
            {
                self.file(dirs.log_configs_dir().join(&file.id), owner);
            }
        }
        let index_path = dirs
            .assets_index_dir()
            .join(format!("{}.json", version.asset_index.id));
        let index: AssetsIndex = read_json(&index_path)?;
        self.file(index_path, owner);
        for (name, asset) in index.objects {
            self.file(dirs.object_dir(&asset.hash.to_string()), owner);
            self.file(dirs.legacy_assets_dir().join(name), owner);
        }
        let major = version
            .java_version
            .as_ref()
            .map_or(8, |java| java.major_version);
        let selected = context
            .java_path()
            .filter(|path| Path::new(path).is_file())
            .into_iter()
            .chain(java.get(&major).map(|java| java.path.as_str()));
        for selected in selected {
            let selected = fs::canonicalize(selected)?;
            if let Ok(relative) =
                selected.strip_prefix(dirs.java_versions_dir())
                && let Some(distribution) = relative.components().next()
            {
                self.tree(&dirs.java_versions_dir().join(distribution), owner);
            }
        }
        Ok(())
    }
}

/// Whether `path` is a download that broke off. A cleanup holds the only `runtime_cache_lock`, so no
/// install is still writing it.
fn is_unfinished(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with(".tmp"))
}

fn read_json<T: DeserializeOwned>(path: &Path) -> crate::Result<T> {
    Ok(serde_json::from_reader(std::io::BufReader::new(
        fs::File::open(path)?,
    ))?)
}

pub(crate) async fn remove_file(
    file: &RuntimeFile,
    root: &Path,
) -> crate::Result<u64> {
    let path = &file.path;
    let mut parent = path.parent();
    while let Some(directory) = parent {
        if !directory.starts_with(root)
            || tokio::fs::symlink_metadata(directory).await?.is_symlink()
        {
            bail!(ErrorKind::InputError(
                "runtime cache path is outside the managed storage directory"
                    .to_string(),
            ));
        }
        if directory == root {
            break;
        }
        parent = directory.parent();
    }
    let metadata = match tokio::fs::symlink_metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(0);
        }
        Err(error) => return Err(error.into()),
    };
    if metadata.is_dir() != file.directory {
        bail!(ErrorKind::InputError(
            "runtime cache entry changed during cleanup".to_string()
        ));
    }
    if file.directory {
        tokio::fs::remove_dir_all(path).await?;
        return Ok(file.size);
    }
    #[cfg(windows)]
    if metadata.is_file() && metadata.permissions().readonly() {
        let mut permissions = metadata.permissions();
        #[allow(
            clippy::permissions_set_readonly_false,
            reason = "Windows only: clears the read-only attribute"
        )]
        permissions.set_readonly(false);
        tokio::fs::set_permissions(path, permissions).await?;
    }
    tokio::fs::remove_file(path).await?;
    let mut parent = path.parent();
    while let Some(directory) = parent {
        if directory == root || tokio::fs::remove_dir(directory).await.is_err()
        {
            break;
        }
        parent = directory.parent();
    }
    Ok(if metadata.is_file() {
        metadata.len()
    } else {
        0
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_unfinished_java_goes_before_its_mark() {
        let folder = tempfile::tempdir().unwrap();
        let config = folder.path().to_owned();
        let dirs = DirectoryInfo::init(config.clone(), config, None, None)
            .await
            .unwrap();
        let versions = dirs.java_versions_dir();
        fs::create_dir_all(versions.join("java-21/bin")).unwrap();
        for file in ["java-21/bin/java", "java-21.incomplete", "java-21.lock"] {
            fs::write(versions.join(file), "").unwrap();
        }

        let storage =
            RuntimeStorage::scan(dirs, Vec::new(), HashMap::new(), false)
                .unwrap();
        let unused: Vec<_> =
            storage.files.iter().map(|file| &file.path).collect();
        assert_eq!(unused, [&versions.join("java-21")]);
    }

    #[tokio::test]
    async fn a_download_that_broke_off_is_unused_even_when_all_else_is_kept() {
        let folder = tempfile::tempdir().unwrap();
        let config = folder.path().to_owned();
        let dirs = DirectoryInfo::init(config.clone(), config, None, None)
            .await
            .unwrap();
        let libraries = dirs.libraries_dir();
        fs::create_dir_all(&libraries).unwrap();
        for file in ["library.jar", ".tmpAbC123"] {
            fs::write(libraries.join(file), "").unwrap();
        }

        let storage =
            RuntimeStorage::scan(dirs, Vec::new(), HashMap::new(), true)
                .unwrap();
        let unused: Vec<_> = storage
            .files
            .iter()
            .filter(|file| file.references == 0)
            .map(|file| &file.path)
            .collect();
        assert_eq!(unused, [&libraries.join(".tmpAbC123")]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_keeps_only_the_files_it_runs_on() {
        crate::install_crypto_provider();
        let info = |id: &str| {
            serde_json::json!({
                "assetIndex": {"id": "17", "sha1": "0".repeat(40), "size": 1, "totalSize": 1, "url": "https://piston-meta.mojang.com/17.json"},
                "assets": "17", "downloads": {}, "id": id,
                "libraries": [{"name": "org.ow2.asm:asm:9.5"}],
                "mainClass": "Main", "minimumLauncherVersion": 21,
                "releaseTime": "2023-06-12T00:00:00Z",
                "time": "2023-06-12T00:00:00Z", "type": "release",
            })
            .to_string()
        };
        let plain = "versions/1.21.1/1.21.1.json";
        let fabric =
            "versions/1.21.1-fabric-0.16.9/1.21.1-fabric-0.16.9-server.json";
        let paper = "paper/paper-1.21.1-130.jar";
        for (loader, version, unused) in [
            ("vanilla", None, vec![fabric, paper]),
            ("paper", Some("130"), vec![fabric]),
            ("fabric", Some("0.16.9"), vec![paper]),
        ] {
            let folder = tempfile::tempdir().unwrap();
            let engine =
                crate::state::tests::engine(folder.path().into()).await;
            crate::state::tests::add_server(&engine, "server", "server", 1)
                .await;
            sqlx::query(
                "UPDATE instance_content_sets SET loader = ?, loader_version = ?",
            )
            .bind(loader)
            .bind(version)
            .execute(&engine.pool)
            .await
            .unwrap();
            for (path, content) in [
                (plain, info("1.21.1")),
                (fabric, info("1.21.1-fabric-0.16.9")),
                (paper, String::new()),
                ("paper/paper-1.21.1-129.jar", String::new()),
                ("versions/1.21.1/server.jar", String::new()),
                ("versions/1.20.1/server.jar", String::new()),
                ("libraries/org/ow2/asm/asm/9.5/asm-9.5.jar", String::new()),
                ("libraries/org/ow2/asm/asm/9.4/asm-9.4.jar", String::new()),
                ("java_versions/java-21/bin/java", String::new()),
            ] {
                let path = engine.directories.metadata_dir().join(path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, content).unwrap();
            }

            let storage =
                RuntimeStorage::read(&engine.pool, &engine.directories)
                    .await
                    .unwrap();
            let found: HashSet<_> = storage
                .files
                .iter()
                .filter(|file| file.references == 0)
                .map(|file| {
                    let path = file.path.strip_prefix(&storage.root).unwrap();
                    path.to_string_lossy().replace('\\', "/")
                })
                .collect();
            let expected = unused
                .into_iter()
                .chain([
                    "versions/1.20.1/server.jar",
                    "paper/paper-1.21.1-129.jar",
                    "libraries/org/ow2/asm/asm/9.4/asm-9.4.jar",
                ])
                .map(str::to_owned)
                .collect();
            assert_eq!(found, expected, "{loader}");
        }
    }
}
