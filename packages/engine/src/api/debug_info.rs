use crate::state::db_backup::{
    copy_db_files, create_sqlite_snapshot, remove_partial_backup,
};
use crate::util::io::IOError;
use crate::util::redactions::Redactor;
use crate::{Engine, ErrorKind};
use flate2::read::GzDecoder;
use serde::Serialize;
use sqlx::{Connection, SqliteConnection};
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// Drops the host's tables from a snapshot of its database, such as the App's accounts.
async fn engine_tables_only(snapshot: &Path) -> crate::Result<()> {
    use sqlx::Connection;
    let mut connection = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(snapshot),
    )
    .await?;
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .fetch_all(&mut connection)
    .await?;
    for table in tables {
        if !crate::state::db::TABLES.contains(&table.as_str()) {
            let drop = format!("DROP TABLE \"{}\"", table.replace('"', "\"\""));
            sqlx::raw_sql(sqlx::AssertSqlSafe(drop))
                .execute(&mut connection)
                .await?;
        }
    }
    sqlx::raw_sql("VACUUM").execute(&mut connection).await?;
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

struct ExportFile {
    path: PathBuf,
    name: String,
    length: u64,
    redact: bool,
    gzip: bool,
}

pub async fn export_debug_info(
    state: &Engine,
    export_path: PathBuf,
    cancel: CancellationToken,
    on_progress: impl Fn(DebugInfoExportProgress) + Send + Sync + 'static,
) -> crate::Result<bool> {
    on_progress(DebugInfoExportProgress {
        stage: DebugInfoExportStage::Preparing,
        processed_bytes: 0,
        total_bytes: None,
    });
    let directories = state.directories.clone();
    let redactor = Redactor::load(state).await?;
    let database_files = tempfile::tempdir()?;
    let database_snapshot = database_files.path().join("database.db");
    // Its own connection: the pool has one, and the snapshot reads the whole database.
    let options = state.pool.pool().connect_options();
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
        copy_db_files(
            state.pool.pool().connect_options().get_filename(),
            &database_snapshot,
        )
        .await?;
    }
    engine_tables_only(&database_snapshot).await?;
    if cancel.is_cancelled() {
        return Ok(false);
    }
    let mut buffer = vec![0; 64 * 1024];

    tokio::task::spawn_blocking(move || -> crate::Result<bool> {
        let parent = export_path.parent().ok_or(ErrorKind::InputError(
            "export path has no parent directory".to_string(),
        ))?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        let excluded_paths = [
            std::fs::canonicalize(temporary.path())?,
            std::fs::canonicalize(&export_path)
                .unwrap_or_else(|_| export_path.clone()),
        ];
        let mut files = Vec::new();
        collect_files(
            &mut files,
            database_files.path(),
            "database",
            false,
            &excluded_paths,
            &cancel,
        )?;
        if let Some(logs_dir) = directories.launcher_logs_dir() {
            collect_files(
                &mut files,
                &logs_dir,
                "launcher_logs",
                true,
                &excluded_paths,
                &cancel,
            )?;
        }
        let instances_dir = directories.instances_dir();
        match std::fs::read_dir(&instances_dir) {
            Ok(entries) => {
                for entry in entries {
                    if cancel.is_cancelled() {
                        return Ok(false);
                    }
                    let entry = entry?;
                    if !entry.file_type()?.is_dir() {
                        continue;
                    }
                    let instance_dir = entry.path();
                    let prefix = format!(
                        "instances/{}",
                        entry.file_name().to_string_lossy()
                    );
                    for name in ["logs", "crash-reports"] {
                        collect_files(
                            &mut files,
                            &instance_dir.join(name),
                            &format!("{prefix}/{name}"),
                            true,
                            &excluded_paths,
                            &cancel,
                        )?;
                    }
                    for file in std::fs::read_dir(&instance_dir)? {
                        if cancel.is_cancelled() {
                            return Ok(false);
                        }
                        let file = file?;
                        let name = file.file_name();
                        let name = name.to_string_lossy();
                        if name.starts_with("hs_err_pid")
                            && name.ends_with(".log")
                        {
                            collect_files(
                                &mut files,
                                &file.path(),
                                &format!("{prefix}/{name}"),
                                true,
                                &excluded_paths,
                                &cancel,
                            )?;
                        }
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(IOError::with_path(error, &instances_dir).into());
            }
        }
        if cancel.is_cancelled() {
            return Ok(false);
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
            let input = match File::open(&file.path) {
                Ok(input) => input,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    progress.total_bytes =
                        progress.total_bytes.map(|total| total - file.length);
                    continue;
                }
                Err(error) => {
                    return Err(IOError::with_path(error, &file.path).into());
                }
            };
            let mut input = input.take(file.length);
            if file.redact {
                let mut reader: Box<dyn BufRead> = if file.gzip {
                    Box::new(BufReader::new(GzDecoder::new(input)))
                } else {
                    Box::new(BufReader::new(input))
                };
                archive
                    .start_file(
                        &file.name,
                        file_options().large_file(
                            file.gzip
                                || file.length >= zip::ZIP64_BYTES_THR / 2,
                        ),
                    )
                    .map_err(std::io::Error::from)?;
                let mut line = Vec::new();
                loop {
                    if cancel.is_cancelled() {
                        return Ok(false);
                    }
                    match reader.read_until(b'\n', &mut line) {
                        Ok(0) => break,
                        Ok(_) => {}
                        Err(error) if file.gzip => {
                            tracing::warn!(
                                "Failed to decompress {} for debug info export, keeping the part read before the error: {error}",
                                file.path.display()
                            );
                            break;
                        }
                        Err(error) => {
                            return Err(
                                IOError::with_path(error, &file.path).into()
                            );
                        }
                    }
                    archive.write_all(
                        &redactor.apply(std::mem::take(&mut line)),
                    )?;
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
                    .map_err(|error| IOError::with_path(error, &file.path))?;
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
        archive
            .start_file("environment.json", file_options())
            .map_err(std::io::Error::from)?;
        serde_json::to_writer_pretty(
            &mut archive,
            &serde_json::json!({
                "exported_at": chrono::Utc::now(),
                "app_version": env!("CARGO_PKG_VERSION"),
                "os": std::env::consts::OS,
                "os_version": sysinfo::System::long_os_version(),
                "kernel_version": sysinfo::System::kernel_version(),
                "architecture": std::env::consts::ARCH,
                "config_dir": redactor.apply_path(&directories.config_dir),
            }),
        )?;
        archive.finish().map_err(std::io::Error::from)?.flush()?;
        temporary.as_file().sync_all()?;
        if cancel.is_cancelled() {
            return Ok(false);
        }
        temporary
            .persist(&export_path)
            .map_err(|error| IOError::with_path(error.error, &export_path))?;
        Ok(true)
    })
    .await?
}

fn file_options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600)
}

fn collect_files(
    files: &mut Vec<ExportFile>,
    path: &Path,
    archive_name: &str,
    redact: bool,
    excluded_paths: &[PathBuf],
    cancel: &CancellationToken,
) -> crate::Result<()> {
    if cancel.is_cancelled() {
        return Ok(());
    }
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(());
        }
        Err(error) => return Err(IOError::with_path(error, path).into()),
    };
    if metadata.is_dir() {
        let entries = std::fs::read_dir(path)
            .map_err(|error| IOError::with_path(error, path))?;
        for entry in entries {
            if cancel.is_cancelled() {
                return Ok(());
            }
            let entry = entry?;
            collect_files(
                files,
                &entry.path(),
                &format!(
                    "{archive_name}/{}",
                    entry.file_name().to_string_lossy()
                ),
                redact,
                excluded_paths,
                cancel,
            )?;
        }
    } else if metadata.is_file()
        && !std::fs::canonicalize(path)
            .is_ok_and(|path| excluded_paths.contains(&path))
    {
        let gzip_name = archive_name.strip_suffix(".gz").filter(|_| redact);
        files.push(ExportFile {
            path: path.to_path_buf(),
            name: gzip_name.unwrap_or(archive_name).to_string(),
            length: metadata.len(),
            redact,
            gzip: gzip_name.is_some(),
        });
    }
    Ok(())
}
