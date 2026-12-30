//! An instance's game logs: the files its game wrote, and what the running one prints.

use std::fmt::Write as _;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use copal_files::Folder;

use super::{Diagnostics, SavedMinecraftAccount, redactions};
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::{ErrorKind, util::io::IOError};

rsfx::import!({ Log, LogType } from "@amberite/contracts/engine");

/// Why a log was not read or removed.
#[derive(Debug, thiserror::Error)]
pub(crate) enum LogError {
    #[error("there is no such log")]
    Missing,
    #[error("the file is not a log")]
    NotALog,
    #[error("another program holds the log")]
    InUse,
    #[error(transparent)]
    Other(#[from] crate::Error),
}

impl LogError {
    /// An I/O failure on the log at `path`.
    fn io(error: std::io::Error, path: &Path) -> Self {
        if error.kind() == std::io::ErrorKind::NotFound {
            Self::Missing
        } else if copal_files::is_held_elsewhere(&error) {
            Self::InUse
        } else {
            Self::Other(IOError::with_path(error, path).into())
        }
    }
}

impl Diagnostics {
    /// The instance's log files and crash reports, newest first.
    pub(crate) async fn logs(
        &self,
        instance_id: &str,
        without_output: bool,
    ) -> Result<Vec<Log>, LogError> {
        let accounts = if without_output {
            Vec::new()
        } else {
            self.secrets.saved().await?.minecraft
        };
        let mut logs = Vec::new();
        for log_type in [LogType::InfoLog, LogType::CrashReport] {
            let folder = self.log_folder(instance_id, &log_type).await?;
            for (filename, created) in folder.files()? {
                let output = if without_output {
                    None
                } else {
                    Some(self.read_log(&folder, &filename, &accounts).await?)
                };
                logs.push(Log {
                    log_type: log_type.clone(),
                    filename,
                    age: created
                        .duration_since(SystemTime::UNIX_EPOCH)
                        .unwrap_or(Duration::ZERO)
                        .as_secs(),
                    output,
                });
            }
        }
        logs.sort_by(|a, b| {
            b.age.cmp(&a.age).then(b.filename.cmp(&a.filename))
        });
        Ok(logs)
    }

    /// What the log file `filename` holds. The name is one plain file name.
    pub(crate) async fn log(
        &self,
        instance_id: &str,
        log_type: &LogType,
        filename: &str,
    ) -> Result<String, LogError> {
        let folder = self.log_folder(instance_id, log_type).await?;
        let accounts = self.secrets.saved().await?.minecraft;
        self.read_log(&folder, filename, &accounts).await
    }

    pub(crate) async fn delete_log(
        &self,
        instance_id: &str,
        log_type: &LogType,
        filename: &str,
    ) -> Result<(), LogError> {
        let folder = self.log_folder(instance_id, log_type).await?;
        folder.remove(filename).await
    }

    /// The lines a running game printed, as one text to show.
    pub(crate) async fn live_log(
        &self,
        lines: Vec<String>,
    ) -> crate::Result<String> {
        let compacted = compact_duplicate_lines(&lines.join("\n"));
        let accounts = self.secrets.saved().await?.minecraft;
        self.warn_of_compaction("live log", compacted.stats).await;
        Ok(redactions::censor_log(compacted.output, &accounts))
    }

    async fn log_folder(
        &self,
        instance_id: &str,
        log_type: &LogType,
    ) -> crate::Result<LogFolder> {
        let instance =
            instance_rows::get_instance_by_id(instance_id, &self.pool)
                .await?
                .ok_or_else(|| {
                    ErrorKind::InputError("unknown instance".to_string())
                })?;
        let root = self.directories.instances_dir().join(&instance.path);
        let name = match log_type {
            LogType::InfoLog => "logs",
            LogType::CrashReport => "crash-reports",
        };
        Ok(LogFolder {
            path: root.join(name),
            name,
            server: if instance.kind.is_client() {
                None
            } else {
                Some(
                    Folder::open(&root)
                        .map_err(|error| IOError::with_path(error, &root))?,
                )
            },
        })
    }

