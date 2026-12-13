use std::fmt::Write as _;
use std::io::{BufRead, SeekFrom};
use std::time::SystemTime;

use anyhow::bail;
use futures::TryFutureExt;
use serde::{Deserialize, Serialize};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};

use crate::{
    Engine, ErrorKind,
    sandbox::Folder,
    util::io::{self, IOError},
};
use contracts::Side;

pub use crate::util::redactions::CensoredString;

#[derive(Serialize, Debug)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub struct Logs {
    pub log_type: LogType,
    pub filename: String,
    pub age: u64,
    pub output: Option<CensoredString>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, Eq, PartialEq)]
#[cfg_attr(feature = "export-ts", derive(ts_rs::TS))]
pub enum LogType {
    InfoLog,
    CrashReport,
}

/// What a log call fails with that its caller can act on. It rides on an error as context, and
/// `error.downcast_ref::<LogProblem>()` finds it again. Any other failure is a bug.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum LogProblem {
    #[error("there is no such log")]
    Missing,
    #[error("the file is not a log")]
    NotALog,
    #[error("another program holds the log")]
    InUse,
}

/// An I/O failure on the log at `path`, with the problem it names, if it names one.
fn log_io(error: std::io::Error, path: &std::path::Path) -> crate::Error {
    // Rust reports Windows' sharing and lock violations (os errors 32 and 33) as `Uncategorized`.
    let busy = error.kind() == std::io::ErrorKind::ResourceBusy
        || (cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)));
    let problem = if error.kind() == std::io::ErrorKind::NotFound {
        Some(LogProblem::Missing)
    } else if busy {
        Some(LogProblem::InUse)
    } else {
        None
    };
    let error = crate::Error::from(IOError::with_path(error, path));
    match problem {
        Some(problem) => error.context(problem),
        None => error,
    }
}

const LOG_COMPACTION_THRESHOLD: usize = 20;

#[derive(Serialize, Debug)]
pub struct LatestLogCursor {
    pub cursor: u64,
    pub output: CensoredString,
    pub new_file: bool,
}

#[derive(Clone, Copy, Debug, Default)]
struct LogCompactionStats {
    compacted_runs: usize,
    compacted_lines: usize,
}

struct CompactedLog {
    output: String,
    stats: LogCompactionStats,
}

impl LogType {
    fn folder(self) -> &'static str {
        match self {
            LogType::InfoLog => "logs",
            LogType::CrashReport => "crash-reports",
        }
    }
}

/// A server's folder, which its logs are read from through a handle ([`Folder`]), so a link or
/// FIFO a mod planted there is never followed or read. `None` on the App, which reads its own
/// folders.
fn server_folder(
    state: &Engine,
    instance_path: &str,
) -> crate::Result<Option<Folder>> {
    if state.side != Side::Server {
        return Ok(None);
    }
    let root = state.directories.instances_dir().join(instance_path);
    Ok(Some(
        Folder::open(&root).map_err(|e| IOError::with_path(e, &root))?,
    ))
}

/// The plain file `file_name` among the instance's logs of `log_type`, at `path` on the App.
fn open_log(
    state: &Engine,
    instance_path: &str,
    log_type: LogType,
    file_name: &str,
    path: &std::path::Path,
) -> crate::Result<std::fs::File> {
    let Some(folder) = server_folder(state, instance_path)? else {
        return std::fs::File::open(path).map_err(|e| log_io(e, path));
    };
    let not_found = || std::io::Error::from(std::io::ErrorKind::NotFound);
    let file =
        match folder.open_file(&format!("{}/{file_name}", log_type.folder())) {
            Ok(file) => file.ok_or_else(not_found),
            // A link or anything but a plain file.
            Err(error) if error.kind() == std::io::ErrorKind::InvalidInput => {
                Err(not_found())
            }
            Err(error) => Err(error),
        };
    Ok(file.map_err(|e| log_io(e, path))?.into_std())
}

