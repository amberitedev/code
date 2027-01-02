//! Checks of a Java, and this computer's memory. The Java that instances run on is
//! [`Games`](crate::games::Games)' work.
use std::path::PathBuf;

use copal_run::Java;
use sysinfo::{MemoryRefreshKind, RefreshKind};

use crate::state::JavaVersion;

/// Checks the Java at `path`, its program or the folder it is installed in.
pub async fn check_jre(path: PathBuf) -> crate::Result<JavaVersion> {
    Ok(Java::check(&path).await?.into())
}

/// Whether `path` is a working Java of `major_version`.
pub async fn test_jre(
    path: PathBuf,
    major_version: u32,
) -> crate::Result<bool> {
    match Java::check(&path).await {
        Ok(java) => Ok(java.major == major_version),
        Err(error) => {
            tracing::warn!("{error}");
            Ok(false)
        }
    }
}

impl From<Java> for JavaVersion {
    fn from(java: Java) -> Self {
        let mut path = dunce::canonicalize(&java.path).unwrap_or(java.path);
        if cfg!(windows) {
            // The Java that opens no console window for who starts it by hand.
            let windowless = path.with_file_name("javaw.exe");
            if windowless.is_file() {
                path = windowless;
            }
        }
        Self {
            parsed_version: java.major,
            version: java.version,
            architecture: java.arch,
            path: path.to_string_lossy().into_owned(),
        }
    }
}

fn system_memory_bytes() -> u64 {
    sysinfo::System::new_with_specifics(
        RefreshKind::nothing()
            .with_memory(MemoryRefreshKind::nothing().with_ram()),
    )
    .total_memory()
}

/// Recommended default max heap (MiB) for new instances based on system RAM.
pub fn default_memory_max_mb() -> u32 {
    const BYTES_PER_GIB: u64 = 1024 * 1024 * 1024;
    let system_gib = system_memory_bytes() / BYTES_PER_GIB;

    if system_gib < 8 {
        1024 * 2
    } else if system_gib >= 24 {
        1024 * 6
    } else {
        1024 * 4
    }
}

// Gets maximum memory in KiB.
pub async fn get_max_memory() -> crate::Result<u64> {
    Ok(system_memory_bytes() / 1024)
}