    async fn read_log(
        &self,
        folder: &LogFolder,
        filename: &str,
        accounts: &[SavedMinecraftAccount],
    ) -> Result<String, LogError> {
        let path = folder.path.join(filename);
        let gzipped = match path.extension().and_then(|ext| ext.to_str()) {
            Some("gz") => true,
            Some("log" | "txt") => false,
            _ => return Err(LogError::NotALog),
        };
        let file = folder.open(filename)?;
        // A log can run to hundreds of megabytes: read on a runtime thread, it would stall the
        // tasks queued behind it.
        let compacted = tokio::task::spawn_blocking(move || {
            let mut file = std::io::BufReader::new(file);
            let compacted = if gzipped {
                read_compacted_log(&mut std::io::BufReader::new(
                    flate2::read::GzDecoder::new(file),
                ))
            } else {
                read_compacted_log(&mut file)
            };
            compacted.map_err(|error| IOError::with_path(error, &path))
        })
        .await
        .map_err(crate::Error::from)?
        .map_err(crate::Error::from)?;
        self.warn_of_compaction(filename, compacted.stats).await;
        Ok(redactions::censor_log(compacted.output, accounts))
    }

    async fn warn_of_compaction(
        &self,
        file_name: &str,
        stats: LogCompactionStats,
    ) {
        if stats.compacted_runs == 0 {
            return;
        }

        let _ = crate::feeds::emit_warning(&self.feeds, &format!(
            "Modrinth App has compacted {} repeated log lines in {} before displaying it for performance reasons.",
            format_count(stats.compacted_lines),
            file_name,
        ))
        .await;
    }
}

/// Where an instance keeps one kind of log.
struct LogFolder {
    path: PathBuf,
    /// Its name in the instance's folder.
    name: &'static str,
    /// A server's folder, which its logs are reached through as a handle, so a link or FIFO a mod
    /// planted there is never followed or read. `None` for a player's instance.
    server: Option<Folder>,
}

impl LogFolder {
    /// Each file's name, and when it was created.
    fn files(&self) -> crate::Result<Vec<(String, SystemTime)>> {
        let failed = |error| IOError::with_path(error, &self.path);
        let mut files = Vec::new();
        if let Some(folder) = &self.server {
            // No folder, or a link where it should be, holds no logs.
            let Ok(dir) = folder.open_dir(Some(self.name)) else {
                return Ok(files);
            };
            for entry in dir.entries().map_err(failed)?.filter_map(Result::ok) {
                if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    continue;
                }
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                let created = entry
                    .metadata()
                    .and_then(|metadata| metadata.created())
                    .map_or(SystemTime::UNIX_EPOCH, |time| time.into_std());
                files.push((name, created));
            }
        } else if self.path.exists() {
            for entry in std::fs::read_dir(&self.path).map_err(failed)? {
                let entry = entry.map_err(failed)?;
                let created = entry
                    .metadata()?
                    .created()
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                if entry.path().is_file() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    files.push((name, created));
                }
            }
        }
        Ok(files)
    }

    fn open(&self, filename: &str) -> Result<std::fs::File, LogError> {
        let path = self.path.join(filename);
        let Some(folder) = &self.server else {
            return std::fs::File::open(&path)
                .map_err(|error| LogError::io(error, &path));
        };
        match folder.open_file(&format!("{}/{filename}", self.name)) {
            Ok(Some(file)) => Ok(file.into_std()),
            Ok(None) => Err(LogError::Missing),
            // A link or anything but a plain file.
            Err(error) if error.kind() == std::io::ErrorKind::InvalidInput => {
                Err(LogError::Missing)
            }
            Err(error) => Err(LogError::io(error, &path)),
        }
    }

    async fn remove(&self, filename: &str) -> Result<(), LogError> {
        let path = self.path.join(filename);
        let removed = match &self.server {
            Some(folder) => {
                // Only a plain file: never a link, or what is behind one.
                let name = format!("{}/{filename}", self.name);
                if !folder
                    .metadata(&name)
                    .is_ok_and(|metadata| metadata.is_file())
                {
                    return Err(LogError::Missing);
                }
                folder.remove(&name)
            }
            None => tokio::fs::remove_file(&path).await,
        };
        removed.map_err(|error| LogError::io(error, &path))
    }
}