async fn resolve_instance_path(
    instance: &str,
    state: &Engine,
) -> crate::Result<String> {
    sqlx::query_scalar!(
        "
        SELECT path
        FROM instances
        WHERE id = ? OR path = ?
        ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END
        LIMIT 1
        ",
        instance,
        instance,
        instance,
    )
    .fetch_optional(&state.pool)
    .await?
    .ok_or(
        ErrorKind::InputError(format!(
            "unknown instance id or path {instance}"
        ))
        .into(),
    )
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

async fn maybe_emit_log_compaction_warning(
    events: &crate::event::EventSink,
    file_name: &str,
    stats: LogCompactionStats,
) {
    if stats.compacted_runs == 0 {
        return;
    }

    let _ = crate::event::emit::emit_warning(events, &format!(
        "Modrinth App has compacted {} repeated log lines in {} before displaying it for performance reasons.",
        format_count(stats.compacted_lines),
        file_name,
    ))
    .await;
}

impl Logs {
    async fn build(
        state: &Engine,
        log_type: LogType,
        age: SystemTime,
        instance_path: &str,
        filename: String,
        clear_contents: Option<bool>,
    ) -> crate::Result<Self> {
        Ok(Self {
            log_type,
            age: age
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_else(|_| std::time::Duration::from_secs(0))
                .as_secs(),
            output: if clear_contents.unwrap_or(false) {
                None
            } else {
                Some(
                    get_output_by_filename_from_path(
                        state,
                        instance_path,
                        log_type,
                        &filename,
                    )
                    .await?,
                )
            },
            filename,
        })
    }
}

#[tracing::instrument(skip(state))]
pub async fn get_logs_from_type(
    state: &Engine,
    instance_id: &str,
    log_type: LogType,
    clear_contents: Option<bool>,
    logs: &mut Vec<crate::Result<Logs>>,
) -> crate::Result<()> {
    let instance_path = resolve_instance_path(instance_id, state).await?;

    let logs_folder = match log_type {
        LogType::InfoLog => state.directories.instance_logs_dir(&instance_path),
        LogType::CrashReport => {
            state.directories.crash_reports_dir(&instance_path)
        }
    };

    if let Some(folder) = server_folder(state, &instance_path)? {
        // No folder, or a link where it should be, holds no logs.
        let Ok(dir) = folder.open_dir(Some(log_type.folder())) else {
            return Ok(());
        };
        for entry in dir
            .entries()
            .map_err(|e| IOError::with_path(e, &logs_folder))?
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let Ok(file_name) = entry.file_name().into_string() else {
                continue;
            };
            let age = entry
                .metadata()
                .and_then(|metadata| metadata.created())
                .map_or(SystemTime::UNIX_EPOCH, |time| time.into_std());
            logs.push(
                Logs::build(
                    state,
                    log_type,
                    age,
                    &instance_path,
                    file_name,
                    clear_contents,
                )
                .await,
            );
        }
    } else if logs_folder.exists() {
        for entry in std::fs::read_dir(&logs_folder)
            .map_err(|e| IOError::with_path(e, &logs_folder))?
        {
            let entry: std::fs::DirEntry =
                entry.map_err(|e| IOError::with_path(e, &logs_folder))?;
            let age = entry
                .metadata()?
                .created()
                .unwrap_or(SystemTime::UNIX_EPOCH);
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if let Some(file_name) = path.file_name() {
                let file_name = file_name.to_string_lossy().to_string();
                logs.push(
                    Logs::build(
                        state,
                        log_type,
                        age,
                        &instance_path,
                        file_name,
                        clear_contents,
                    )
                    .await,
                );
            }
        }
    }
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn get_logs(
    state: &crate::Engine,
    instance_id: &str,
    clear_contents: Option<bool>,
) -> crate::Result<Vec<Logs>> {
    let mut logs = Vec::new();
    get_logs_from_type(
        state,
        instance_id,
        LogType::InfoLog,
        clear_contents,
        &mut logs,
    )
    .await?;
    get_logs_from_type(
        state,
        instance_id,
        LogType::CrashReport,
        clear_contents,
        &mut logs,
    )
    .await?;

    let mut logs = logs.into_iter().collect::<crate::Result<Vec<Logs>>>()?;
    logs.sort_by(|a, b| b.age.cmp(&a.age).then(b.filename.cmp(&a.filename)));
    Ok(logs)
}

#[tracing::instrument(skip(state))]
pub async fn get_logs_by_filename(
    state: &Engine,
    instance_id: &str,
    log_type: LogType,
    filename: String,
) -> crate::Result<Logs> {
    let instance_path = resolve_instance_path(instance_id, state).await?;

    let path = match log_type {
        LogType::InfoLog => state.directories.instance_logs_dir(&instance_path),
        LogType::CrashReport => {
            state.directories.crash_reports_dir(&instance_path)
        }
    }
    .join(&filename);

    let metadata = std::fs::metadata(&path)?;
    let age = metadata.created().unwrap_or(SystemTime::UNIX_EPOCH);

    Logs::build(state, log_type, age, &instance_path, filename, Some(true))
        .await
}

async fn get_output_by_filename_from_path(
    state: &Engine,
    instance_path: &str,
    log_type: LogType,
    file_name: &str,
) -> crate::Result<CensoredString> {
    let logs_folder = match log_type {
        LogType::InfoLog => state.directories.instance_logs_dir(instance_path),
        LogType::CrashReport => {
            state.directories.crash_reports_dir(instance_path)
        }
    };

    let path = logs_folder.join(file_name);

    let credentials = state.hooks().secrets(state).await?.minecraft;

    if let Some(ext) = path.extension() {
        if ext == "gz" {
            let file =
                open_log(state, instance_path, log_type, file_name, &path)?;
            let gz =
                flate2::read::GzDecoder::new(std::io::BufReader::new(file));
            let mut reader = std::io::BufReader::new(gz);
            let compacted = read_compacted_log(&mut reader)
                .map_err(|e| IOError::with_path(e, &path))?;
            maybe_emit_log_compaction_warning(
                &state.events,
                file_name,
                compacted.stats,
            )
            .await;
            return Ok(CensoredString::censor(compacted.output, &credentials));
        } else if ext == "log" || ext == "txt" {
            let file =
                open_log(state, instance_path, log_type, file_name, &path)?;
            let mut reader = std::io::BufReader::new(file);
            let compacted = read_compacted_log(&mut reader)
                .map_err(|e| IOError::with_path(e, &path))?;
            maybe_emit_log_compaction_warning(
                &state.events,
                file_name,
                compacted.stats,
            )
            .await;
            return Ok(CensoredString::censor(compacted.output, &credentials));
        }
    }
    bail!(LogProblem::NotALog)
}

#[tracing::instrument(skip(state))]
pub async fn get_output_by_filename(
    state: &Engine,
    instance_id: &str,
    log_type: LogType,
    file_name: &str,
) -> crate::Result<CensoredString> {
    let instance_path = resolve_instance_path(instance_id, state).await?;
    get_output_by_filename_from_path(state, &instance_path, log_type, file_name)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn delete_logs(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    let instance_path = resolve_instance_path(instance_id, state).await?;

    let logs_folder = state.directories.instance_logs_dir(&instance_path);
    for entry in std::fs::read_dir(&logs_folder)
        .map_err(|e| IOError::with_path(e, &logs_folder))?
    {
        let entry = entry.map_err(|e| IOError::with_path(e, &logs_folder))?;
        let path = entry.path();
        if path.is_dir() {
            io::remove_dir_all(&path).await?;
        }
    }
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn delete_logs_by_filename(
    state: &Engine,
    instance_id: &str,
    log_type: LogType,
    filename: &str,
) -> crate::Result<()> {
    let instance_path = resolve_instance_path(instance_id, state).await?;

    let logs_folder = match log_type {
        LogType::InfoLog => state.directories.instance_logs_dir(&instance_path),
        LogType::CrashReport => {
            state.directories.crash_reports_dir(&instance_path)
        }
    };

    let path = logs_folder.join(filename);
    if let Some(folder) = server_folder(state, &instance_path)? {
        // Only a plain file: never a link, or what is behind one.
        let name = format!("{}/{filename}", log_type.folder());
        if !folder
            .metadata(&name)
            .is_ok_and(|metadata| metadata.is_file())
        {
            return Err(log_io(
                std::io::Error::from(std::io::ErrorKind::NotFound),
                &path,
            ));
        }
        folder.remove(&name).map_err(|e| log_io(e, &path))?;
        return Ok(());
    }
    tokio::fs::remove_file(&path)
        .await
        .map_err(|e| log_io(e, &path))?;
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn get_live_log_buffer(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<CensoredString> {
    let lines = state.process_manager.get_log_buffer(instance_id);
    let joined = lines.join("\n");
    let compacted = compact_duplicate_lines(&joined);

    let credentials = state.hooks().secrets(state).await?.minecraft;
    maybe_emit_log_compaction_warning(
        &state.events,
        "live log",
        compacted.stats,
    )
    .await;
    Ok(CensoredString::censor(compacted.output, &credentials))
}

pub async fn clear_live_log_buffer(
    state: &Engine,
    instance_id: &str,
) -> crate::Result<()> {
    state.process_manager.remove_log_buffer(instance_id);
    Ok(())
}

#[tracing::instrument(skip(state))]
pub async fn get_latest_log_cursor(
    state: &crate::Engine,
    instance_id: &str,
    cursor: u64, // 0 to start at beginning of file
) -> crate::Result<LatestLogCursor> {
    get_generic_live_log_cursor(state, instance_id, "launcher_log.txt", cursor)
        .await
}

#[tracing::instrument(skip(state))]
pub async fn get_generic_live_log_cursor(
    state: &Engine,
    instance_id: &str,
    log_file_name: &str,
    mut cursor: u64, // 0 to start at beginning of file
) -> crate::Result<LatestLogCursor> {
    let instance_path = resolve_instance_path(instance_id, state).await?;
    let logs_folder = state.directories.instance_logs_dir(&instance_path);
    let path = logs_folder.join(log_file_name);
    if !path.exists() {
        // Allow silent failure if latest.log doesn't exist (as the instance may have been launched, but not yet created the file)
        return Ok(LatestLogCursor {
            cursor: 0,
            new_file: false,
            output: CensoredString::default(),
        });
    }

    let mut file = File::open(&path)
        .await
        .map_err(|e| IOError::with_path(e, &path))?;
    let metadata = file
        .metadata()
        .await
        .map_err(|e| IOError::with_path(e, &path))?;

    let mut new_file = false;
    if cursor > metadata.len() {
        // Cursor is greater than file length, reset cursor to 0
        // Likely cause is that the file was rotated while the log was being read
        cursor = 0;
        new_file = true;
    }

    let mut buffer = Vec::new();
    file.seek(SeekFrom::Start(cursor))
        .map_err(|e| IOError::with_path(e, &path))
        .await?; // Seek to cursor
    let bytes_read = file
        .read_to_end(&mut buffer)
        .map_err(|e| IOError::with_path(e, &path))
        .await?; // Read to end of file
    let output = String::from_utf8_lossy(&buffer); // Convert to String
    let compacted = compact_duplicate_lines(&output);
    let cursor = cursor + bytes_read as u64; // Update cursor

    let credentials = state.hooks().secrets(state).await?.minecraft;
    maybe_emit_log_compaction_warning(
        &state.events,
        log_file_name,
        compacted.stats,
    )
    .await;
    let output = CensoredString::censor(compacted.output, &credentials);
    Ok(LatestLogCursor {
        cursor,
        new_file,
        output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    // Which program holds a log is not something every OS lets a test arrange, so the mapping is
    // tested on the errors it receives.
    #[test]
    fn an_io_failure_names_the_problem_of_a_log() {
        for (kind, problem) in [
            (ErrorKind::NotFound, Some(LogProblem::Missing)),
            (ErrorKind::ResourceBusy, Some(LogProblem::InUse)),
            (ErrorKind::PermissionDenied, None),
        ] {
            let error = log_io(
                std::io::Error::from(kind),
                std::path::Path::new("latest.log"),
            );
            assert_eq!(error.downcast_ref::<LogProblem>().copied(), problem);
        }
    }
}
