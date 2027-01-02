use super::Diagnostics;
use super::redactions::Redactor;
use crate::ErrorKind;
use crate::api::instance::InstanceContentSnapshot;
use crate::state::db_backup::{
    copy_db_files, create_sqlite_snapshot, remove_partial_backup,
};
use crate::state::{JAVA_CRASH, java_crash};
use ::instances::{InstanceKind, InstanceLaunchOverrides, io::IOError};
use cap_std::fs::Metadata;
use copal_files::Folder;
use flate2::read::GzDecoder;
use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, SqliteConnection};
use std::collections::HashSet;
use std::future::Future;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

rsfx::import!({ ContentListFormat } from "@amberite/contracts/engine");

/// The engine's tables a debug export leaves out: launch commands and variables, server addresses,
/// and paths into the user's folders.
const PRIVATE_TABLES: [&str; 5] = [
    "attached_world_data",
    "instance_launch_overrides",
    "instance_servers",
    "java_versions",
    "running_games",
];

/// Drops what a debug export must not carry from a snapshot of the host's database: the host's own
/// tables, such as the App's accounts, and the engine's private ones.
async fn drop_private_data(snapshot: &Path) -> crate::Result<()> {
    let mut connection = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(snapshot)
            // Tables drop in any order, whatever refers to them.
            .foreign_keys(false)
            // No write-ahead log, which would keep what this drops beside the snapshot.
            .journal_mode(SqliteJournalMode::Delete)
            .pragma("secure_delete", "ON"),
    )
    .await?;
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .fetch_all(&mut connection)
    .await?;
    for table in tables {
        let table = table.as_str();
        if !crate::state::db::TABLES.contains(&table)
            || PRIVATE_TABLES.contains(&table)
        {
            let drop = format!("DROP TABLE \"{}\"", table.replace('"', "\"\""));
            sqlx::raw_sql(sqlx::AssertSqlSafe(drop))
                .execute(&mut connection)
                .await?;
        }
    }
    // An icon can be a file in the user's own folders.
    sqlx::raw_sql("UPDATE instances SET icon_path = NULL; VACUUM")
        .execute(&mut connection)
        .await?;
    connection.close().await?;
    Ok(())
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DebugInfoExportStage {
    Preparing,
    Exporting,
    Finishing,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugInfoExportProgress {
    pub stage: DebugInfoExportStage,
    pub processed_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Redaction {
    None,
    Log,
    Config,
}

/// A folder the export reads. The game or server writes in an instance's, so no link in it is
/// followed: the export would hold what the link leads to.
struct Source {
    folder: Folder,
    root: Arc<Path>,
}

impl Source {
    /// `None` when there is no folder at `root`.
    fn open(root: &Path) -> crate::Result<Option<Self>> {
        let opened = dunce::canonicalize(root).and_then(|root| {
            let folder = Folder::open(&root)?;
            Ok(Self {
                folder,
                root: root.into(),
            })
        });
        match opened {
            Ok(source) => Ok(Some(source)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(None)
            }
            Err(error) => Err(IOError::with_path(error, root).into()),
        }
    }

    fn error(&self, error: std::io::Error, path: &str) -> IOError {
        IOError::with_path(error, self.root.join(path))
    }
}

struct ExportFile {
    /// Opened again for each file: on Windows nobody can delete a folder that is open.
    root: Arc<Path>,
    path: String,
    name: String,
    length: u64,
    redaction: Redaction,
    gzip: bool,
}

struct ExportEntry {
    name: &'static str,
    contents: Vec<u8>,
}

const CONFIG_DIRECTORIES: [&str; 2] = ["config", "defaultconfigs"];
const CONFIG_EXTENSIONS: [&str; 13] = [
    "toml",
    "json",
    "json5",
    "jsonc",
    "cfg",
    "conf",
    "properties",
    "txt",
    "yml",
    "yaml",
    "ini",
    "snbt",
    "hjson",
];
/// Larger config files are caches and world data, not settings.
const MAX_CONFIG_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LOG_LINE_BYTES: u64 = 1024 * 1024;
/// What a compressed log may unpack to. A small one can hold terabytes.
const MAX_UNPACKED_LOG_BYTES: u64 = 256 * 1024 * 1024;
const OPTIONS_FILES: [&str; 3] =
    ["options.txt", "optionsof.txt", "optionsshaders.txt"];
const REDACTED: &str = "{REDACTED}";

impl Diagnostics {
    /// Zips every instance's logs, the App's logs and its database.
    pub async fn export(
        &self,
        export_path: PathBuf,
        cancel: CancellationToken,
        on_progress: impl Fn(DebugInfoExportProgress) + Send + Sync + 'static,
    ) -> crate::Result<bool> {
        on_progress(preparing());
        let directories = self.directories.clone();
        let redactor = self.redactor().await?;
        let database_files = tempfile::tempdir()?;
        let database_snapshot = database_files.path().join("database.db");
        // Its own connection: the pool has one, and the snapshot reads the whole database.
        let options = self.pool.pool().connect_options();
        let mut connection = tokio::select! {
            _ = cancel.cancelled() => return Ok(false),
            connection = SqliteConnection::connect_with(&options) => connection?,
        };
        let snapshot =
            create_sqlite_snapshot(&mut connection, &database_snapshot).await;
        drop(connection);
        if let Err(error) = snapshot {
            tracing::warn!(
                "Failed to snapshot app database for debug info export, copying the database files instead: {error}"
            );
            remove_partial_backup(&database_snapshot).await;
            copy_db_files(options.get_filename(), &database_snapshot).await?;
        }
        if cancel.is_cancelled() {
            return Ok(false);
        }
        let include_database = match drop_private_data(&database_snapshot).await
        {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(
                    "Failed to remove the accounts from the app database snapshot, leaving it out of the debug info export: {error}"
                );
                false
            }
        };
        if cancel.is_cancelled() {
            return Ok(false);
        }
        let environment = environment_entry(
            serde_json::json!({
                "config_dir": redactor.apply_path(&directories.config_dir),
            }),
            &redactor,
        )?;
        let database_dir = database_files.path().to_path_buf();
        let java_crashes: Vec<_> =
            sqlx::query!("SELECT id, path FROM instances")
                .fetch_all(&self.pool)
                .await?
                .into_iter()
                .map(|row| {
                    let run_folder = directories.run_folder(&row.id);
                    (row.path, java_crash(&run_folder))
                })
                .collect();

        write_archive(
            export_path,
            redactor,
            vec![environment],
            Some(database_files),
            cancel,
            on_progress,
            move |collector| {
                if include_database
                    && let Some(source) = Source::open(&database_dir)?
                {
                    collector.add_folder(
                        &source,
                        None,
                        "database",
                        Redaction::None,
                    )?;
                }
                if let Some(logs_dir) = directories.launcher_logs_dir()
                    && let Some(source) = Source::open(&logs_dir)?
                {
                    collector.add_folder(
                        &source,
                        None,
                        "launcher_logs",
                        Redaction::Log,
                    )?;
                }
                for (instance, java_crash) in java_crashes {
                    collector.add_java_crash(
                        &java_crash,
                        &format!("instances/{instance}/{JAVA_CRASH}"),
                    )?;
                }
                let instances_dir = directories.instances_dir();
                let entries = match std::fs::read_dir(&instances_dir) {
                    Ok(entries) => entries,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::NotFound =>
                    {
                        return Ok(());
                    }
                    Err(error) => {
                        return Err(
                            IOError::with_path(error, &instances_dir).into()
                        );
                    }
                };
                for entry in entries {
                    if collector.cancel.is_cancelled() {
                        return Ok(());
                    }
                    let entry = entry?;
                    if !entry.file_type()?.is_dir() {
                        continue;
                    }
                    if let Some(source) = Source::open(&entry.path())? {
                        collector.add_instance_logs(
                            &source,
                            &format!(
                                "instances/{}/",
                                entry.file_name().to_string_lossy()
                            ),
                        )?;
                    }
                }
                Ok(())
            },
        )
        .await
    }

    /// Zips one instance's logs, crash reports, configs and `content`, with the App's latest log.
    pub async fn export_instance(
        &self,
        instance_id: &str,
        content: impl Future<Output = crate::Result<InstanceContentSnapshot>>,
        export_path: PathBuf,
        cancel: CancellationToken,
        on_progress: impl Fn(DebugInfoExportProgress) + Send + Sync + 'static,
    ) -> crate::Result<bool> {
        on_progress(preparing());
        let directories = self.directories.clone();
        let redactor = self.redactor().await?;
        let mut metadata = ::instances::get_instance(instance_id, &self.pool)
            .await?
            .ok_or_else(|| {
                ErrorKind::InputError(format!(
                    "Instance {instance_id} does not exist"
                ))
            })?;
        if cancel.is_cancelled() {
            return Ok(false);
        }
        redact_launch_overrides(&mut metadata.launch_overrides);
        if let InstanceKind::Server(server) = &mut metadata.instance.kind {
            redact_launch_arguments(&mut server.java_args);
        }
        let content = match tokio::select! {
            _ = cancel.cancelled() => return Ok(false),
            content = content => content,
        } {
            Ok(content) => Some(content),
            Err(error) => {
                tracing::warn!(
                    "Failed to list content for instance debug info export, leaving it out: {error}"
                );
                None
            }
        };
        let instance_dir =
            directories.instances_dir().join(&metadata.instance.path);
        let mut entries = vec![
            environment_entry(
                serde_json::json!({
                    "instance_dir": redactor.apply_path(&instance_dir),
                }),
                &redactor,
            )?,
            json_entry("instance.json", &metadata, &redactor)?,
        ];
        if let Some(content) = content {
            entries.push(json_entry("content.json", &content, &redactor)?);
            entries.push(ExportEntry {
                name: "content.txt",
                contents: redactor.apply(
                    content
                        .format(&metadata, ContentListFormat::Detailed)
                        .into_bytes(),
                ),
            });
        }
        let launcher_logs_dir = directories.launcher_logs_dir();
        let java_crash =
            java_crash(&directories.run_folder(&metadata.instance.id));

        write_archive(
            export_path,
            redactor,
            entries,
            None,
            cancel,
            on_progress,
            move |collector| {
                collector.add_java_crash(&java_crash, JAVA_CRASH)?;
                if let Some(source) = Source::open(&instance_dir)? {
                    collector.add_instance_logs(&source, "")?;
                    for name in OPTIONS_FILES {
                        collector.add(&source, name, name, Redaction::Log)?;
                    }
                    for name in CONFIG_DIRECTORIES {
                        collector.add(
                            &source,
                            name,
                            name,
                            Redaction::Config,
                        )?;
                    }
                }
                if let Some(logs_dir) = launcher_logs_dir
                    && let Some(source) = Source::open(&logs_dir)?
                    && let Some(name) = latest_file(&source)?
                {
                    collector.add(
                        &source,
                        &name,
                        &format!("launcher_logs/{name}"),
                        Redaction::Log,
                    )?;
                }
                Ok(())
            },
        )
        .await
    }
}

/// Launch hooks and variables are free text, and people put tokens in them.
fn redact_launch_overrides(overrides: &mut InstanceLaunchOverrides) {
    for (_, value) in overrides.custom_env_vars.iter_mut().flatten() {
        *value = REDACTED.to_string();
    }
    redact_launch_arguments(&mut overrides.extra_launch_args);
    let hooks = &mut overrides.hooks;
    for hook in [
        &mut hooks.pre_launch,
        &mut hooks.wrapper,
        &mut hooks.post_exit,
    ]
    .into_iter()
    .flatten()
    {
        *hook = REDACTED.to_string();
    }
}

fn redact_launch_arguments(arguments: &mut Option<Vec<String>>) {
    for argument in arguments.iter_mut().flatten() {
        *argument = redact_launch_argument(argument);
    }
}

fn redact_launch_argument(argument: &str) -> String {
    if argument.starts_with("-X") {
        return argument.to_string();
    }
    match argument
        .strip_prefix("-D")
        .and_then(|property| property.split_once('='))
    {
        Some((name, _)) => format!("-D{name}={REDACTED}"),
        None => REDACTED.to_string(),
    }
}

fn preparing() -> DebugInfoExportProgress {
    DebugInfoExportProgress {
        stage: DebugInfoExportStage::Preparing,
        processed_bytes: 0,
        total_bytes: None,
    }
}

fn environment_entry(
    extra: serde_json::Value,
    redactor: &Redactor,
) -> crate::Result<ExportEntry> {
    let mut environment = serde_json::json!({
        "exported_at": chrono::Utc::now(),
        "app_version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "os_version": sysinfo::System::long_os_version(),
        "kernel_version": sysinfo::System::kernel_version(),
        "architecture": std::env::consts::ARCH,
    });
    if let (Some(environment), serde_json::Value::Object(extra)) =
        (environment.as_object_mut(), extra)
    {
        environment.extend(extra);
    }
    json_entry("environment.json", &environment, redactor)
}

fn json_entry(
    name: &'static str,
    value: &impl Serialize,
    redactor: &Redactor,
) -> crate::Result<ExportEntry> {
    Ok(ExportEntry {
        name,
        contents: redactor.apply(serde_json::to_vec_pretty(value)?),
    })
}

fn is_config_file(path: &str, length: u64) -> bool {
    length <= MAX_CONFIG_FILE_BYTES
        && Path::new(path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                CONFIG_EXTENSIONS
                    .iter()
                    .any(|allowed| extension.eq_ignore_ascii_case(allowed))
            })
}

