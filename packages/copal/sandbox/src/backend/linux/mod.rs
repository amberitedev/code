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
    let refused = refused(output)?;
    // A container has the settings of the computer around it, so it comes first
    let in_container = ["/.dockerenv", "/run/.containerenv"]
        .iter()
        .any(|path| Path::new(path).exists())
        // Windows calls its own Linux one too
        || std::fs::read_to_string("/run/systemd/container")
            .is_ok_and(|name| name.trim() != "wsl");
    if in_container {
        return Some(ForbiddenBy::Container);
    }
    let by_app_armor = refused == Refused::FirstRight
        && std::fs::read_to_string(
            "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
        )
        .is_ok_and(|value| value.trim() == "1");
    Some(if by_app_armor {
        ForbiddenBy::AppArmor
    } else {
        ForbiddenBy::System
    })
}

/// What Bubblewrap was not allowed to do.
#[derive(Debug, Eq, PartialEq)]
enum Refused {
    /// The first thing that takes an administrator's rights inside the one it made. Ubuntu's AppArmor
    /// lets anybody make one, but without those rights.
    FirstRight,
    /// Make one at all, or something later.
    Other,
}

fn refused(output: &str) -> Option<Refused> {
    output.lines().find_map(|line| {
        let reason = line.strip_prefix("bwrap: ")?;
        let starts_with =
            |texts: &[&str]| texts.iter().any(|text| reason.starts_with(text));
        // "to create" or "to creating", and "failed" also when the allowed number of them is zero
        if starts_with(&[
            "No permissions to creat",
            "Creating new namespace failed",
        ]) {
            return Some(Refused::Other);
        }
        // Files and folders of the command, which only this user may not open
        let of_the_command = starts_with(&[
            "execvp ",
            "Can't find source path",
            "Can't chdir to",
        ]);
        let denied = ["Permission denied", "Operation not permitted"]
            .iter()
            .any(|text| reason.contains(text));
        // The second one when the sandbox has no network
        let first = starts_with(&["setting up uid map", "loopback: "]);
        (denied && !of_the_command).then_some(if first {
            Refused::FirstRight
        } else {
            Refused::Other
        })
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

#[cfg(test)]
mod tests {
    use super::{Refused, refused};

    /// All of it is what Bubblewrap really said.
    #[test]
    fn a_refusal_is_told_from_a_mistake() {
        let first_right = [
            "setting up uid map: Permission denied",
            "loopback: Failed RTM_NEWADDR: Operation not permitted",
        ];
        let other = [
            "No permissions to creating new namespace, likely because the kernel does not",
            "No permissions to create new namespace, likely because the kernel does not",
            "No permissions to create a new namespace, likely because the kernel does not",
            "Failed to make / slave: Permission denied",
            "Can't mount proc on /newroot/proc: Operation not permitted",
            "pivot_root: Operation not permitted",
        ];
        let mistake = [
            "Can't find source path /root/x: Permission denied",
            "Can't chdir to /root/x: Permission denied",
            "execvp /root/java: Permission denied",
            "Unknown option --perms",
        ];
        for (reasons, expected) in [
            (first_right.as_slice(), Some(Refused::FirstRight)),
            (other.as_slice(), Some(Refused::Other)),
            (mistake.as_slice(), None),
        ] {
            for reason in reasons {
                assert_eq!(
                    refused(&format!("bwrap: {reason}")),
                    expected,
                    "{reason}"
                );
            }
        }
        assert_eq!(refused("Permission denied"), None);
    }
}
