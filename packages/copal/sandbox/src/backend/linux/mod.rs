pub mod bubblewrap;
mod dbus_proxy;
mod file_sharing;
pub mod flatpak;

use std::{
    ffi::CStr,
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
};

use crate::{ForbiddenBy, backend::unix::cvt};

use std::{
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, anyhow};
use tokio::fs;

pub async fn find_command(
    command: &(impl AsRef<OsStr> + ?Sized),
) -> Result<PathBuf> {
    find_command_(command.as_ref()).await
}

async fn find_command_(command: &OsStr) -> Result<PathBuf> {
    let path = env::var_os("PATH").context("missing `PATH`")?;
    for mut path in env::split_paths(&path) {
        if !path.is_absolute() {
            continue;
        }
        path.push(command);
        if fs::try_exists(&path).await.unwrap_or(false) {
            return Ok(path);
        }
    }

    Err(anyhow!("command not found in `PATH`"))
}

/// Who forbids sandboxes, when Bubblewrap ended with `output` because it was not allowed to do something.
fn forbidden_by(output: &str) -> Option<ForbiddenBy> {
    const REFUSALS: [&str; 4] = [
        "No permissions to create new namespace",
        // Also when an administrator set the number of namespaces to zero
        "Creating new namespace failed",
        "Permission denied",
        "Operation not permitted",
    ];
    let refused = output.lines().any(|line| {
        line.strip_prefix("bwrap: ").is_some_and(|reason| {
            // The program, which the sandbox was ready to start
            !reason.starts_with("execvp ")
                && REFUSALS.iter().any(|refusal| reason.contains(refusal))
        })
    });
    if !refused {
        return None;
    }
    // A container has the settings of the computer around it, so it comes first
    let in_container = [
        "/.dockerenv",
        "/run/.containerenv",
        "/run/systemd/container",
    ]
    .iter()
    .any(|path| Path::new(path).exists());
    if in_container {
        return Some(ForbiddenBy::Container);
    }
    let by_app_armor = std::fs::read_to_string(
        "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
    )
    .is_ok_and(|value| value.trim() == "1");
    Some(if by_app_armor {
        ForbiddenBy::AppArmor
    } else {
        ForbiddenBy::System
    })
}

pub struct WritableMemoryFile {
    fd: OwnedFd,
}

impl WritableMemoryFile {
    pub fn open(name: &CStr) -> anyhow::Result<Self> {
        let fd = unsafe {
            OwnedFd::from_raw_fd(cvt(libc::memfd_create(
                name.as_ptr(),
                libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
            ))?)
        };
        Ok(Self { fd })
    }

    pub fn write_filter(
        mut self,
        filter: libseccomp::ScmpFilterContext,
    ) -> anyhow::Result<OwnedFd> {
        filter.export_bpf(&self.fd)?;
        self.reset_and_seal()?;
        Ok(self.fd)
    }

    pub fn write(mut self, data: &CStr) -> anyhow::Result<OwnedFd> {
        unsafe {
            let fd = self.fd.as_raw_fd();
            cvt(libc::write(
                fd,
                data.as_ptr().cast(),
                data.count_bytes() as libc::size_t,
            ))?;
            self.reset_and_seal()?;
        }
        Ok(self.fd)
    }

    fn reset_and_seal(&mut self) -> anyhow::Result<()> {
        unsafe {
            let fd = self.fd.as_raw_fd();
            libc::lseek(fd, 0, libc::SEEK_SET);
            cvt(libc::fcntl(
                fd,
                libc::F_ADD_SEALS,
                libc::F_SEAL_SEAL
                    | libc::F_SEAL_SHRINK
                    | libc::F_SEAL_GROW
                    | libc::F_SEAL_WRITE,
            ))?;
        }
        Ok(())
    }
}

pub fn open_pipe() -> anyhow::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0, 0];
    unsafe {
        cvt(libc::pipe2(&raw mut fds as *mut _, libc::O_CLOEXEC))?;
        Ok((OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])))
    }
}

pub async fn ensure_valid_command(
    command: &crate::SandboxCommand,
) -> Result<()> {
    anyhow::ensure!(
        command.rules.internet == command.rules.this_computer,
        "Linux can't allow a sandbox the internet and this computer apart from each other"
    );
    for path in command
        .ensure_dirs_exist
        .iter()
        .chain(&command.read_only_paths)
        .chain(&command.shared_read_only_paths)
        .chain(&command.read_write_paths)
        .chain(&command.rules.folders)
        .chain(std::iter::once(&command.executable))
        .chain(command.working_directory.iter())
    {
        ensure_exposable_path(path).await?;
    }
    Ok(())
}

async fn ensure_exposable_path(path: &Path) -> Result<()> {
    let check = |path: &Path| {
        anyhow::ensure!(
            !path.starts_with("/tmp"),
            "cannot expose {}: Flatpak's private /tmp cannot be exposed through the host portal; use a persistent or cache directory instead",
            path.display()
        );
        Ok(())
    };
    check(path)?;
    for ancestor in path.ancestors() {
        match tokio::fs::canonicalize(ancestor).await {
            Ok(canonical) => return check(&canonical),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                continue;
            }
            Err(_) => break,
        }
    }
    Ok(())
}