/// The name of the file in `source` that was written last.
fn latest_file(source: &Source) -> crate::Result<Option<String>> {
    let entries = source
        .folder
        .list(None)
        .map_err(|error| source.error(error, ""))?;
    Ok(entries
        .into_iter()
        .filter(|(_, metadata)| metadata.is_file())
        .filter_map(|(name, metadata)| {
            Some((metadata.modified().ok()?.into_std(), name))
        })
        .max()
        .map(|(_, name)| name))
}

/// The files an export will hold.
struct Collector<'a> {
    files: Vec<ExportFile>,
    excluded_paths: &'a [PathBuf],
    cancel: &'a CancellationToken,
}

impl Collector<'_> {
    fn add_instance_logs(
        &mut self,
        source: &Source,
        prefix: &str,
    ) -> crate::Result<()> {
        for name in ["logs", "crash-reports"] {
            self.add(source, name, &format!("{prefix}{name}"), Redaction::Log)?;
        }
        let entries = source
            .folder
            .list(None)
            .map_err(|error| source.error(error, ""))?;
        for (name, metadata) in entries {
            if name.starts_with("hs_err_pid") && name.ends_with(".log") {
                let archive_name = format!("{prefix}{name}");
                self.add_entry(
                    source,
                    name,
                    &metadata,
                    &archive_name,
                    Redaction::Log,
                )?;
            }
        }
        Ok(())
    }

    fn add_java_crash(
        &mut self,
        java_crash: &Path,
        archive_name: &str,
    ) -> crate::Result<()> {
        if let Some(folder) = java_crash.parent()
            && let Some(source) = Source::open(folder)?
        {
            self.add(&source, JAVA_CRASH, archive_name, Redaction::Log)?;
        }
        Ok(())
    }

    /// Adds the file at `path`, or the files in the folder there, if there is one.
    fn add(
        &mut self,
        source: &Source,
        path: &str,
        archive_name: &str,
        redaction: Redaction,
    ) -> crate::Result<()> {
        match source.folder.metadata(path) {
            Ok(metadata) => self.add_entry(
                source,
                path.to_owned(),
                &metadata,
                archive_name,
                redaction,
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(())
            }
            Err(error) => Err(source.error(error, path).into()),
        }
    }

    /// Adds the files in the folder at `path`, or in `source` itself for `None`.
    fn add_folder(
        &mut self,
        source: &Source,
        path: Option<&str>,
        archive_name: &str,
        redaction: Redaction,
    ) -> crate::Result<()> {
        let entries = match source.folder.list(path) {
            Ok(entries) => entries,
            // Too deep, or since it was found deleted or replaced by a link or file.
            Err(error) if is_gone(&error) => return Ok(()),
            Err(error) => {
                return Err(source
                    .error(error, path.unwrap_or_default())
                    .into());
            }
        };
        for (name, metadata) in entries {
            let archive_name = format!("{archive_name}/{name}");
            let path = match path {
                Some(path) => format!("{path}/{name}"),
                None => name,
            };
            self.add_entry(source, path, &metadata, &archive_name, redaction)?;
        }
        Ok(())
    }

    fn add_entry(
        &mut self,
        source: &Source,
        path: String,
        metadata: &Metadata,
        archive_name: &str,
        redaction: Redaction,
    ) -> crate::Result<()> {
        if self.cancel.is_cancelled() {
            return Ok(());
        }
        if metadata.is_dir() {
            return self.add_folder(
                source,
                Some(&path),
                archive_name,
                redaction,
            );
        }
        let length = metadata.len();
        if !metadata.is_file()
            || (redaction == Redaction::Config
                && !is_config_file(&path, length))
            || std::fs::canonicalize(source.root.join(&path))
                .is_ok_and(|path| self.excluded_paths.contains(&path))
        {
            return Ok(());
        }
        let gzip_name = archive_name
            .strip_suffix(".gz")
            .filter(|_| redaction != Redaction::None);
        self.files.push(ExportFile {
            root: Arc::clone(&source.root),
            path,
            name: gzip_name.unwrap_or(archive_name).to_string(),
            length,
            redaction,
            gzip: gzip_name.is_some(),
        });
        Ok(())
    }
}