const LOG_COMPACTION_THRESHOLD: usize = 20;

#[derive(Clone, Copy, Debug, Default)]
struct LogCompactionStats {
    compacted_runs: usize,
    compacted_lines: usize,
}

struct CompactedLog {
    output: String,
    stats: LogCompactionStats,
}

fn split_line_ending(line: &str) -> (&str, &str) {
    if let Some(line) = line.strip_suffix("\r\n") {
        (line, "\r\n")
    } else if let Some(line) = line.strip_suffix('\n') {
        (line, "\n")
    } else if let Some(line) = line.strip_suffix('\r') {
        (line, "\r")
    } else {
        (line, "")
    }
}

fn push_compacted_log_run(
    output: &mut String,
    stats: &mut LogCompactionStats,
    line: &str,
    line_ending: &str,
    count: usize,
) {
    if count >= LOG_COMPACTION_THRESHOLD {
        output.push_str(line);
        let _ = write!(output, " (x{count} times - compacted by Modrinth App)");
        output.push_str(line_ending);
        stats.compacted_runs += 1;
        stats.compacted_lines += count;
    } else {
        for _ in 0..count {
            output.push_str(line);
            output.push_str(line_ending);
        }
    }
}

fn read_compacted_log<R: BufRead>(
    reader: &mut R,
) -> std::io::Result<CompactedLog> {
    let mut output = String::new();
    let mut stats = LogCompactionStats::default();
    let mut buffer = Vec::new();
    let mut current_line: Option<String> = None;
    let mut current_line_ending = String::new();
    let mut current_count = 0usize;

    loop {
        buffer.clear();
        let bytes_read = reader.read_until(b'\n', &mut buffer)?;
        if bytes_read == 0 {
            break;
        }

        let line = String::from_utf8_lossy(&buffer);
        let (line, line_ending) = split_line_ending(&line);

        match current_line.as_deref() {
            Some(current) if current == line => {
                current_count += 1;
                if current_line_ending.is_empty() && !line_ending.is_empty() {
                    current_line_ending = line_ending.to_string();
                }
            }
            _ => {
                if let Some(current) = current_line.take() {
                    push_compacted_log_run(
                        &mut output,
                        &mut stats,
                        &current,
                        &current_line_ending,
                        current_count,
                    );
                }

                current_line = Some(line.to_string());
                current_line_ending = line_ending.to_string();
                current_count = 1;
            }
        }
    }

    if let Some(current) = current_line {
        push_compacted_log_run(
            &mut output,
            &mut stats,
            &current,
            &current_line_ending,
            current_count,
        );
    }

    Ok(CompactedLog { output, stats })
}

fn compact_duplicate_lines(input: &str) -> CompactedLog {
    let mut reader = std::io::Cursor::new(input.as_bytes());
    read_compacted_log(&mut reader)
        .expect("compacting an in-memory log should not fail")
}

fn format_count(count: usize) -> String {
    let raw = count.to_string();
    let mut formatted = String::with_capacity(raw.len() + raw.len() / 3);
    for (index, character) in raw.chars().enumerate() {
        if index > 0 && (raw.len() - index).is_multiple_of(3) {
            formatted.push(',');
        }
        formatted.push(character);
    }
    formatted
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    // Which program holds a log is not something every OS lets a test arrange, so the mapping is
    // tested on the errors it receives.
    #[test]
    fn an_io_failure_names_the_problem_of_a_log() {
        let of = |kind: ErrorKind| {
            LogError::io(kind.into(), Path::new("latest.log"))
        };
        assert!(matches!(of(ErrorKind::NotFound), LogError::Missing));
        assert!(matches!(of(ErrorKind::ResourceBusy), LogError::InUse));
        assert!(matches!(
            of(ErrorKind::PermissionDenied),
            LogError::Other(_)
        ));
    }
}
