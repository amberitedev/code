//! What install steps log, and the environment and launcher log a support report carries.

use crate::state::DirectoryInfo;
use std::fmt::Write as _;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const INSTALL_SUPPORT_LOG_TAIL_BYTES: u64 = 128 * 1024;

/// Constructs large futures outside the caller's polling frame.
#[inline(never)]
pub(super) fn install_step<
    T,
    F: std::future::Future<Output = crate::Result<T>>,
>(
    job_id: impl std::fmt::Display,
    step: &'static str,
    create: impl FnOnce() -> F,
) -> impl std::future::Future<Output = crate::Result<T>> {
    tracing::debug!(
        %job_id,
        step,
        future_size_bytes = std::mem::size_of::<F>(),
        "Preparing install step future"
    );
    let future = Box::pin(create());
    async move {
        tracing::info!(%job_id, step, "Starting install step");
        let result = future.await;
        tracing::info!(
            %job_id,
            step,
            succeeded = result.is_ok(),
            "Finished install step"
        );
        result
    }
}

pub(crate) fn write_environment_details(details: &mut String) {
    let _ = writeln!(details);
    let _ = writeln!(details, "Environment");
    let _ = writeln!(details, "App version: {}", env!("CARGO_PKG_VERSION"));
    let _ = writeln!(
        details,
        "OS: {}",
        sysinfo::System::long_os_version()
            .or_else(sysinfo::System::name)
            .unwrap_or_else(|| std::env::consts::OS.to_string())
    );
    let _ = writeln!(details, "OS kind: {}", std::env::consts::OS);
    let _ = writeln!(details, "OS family: {}", std::env::consts::FAMILY);
    let _ = writeln!(details, "Architecture: {}", std::env::consts::ARCH);
    if let Some(kernel_version) = sysinfo::System::kernel_version() {
        let _ = writeln!(details, "Kernel: {kernel_version}");
    }
}

pub(crate) async fn write_latest_log(
    details: &mut String,
    directories: &DirectoryInfo,
) {
    let _ = writeln!(details);
    let _ = writeln!(details, "Latest launcher log excerpt");
    match latest_launcher_log_tail(directories).await {
        Ok(Some((path, output))) => {
            let _ = writeln!(details, "File: {}", path.display());
            details.push_str(&output);
        }
        Ok(None) => {
            let _ = writeln!(details, "No launcher log found.");
        }
        Err(error) => {
            let _ = writeln!(details, "Unable to read launcher log: {error}");
        }
    }
}

async fn latest_launcher_log_tail(
    directories: &DirectoryInfo,
) -> crate::Result<Option<(PathBuf, String)>> {
    let Some(logs_dir) = directories.launcher_logs_dir() else {
        return Ok(None);
    };

    let entries = match std::fs::read_dir(&logs_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };

    let mut latest: Option<(PathBuf, SystemTime)> = None;
    for entry in entries {
        let entry = entry?;
        let metadata = match entry.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => continue,
        };
        let modified = metadata
            .modified()
            .or_else(|_| metadata.created())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let path = entry.path();

        match latest.as_ref() {
            Some((_, latest_modified)) if modified <= *latest_modified => {}
            _ => latest = Some((path, modified)),
        }
    }

    let Some((path, _)) = latest else {
        return Ok(None);
    };

    let output = read_file_tail(&path, INSTALL_SUPPORT_LOG_TAIL_BYTES)?;
    Ok(Some((path, output)))
}

fn read_file_tail(path: &Path, max_bytes: u64) -> crate::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(max_bytes);
    file.seek(SeekFrom::Start(start))?;

    let mut buffer = Vec::with_capacity((len - start) as usize);
    file.read_to_end(&mut buffer)?;

    let mut output = String::from_utf8_lossy(&buffer).into_owned();
    if start > 0 {
        output = format!("[first {start} bytes omitted]\n{output}");
    }

    Ok(output)
}