/// Whether `error` says that the file or folder is not there anymore, or that a link took its
/// place.
fn is_gone(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidInput
    )
}

/// Zips what `collect` finds, then `entries`, to a temporary file that becomes `export_path` once
/// it is whole. `false` when canceled, which leaves nothing behind.
async fn write_archive(
    export_path: PathBuf,
    redactor: Redactor,
    entries: Vec<ExportEntry>,
    source_files: Option<tempfile::TempDir>,
    cancel: CancellationToken,
    on_progress: impl Fn(DebugInfoExportProgress) + Send + Sync + 'static,
    collect: impl FnOnce(&mut Collector) -> crate::Result<()> + Send + 'static,
) -> crate::Result<bool> {
    let mut buffer = vec![0; 64 * 1024];

    tokio::task::spawn_blocking(move || -> crate::Result<bool> {
        let _source_files = source_files;
        let parent = export_path.parent().ok_or(ErrorKind::InputError(
            "export path has no parent directory".to_string(),
        ))?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        let excluded_paths = [
            std::fs::canonicalize(temporary.path())?,
            std::fs::canonicalize(&export_path)
                .unwrap_or_else(|_| export_path.clone()),
        ];
        let mut collector = Collector {
            files: Vec::new(),
            excluded_paths: &excluded_paths,
            cancel: &cancel,
        };
        collect(&mut collector)?;
        let mut files = collector.files;
        if cancel.is_cancelled() {
            return Ok(false);
        }

        // Folders and files get named after servers and players.
        let mut names = HashSet::new();
        for file in &mut files {
            let name = redactor.apply(std::mem::take(&mut file.name).into());
            let name = String::from_utf8_lossy(&name).into_owned();
            file.name = name.clone();
            let mut copies = 1;
            while !names.insert(file.name.clone()) {
                copies += 1;
                file.name = format!("{name}.{copies}");
            }
        }

        let total_bytes = files.iter().map(|file| file.length).sum();
        let mut progress = DebugInfoExportProgress {
            stage: DebugInfoExportStage::Exporting,
            processed_bytes: 0,
            total_bytes: Some(total_bytes),
        };
        on_progress(progress);
        let mut last_sent = Instant::now();
        let mut archive =
            ZipWriter::new(BufWriter::new(temporary.as_file_mut()));
        for file in files {
            if cancel.is_cancelled() {
                return Ok(false);
            }
            let path = file.root.join(&file.path);
            let failed = |error| IOError::with_path(error, &path);
            let opened = match Folder::open(&file.root)
                .and_then(|folder| folder.open_file(&file.path))
            {
                Err(error) if is_gone(&error) => None,
                opened => opened.map_err(failed)?,
            };
            let Some(input) = opened else {
                progress.total_bytes =
                    progress.total_bytes.map(|total| total - file.length);
                continue;
            };
            let mut input = input.take(file.length);
            if file.redaction != Redaction::None {
                let mut reader: Box<dyn BufRead> = if file.gzip {
                    Box::new(BufReader::new(GzDecoder::new(input)))
                } else {
                    Box::new(BufReader::new(input))
                };
                if file.redaction == Redaction::Config {
                    let mut contents = Vec::new();
                    reader.read_to_end(&mut contents).map_err(failed)?;
                    progress.processed_bytes += file.length;
                    let Some(contents) = redactor.apply_config(contents) else {
                        tracing::warn!(
                            "Leaving {} out of the debug info export since it has a multiline secret value",
                            file.name
                        );
                        continue;
                    };
                    archive
                        .start_file(&file.name, file_options())
                        .map_err(std::io::Error::from)?;
                    archive.write_all(&contents)?;
                    continue;
                }
                archive
                    .start_file(
                        &file.name,
                        file_options().large_file(
                            file.gzip
                                || file.length >= zip::ZIP64_BYTES_THR / 2,
                        ),
                    )
                    .map_err(std::io::Error::from)?;
                let mut lines = LogLines {
                    reader,
                    left: if file.gzip {
                        MAX_UNPACKED_LOG_BYTES
                    } else {
                        u64::MAX
                    },
                    in_long_line: false,
                };
                loop {
                    if cancel.is_cancelled() {
                        return Ok(false);
                    }
                    let line = match lines.next_line() {
                        Ok(Some(line)) => line,
                        Ok(None) => break,
                        Err(error) if file.gzip => {
                            tracing::warn!(
                                "Failed to decompress {} for debug info export, keeping the part read before the error: {error}",
                                path.display()
                            );
                            break;
                        }
                        Err(error) => {
                            return Err(failed(error).into());
                        }
                    };
                    archive.write_all(&redactor.apply(line))?;
                }
                progress.processed_bytes += file.length;
                if last_sent.elapsed() >= Duration::from_millis(200) {
                    on_progress(progress);
                    last_sent = Instant::now();
                }
                continue;
            }
            archive
                .start_file(
                    &file.name,
                    file_options()
                        .large_file(file.length >= zip::ZIP64_BYTES_THR),
                )
                .map_err(std::io::Error::from)?;
            let mut copied = 0;
            loop {
                if cancel.is_cancelled() {
                    return Ok(false);
                }
                let count = std::io::Read::read(&mut input, &mut buffer)
                    .map_err(failed)?;
                if count == 0 {
                    break;
                }
                archive.write_all(&buffer[..count])?;
                copied += count as u64;
                progress.processed_bytes += count as u64;
                if last_sent.elapsed() >= Duration::from_millis(200) {
                    on_progress(progress);
                    last_sent = Instant::now();
                }
            }
            progress.total_bytes = progress
                .total_bytes
                .map(|total| total - (file.length - copied));
        }
        if cancel.is_cancelled() {
            return Ok(false);
        }
        progress.stage = DebugInfoExportStage::Finishing;
        on_progress(progress);
        for entry in entries {
            archive
                .start_file(entry.name, file_options())
                .map_err(std::io::Error::from)?;
            archive.write_all(&entry.contents)?;
        }
        archive.finish().map_err(std::io::Error::from)?.flush()?;
        temporary.as_file().sync_all()?;
        if cancel.is_cancelled() {
            return Ok(false);
        }
        #[expect(clippy::disallowed_methods, reason = "synced just above")]
        temporary
            .persist(&export_path)
            .map_err(|error| IOError::with_path(error.error, &export_path))?;
        Ok(true)
    })
    .await?
}

