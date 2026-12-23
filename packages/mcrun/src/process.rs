//! Who a process is. A pid can be reused, so it only counts together with when it started.

use std::io;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    started: String,
}

impl Process {
    /// The process running as `pid` now. Never 0 or 1: those are no Java, and ending their group
    /// would on Unix end us, or everything we may end.
    pub fn running(pid: u32) -> Option<Self> {
        if pid <= 1 || i32::try_from(pid).is_err() {
            return None;
        }
        Some(Self {
            pid,
            started: platform::started(pid)?,
        })
    }

    pub fn is_running(&self) -> bool {
        Self::running(self.pid).as_ref() == Some(self)
    }

    /// Ends it and everything it started.
    pub fn kill(&self) -> io::Result<()> {
        if !self.is_running() {
            return Ok(());
        }
        match platform::kill_tree(self.pid) {
            // It just ended by itself.
            Err(_) if !self.is_running() => Ok(()),
            result => result,
        }
    }

    pub fn to_text(&self) -> String {
        format!("{} {}", self.pid, self.started)
    }

    pub fn from_text(text: &str) -> Option<Self> {
        let (pid, started) = text.trim().split_once(' ')?;
        Some(Self {
            pid: pid.parse().ok()?,
            started: started.to_owned(),
        })
    }
}

#[cfg(target_os = "linux")]
mod platform {
    pub use super::unix::kill_tree;

    /// The boot, and field 22 of `/proc/<pid>/stat`: clock ticks from that boot to the start. Field
    /// 20 is the number of threads.
    pub fn started(pid: u32) -> Option<String> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // The name in field 2 may hold spaces and parentheses; fields after it do not.
        let mut fields = stat[stat.rfind(')')? + 1..].split_whitespace();
        let zombie = fields.next()? == "Z";
        let threads = fields.nth(16)?;
        // Stays listed until its parent asks about it. With more threads than the first, it is
        // still ending.
        if zombie && matches!(threads, "0" | "1") {
            return None;
        }
        let ticks = fields.nth(1)?;
        let boot =
            std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
        Some(format!("{}:{ticks}", boot.trim()))
    }
}

#[cfg(target_os = "macos")]
mod platform {
    pub use super::unix::kill_tree;

    /// Microseconds from the epoch to the start.
    pub fn started(pid: u32) -> Option<String> {
        // SAFETY: proc_bsdinfo is plain data.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = size_of::<libc::proc_bsdinfo>() as i32;
        // SAFETY: `info` is `size` bytes.
        let written = unsafe {
            libc::proc_pidinfo(
                pid as i32,
                libc::PROC_PIDTBSDINFO,
                0,
                (&raw mut info).cast(),
                size,
            )
        };
        (written == size && info.pbi_status != libc::SZOMB).then(|| {
            (info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
                .to_string()
        })
    }
}

#[cfg(unix)]
mod unix {
    use std::io;

    /// `Start` gives every server its own process group.
    pub fn kill_tree(pid: u32) -> io::Result<()> {
        // SAFETY: kill takes no pointers.
        if unsafe { libc::kill(-(pid as i32), libc::SIGKILL) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::{
        io,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Command, Stdio},
    };

    use windows_sys::Win32::{
        Foundation::{FILETIME, WAIT_TIMEOUT},
        System::Threading::{
            CREATE_NO_WINDOW, GetProcessTimes, OpenProcess,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            WaitForSingleObject,
        },
    };

    /// 100-nanosecond intervals from 1601 to the start.
    pub fn started(pid: u32) -> Option<String> {
        // SAFETY: OpenProcess takes no pointers.
        let process = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        if process.is_null() {
            return None;
        }
        // SAFETY: a handle we own, checked above.
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        // An ended process stays openable while anyone, such as its parent, has a handle to it.
        // SAFETY: a valid process handle.
        if unsafe { WaitForSingleObject(process.as_raw_handle(), 0) }
            != WAIT_TIMEOUT
        {
            return None;
        }
        let mut times = [FILETIME::default(); 4];
        let [created, exited, kernel, user] = &mut times;
        // SAFETY: a valid process handle and four FILETIMEs.
        if unsafe {
            GetProcessTimes(
                process.as_raw_handle(),
                created,
                exited,
                kernel,
                user,
            )
        } == 0
        {
            return None;
        }
        let created = (u64::from(created.dwHighDateTime) << 32)
            | u64::from(created.dwLowDateTime);
        Some(created.to_string())
    }

    pub fn kill_tree(pid: u32) -> io::Result<()> {
        let status = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(io::Error::other(format!("taskkill ended with {status}")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reused_pid_is_another_process() {
        let this = Process::running(std::process::id()).unwrap();
        assert_eq!(Process::from_text(&this.to_text()), Some(this.clone()));
        assert!(this.is_running());
        let earlier = Process {
            started: "1".to_owned(),
            ..this
        };
        assert!(!earlier.is_running());
        assert_eq!(Process::running(1), None);
    }
}