/// A log's lines, without what does not fit in memory. A note takes its place, as a part of a line
/// could end in half a secret, which nothing recognizes.
pub(super) struct LogLines<R> {
    pub(super) reader: R,
    /// How many bytes it may still read.
    pub(super) left: u64,
    /// Whether the reader is somewhere in a line, whose rest is left out.
    pub(super) in_long_line: bool,
}

impl<R: BufRead> LogLines<R> {
    /// The next line, empty for more of one that is left out. `None` at the end.
    pub(super) fn next_line(&mut self) -> std::io::Result<Option<Vec<u8>>> {
        if self.left == 0 {
            return Ok(None);
        }
        let mut line = Vec::new();
        let count = self
            .reader
            .by_ref()
            .take(MAX_LOG_LINE_BYTES)
            .read_until(b'\n', &mut line)? as u64;
        if count == 0 {
            return Ok(None);
        }
        self.left = self.left.saturating_sub(count);
        if self.left == 0 {
            return Ok(Some(b"{REST_OF_LOG_LEFT_OUT}\n".to_vec()));
        }
        let ends = count < MAX_LOG_LINE_BYTES || line.ends_with(b"\n");
        let started = std::mem::replace(&mut self.in_long_line, !ends);
        Ok(Some(match (started, ends) {
            (false, true) => line,
            (false, false) => b"{LONG_LINE_LEFT_OUT}\n".to_vec(),
            (true, _) => Vec::new(),
        }))
    }
}

fn file_options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::{add_instance, add_server, engine, link_dir};
    use ::instances::{EditInstance, ServerConfigPatch};
    use std::collections::BTreeMap;
    use std::fs::File;

    fn read_zip(path: &Path) -> BTreeMap<String, String> {
        let mut archive =
            zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
        (0..archive.len())
            .map(|index| {
                let mut file = archive.by_index(index).unwrap();
                let mut contents = String::new();
                file.read_to_string(&mut contents).unwrap();
                (file.name().unwrap().into_owned(), contents)
            })
            .collect()
    }

    fn write(path: PathBuf, contents: impl AsRef<[u8]>) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    #[test]
    fn a_log_keeps_its_lines_without_what_does_not_fit_in_memory() {
        let read = |log: &str, left| {
            let mut lines = LogLines {
                reader: log.as_bytes(),
                left,
                in_long_line: false,
            };
            let mut text = Vec::new();
            while let Some(line) = lines.next_line().unwrap() {
                text.extend(line);
            }
            String::from_utf8(text).unwrap()
        };
        let long = "x".repeat(MAX_LOG_LINE_BYTES as usize * 2 + 1);
        assert_eq!(
            read(&format!("one\n{long}\ntwo\nthree"), u64::MAX),
            "one\n{LONG_LINE_LEFT_OUT}\ntwo\nthree"
        );
        assert_eq!(
            read("one\ntwo\nthree\n", 8),
            "one\n{REST_OF_LOG_LEFT_OUT}\n"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_instance_export_holds_its_own_files_with_secrets_hidden() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let state = engine(dir.path().join("app")).await;
        add_instance(&state, "mine", "mine").await;
        add_instance(&state, "other", "other").await;
        sqlx::query("UPDATE instance_launch_overrides SET overrides = jsonb(?) WHERE instance_id = 'mine'")
            .bind(serde_json::json!({
                "custom_env_vars": [["API", "env-secret"]],
                "extra_launch_args": ["-Xmx2G", "-Dkey=arg-secret", "bare-secret"],
                "hooks": { "pre_launch": "curl hook-secret", "wrapper": null, "post_exit": null },
            }).to_string())
            .execute(state.pool.pool())
            .await
            .unwrap();
        let instances = state.directories.instances_dir();
        let mine = instances.join("mine");
        write(mine.join("logs/latest.log"), "Joined 203.0.113.7:25565\n");
        write(mine.join("crash-reports/crash.txt"), "at /home/steve/x\n");
        write(mine.join("hs_err_pid1.log"), "USERNAME=steve\n");
        write(
            java_crash(&state.directories.run_folder("mine")),
            "USERNAME=steve\n",
        );
        write(mine.join("config/bot.toml"), "token = \"config-secret\"\n");
        write(
            mine.join("config/tables.json"),
            r#"{"token": {"a": "table-secret"}}"#,
        );
        write(mine.join("config/map/203.0.113.7.txt"), "one\n");
        write(mine.join("config/map/203.0.113.8.txt"), "two\n");
        write(mine.join("config/icon.png"), "image");
        write(
            mine.join("config/huge.json"),
            vec![b' '; MAX_CONFIG_FILE_BYTES as usize + 1],
        );
        write(mine.join("mods/my-mod.jar"), "jar");
        write(mine.join("saves/World/level.dat"), "world");
        write(instances.join("other/logs/latest.log"), "other\n");
        let elsewhere = dir.path().join("elsewhere");
        write(elsewhere.join("private.txt"), "mine\n");
        link_dir(&elsewhere, &mine.join("config").join("linked"));

        let path = dir.path().join("export.zip");
        let saved = state
            .diagnostics
            .export_instance(
                "mine",
                InstanceContentSnapshot::load(&state, "mine"),
                path.clone(),
                CancellationToken::new(),
                |_| {},
            )
            .await
            .unwrap();
        assert!(saved);

        let files = read_zip(&path);
        assert_eq!(
            files.keys().collect::<Vec<_>>(),
            [
                "config/bot.toml",
                "config/map/{IPV4_ADDRESS}.txt",
                "config/map/{IPV4_ADDRESS}.txt.2",
                "content.json",
                "content.txt",
                "crash-reports/crash.txt",
                "environment.json",
                "hs_err_pid1.log",
                "instance.json",
                "java-crash.log",
                "logs/latest.log",
            ]
        );
        assert_eq!(files["config/bot.toml"], "token = \"{REDACTED}\"\n");
        assert_eq!(files["logs/latest.log"], "Joined {IPV4_ADDRESS}:25565\n");
        assert!(files["instance.json"].contains("-Xmx2G"));
        assert!(files["content.txt"].contains("File:    my-mod.jar"));
        for (name, contents) in &files {
            assert!(
                !contents.contains("-secret") && !contents.contains("steve"),
                "{name}: {contents}"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_servers_export_hides_secrets_in_its_java_flags() {
        let dir = tempfile::tempdir().unwrap();
        let state = engine(dir.path().join("app")).await;
        add_server(&state, "server", "server", 25565).await;
        let flags = ["-Xmx2G", "-Dkey=arg-secret"].map(str::to_owned);
        let server = ServerConfigPatch {
            java_args: Some(Some(flags.into())),
            ..Default::default()
        };
        let change = EditInstance {
            server: Some(server),
            ..Default::default()
        };
        state.instances.edit("server", change).await.unwrap();
        let folder = state.directories.instances_dir().join("server");
        write(folder.join("logs/latest.log"), "Done\n");

        let path = dir.path().join("export.zip");
        let saved = state
            .diagnostics
            .export_instance(
                "server",
                InstanceContentSnapshot::load(&state, "server"),
                path.clone(),
                CancellationToken::new(),
                |_| {},
            )
            .await
            .unwrap();
        assert!(saved);

        let instance = &read_zip(&path)["instance.json"];
        assert!(instance.contains("-Xmx2G"), "{instance}");
        assert!(!instance.contains("arg-secret"), "{instance}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_app_export_holds_the_database_without_what_is_private() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let state = engine(dir.path().join("app")).await;
        add_instance(&state, "mine", "mine").await;
        add_server(&state, "server", "server", 25565).await;
        sqlx::raw_sql(
            r#"
            CREATE TABLE host_accounts (token TEXT);
            INSERT INTO host_accounts VALUES ('private-account');
            UPDATE instances SET icon_path = 'private-icon';
            UPDATE instance_launch_overrides
                SET overrides = jsonb('{"custom_env_vars": [["API", "private-variable"]]}');
            UPDATE instance_servers SET java_path = 'private-server-java';
            INSERT INTO attached_world_data (instance_id, world_type, world_id)
                VALUES ('mine', 'server', 'private-address');
            INSERT INTO running_games
                VALUES ('mine', 1, 1, TRUE, TRUE, TRUE, 'private-command', '[["API", "private-variable"]]');
            INSERT INTO java_versions (major_version, full_version, architecture, path)
                VALUES (21, '21', 'x64', 'private-path');
            "#,
        )
        .execute(state.pool.pool())
        .await
        .unwrap();

        let path = dir.path().join("export.zip");
        assert!(
            state
                .diagnostics
                .export(path.clone(), CancellationToken::new(), |_| {},)
                .await
                .unwrap()
        );

        let mut archive =
            zip::ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let mut database = Vec::new();
        archive
            .by_name("database/database.db")
            .unwrap()
            .read_to_end(&mut database)
            .unwrap();
        assert!(!String::from_utf8_lossy(&database).contains("private-"));
        let copy = dir.path().join("copy.db");
        std::fs::write(&copy, database).unwrap();
        let mut copy = SqliteConnection::connect_with(
            &SqliteConnectOptions::new().filename(copy),
        )
        .await
        .unwrap();
        let ids: Vec<String> =
            sqlx::query_scalar("SELECT id FROM instances ORDER BY id")
                .fetch_all(&mut copy)
                .await
                .unwrap();
        assert_eq!(ids, ["mine", "server"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_canceled_export_leaves_nothing_behind() {
        crate::install_crypto_provider();
        let dir = tempfile::tempdir().unwrap();
        let state = engine(dir.path().join("app")).await;
        add_instance(&state, "mine", "mine").await;
        let log = state
            .directories
            .instances_dir()
            .join("mine/logs/latest.log");
        write(log, "line\n");
        let saves = dir.path().join("saves");
        std::fs::create_dir(&saves).unwrap();

        let cancel = CancellationToken::new();
        let saved = state
            .diagnostics
            .export_instance(
                "mine",
                InstanceContentSnapshot::load(&state, "mine"),
                saves.join("export.zip"),
                cancel.clone(),
                move |progress| {
                    if matches!(progress.stage, DebugInfoExportStage::Exporting)
                    {
                        cancel.cancel();
                    }
                },
            )
            .await
            .unwrap();

        assert!(!saved);
        assert_eq!(std::fs::read_dir(&saves).unwrap().count(), 0);
    }
}
