//! Who a process is. A pid can be reused, so it only counts together with when it started.

use std::io;

/// The computer did not say whether a process runs. It may well do, so never start another for it.
#[derive(Debug, thiserror::Error)]
#[error("could not see whether process {pid} runs")]
pub struct CannotTell {
    pub pid: u32,
    pub source: io::Error,
}

/// One process, and never another that has its pid later.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    started: String,
}

impl Process {
    /// The process running as `pid` now, if there is one. Never 0 or 1: those are no Java, and ending their group
    /// would on Unix end us, or everything we may end.
    pub fn running(pid: u32) -> Result<Option<Self>, CannotTell> {
        if pid <= 1 || i32::try_from(pid).is_err() {
            return Ok(None);
        }
        match platform::started(pid) {
            Ok(started) => Ok(started.map(|started| Self { pid, started })),
            Err(source) => Err(CannotTell { pid, source }),
        }
    }

    pub fn is_running(&self) -> Result<bool, CannotTell> {
        // The computer has restarted since, and a stranger may have the pid that we may not look at.
        #[cfg(target_os = "linux")]
        if let Some((boot, _)) = self.started.split_once(':')
            && platform::boot().is_ok_and(|now| now != boot)
        {
            return Ok(false);
        }
        Ok(Self::running(self.pid)?.as_ref() == Some(self))
    }

    /// Ends it and everything it started.
    pub fn kill(&self) -> io::Result<()> {
        if !self.is_running().map_err(io::Error::other)? {
            return Ok(());
        }
        match platform::kill_tree(self.pid) {
            // It just ended by itself.
            Err(_) if matches!(self.is_running(), Ok(false)) => Ok(()),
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
    use std::io;

    pub use super::unix::kill_tree;
    use crate::files::found;

    pub fn boot() -> io::Result<String> {
        let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
        Ok(boot.trim().to_owned())
    }

    /// Whether it is process 1 of a namespace inside of ours. Linux ends everything in there with it.
    pub fn is_first_of_sandbox(pid: u32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/status"))
            .is_ok_and(|status| is_first_inside(&status))
    }

    /// `NSpid` has its id in each namespace, from ours to its own.
    pub fn is_first_inside(status: &str) -> bool {
        let ids = status.lines().find_map(|it| it.strip_prefix("NSpid:"));
        ids.is_some_and(|ids| {
            let mut ids = ids.split_whitespace();
            ids.next().is_some() && ids.next_back() == Some("1")
        })
    }

    /// The boot, and field 22 of `/proc/<pid>/stat`: clock ticks from that boot to the start. Field
    /// 20 is the number of threads.
    pub fn started(pid: u32) -> io::Result<Option<String>> {
        let stat = match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            // It ended while we read.
            Err(error) if error.raw_os_error() == Some(libc::ESRCH) => {
                return Ok(None);
            }
            stat => found(stat)?,
        };
        let Some(stat) = stat else {
            // Some computers hide the processes of other users.
            // SAFETY: kill takes no pointers, and 0 sends nothing.
            let sent = unsafe { libc::kill(pid as i32, 0) };
            let error = io::Error::last_os_error();
            return if sent != 0 && error.raw_os_error() == Some(libc::ESRCH) {
                Ok(None)
            } else {
                Err(io::Error::other("this computer hides it from us"))
            };
        };
        let parsed = || {
            // The name in field 2 may hold spaces and parentheses; fields after it do not.
            let mut fields = stat[stat.rfind(')')? + 1..].split_whitespace();
            let zombie = fields.next()? == "Z";
            let threads = fields.nth(16)?;
            // Stays listed until its parent asks about it. With more threads than the first, it is
            // still ending.
            let ended = zombie && matches!(threads, "0" | "1");
            Some((ended, fields.nth(1)?))
        };
        let (ended, ticks) = parsed()
            .ok_or_else(|| io::Error::other(format!("Linux says {stat:?}")))?;
        if ended {
            return Ok(None);
        }
        Ok(Some(format!("{}:{ticks}", boot()?)))
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::io;

    pub use super::unix::kill_tree;

    /// What a Mac says about a process. `libc` does not have it.
    #[repr(C)]
    struct KinfoProc {
        started: libc::timeval,
        _pointers: [usize; 2],
        _flags: i32,
        status: u8,
        _rest: [u8; 611],
    }

    /// Microseconds from the epoch to the start. From `sysctl`, as `proc_pidinfo` says nothing about
    /// the processes of other users.
    pub fn started(pid: u32) -> io::Result<Option<String>> {
        let mut asked = [
            libc::CTL_KERN,
            libc::KERN_PROC,
            libc::KERN_PROC_PID,
            pid as i32,
        ];
        // SAFETY: it is plain data.
        let mut process: KinfoProc = unsafe { std::mem::zeroed() };
        let mut size = size_of::<KinfoProc>();
        // SAFETY: `asked` is 4 numbers and `process` is `size` bytes.
        let failed = unsafe {
            libc::sysctl(
                asked.as_mut_ptr(),
                asked.len() as u32,
                (&raw mut process).cast(),
                &raw mut size,
                std::ptr::null_mut(),
                0,
            )
        } != 0;
        if failed {
            return Err(io::Error::last_os_error());
        }
        if size == 0 {
            return Ok(None);
        }
        if size != size_of::<KinfoProc>() {
            return Err(io::Error::other(format!("macOS says {size} bytes")));
        }
        let started = process.started;
        Ok((u32::from(process.status) != libc::SZOMB).then(|| {
            (started.tv_sec * 1_000_000 + i64::from(started.tv_usec))
                .to_string()
        }))
    }
}

#[cfg(unix)]
mod unix {
    use std::io;

    /// `Start` gives every server its own process group.
    pub fn kill_tree(pid: u32) -> io::Result<()> {
        // SAFETY: kill takes no pointers.
        if unsafe { libc::kill(-(pid as i32), libc::SIGKILL) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        // The group of a sandbox in a Flatpak is outside of what we see, but it ends with this one.
        #[cfg(target_os = "linux")]
        if error.raw_os_error() == Some(libc::ESRCH)
            && super::platform::is_first_of_sandbox(pid)
            // SAFETY: kill takes no pointers.
            && unsafe { libc::kill(pid as i32, libc::SIGKILL) } == 0
        {
            return Ok(());
        }
        Err(error)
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

    use windows_sys::{
        Wdk::System::SystemInformation::{
            NtQuerySystemInformation, SystemProcessInformation,
        },
        Win32::{
            Foundation::{
                ERROR_INVALID_PARAMETER, FILETIME, STATUS_INFO_LENGTH_MISMATCH,
                WAIT_OBJECT_0, WAIT_TIMEOUT,
            },
            System::{
                Threading::{
                    CREATE_NO_WINDOW, GetProcessTimes, OpenProcess,
                    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                    WaitForSingleObject,
                },
                WindowsProgramming::SYSTEM_PROCESS_INFORMATION,
            },
        },
    };

    /// 100-nanosecond intervals from 1601 to the start.
    pub fn started(pid: u32) -> io::Result<Option<String>> {
        // SAFETY: OpenProcess takes no pointers.
        let process = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        if process.is_null() {
            let error = io::Error::last_os_error();
            return if error.raw_os_error()
                == Some(ERROR_INVALID_PARAMETER as i32)
            {
                Ok(None)
            } else {
                // Such as one of another user.
                listed(pid)
            };
        }
        // SAFETY: a handle we own, checked above.
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        // An ended process stays openable while anyone, such as its parent, has a handle to it.
        // SAFETY: a valid process handle.
        match unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } {
            WAIT_TIMEOUT => {}
            WAIT_OBJECT_0 => return Ok(None),
            _ => return Err(io::Error::last_os_error()),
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
            return Err(io::Error::last_os_error());
        }
        let created = (u64::from(created.dwHighDateTime) << 32)
            | u64::from(created.dwLowDateTime);
        Ok(Some(created.to_string()))
    }

    /// The same, from the list of everything that runs. Everybody may see that, but it has hundreds
    /// of processes in it.
    pub(super) fn listed(pid: u32) -> io::Result<Option<String>> {
        // Of `u64`s, for how it has to be aligned.
        let mut list = vec![0_u64; 64 * 1024];
        loop {
            let size = size_of_val(&list[..]) as u32;
            // SAFETY: `list` is `size` bytes.
            let status = unsafe {
                NtQuerySystemInformation(
                    SystemProcessInformation,
                    list.as_mut_ptr().cast(),
                    size,
                    std::ptr::null_mut(),
                )
            };
            match status {
                0 => break,
                STATUS_INFO_LENGTH_MISMATCH if list.len() < 1 << 24 => {
                    list.resize(list.len() * 2, 0);
                }
                _ => {
                    return Err(io::Error::other(format!(
                        "Windows does not list what runs: {status:#x}"
                    )));
                }
            }
        }
        let mut next = list.as_ptr().cast::<u8>();
        loop {
            // SAFETY: Windows filled in one at the start, and says how far the next one is.
            let process =
                unsafe { &*next.cast::<SYSTEM_PROCESS_INFORMATION>() };
            if process.UniqueProcessId as usize == pid as usize {
                // Windows does not name what is in here: 24 bytes in is when it started.
                let created: [u8; 8] =
                    process.Reserved1[24..32].try_into().expect("8 bytes");
                // One that ended stays while anyone has a handle to it.
                return Ok((process.NumberOfThreads > 0)
                    .then(|| u64::from_ne_bytes(created).to_string()));
            }
            if process.NextEntryOffset == 0 {
                // Everything that runs is in there. One that ended can still be there to open, or to be
                // refused.
                return Ok(None);
            }
            // SAFETY: as above.
            next = unsafe { next.add(process.NextEntryOffset as usize) };
        }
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

    #[cfg(target_os = "linux")]
    #[test]
    fn only_the_first_of_a_sandbox_ends_everything_in_it() {
        for (ids, is_first) in [
            ("77\t1", true),
            ("77\t5\t1", true),
            ("77\t12", false),
            ("1", false),
        ] {
            let status = format!("Name:\tbwrap\nPid:\t77\nNSpid:\t{ids}\n");
            assert_eq!(platform::is_first_inside(&status), is_first, "{ids}");
        }
    }

    #[test]
    fn a_reused_pid_is_another_process() {
        let this = Process::running(std::process::id()).unwrap().unwrap();
        assert_eq!(Process::from_text(&this.to_text()), Some(this.clone()));
        assert!(this.is_running().unwrap());
        let earlier = Process {
            started: "1".to_owned(),
            ..this
        };
        assert!(!earlier.is_running().unwrap());
        assert_eq!(Process::running(1).unwrap(), None);
        // More than any system gives out.
        assert_eq!(Process::running(i32::MAX as u32).unwrap(), None);
    }

    /// 4 is Windows itself, which nobody may open like this.
    #[cfg(windows)]
    #[test]
    fn a_process_that_we_may_not_open_still_runs() {
        assert!(Process::running(4).unwrap().is_some());
        let us = std::process::id();
        assert_eq!(
            platform::listed(us).unwrap(),
            platform::started(us).unwrap()
        );
    }

    /// Windows still refuses to open it, when it closed itself before.
    #[cfg(windows)]
    #[test]
    fn a_process_that_has_ended_is_not_listed() {
        let mut ended = std::process::Command::new("cmd")
            .args(["/C", "exit"])
            .spawn()
            .unwrap();
        ended.wait().unwrap();
        assert_eq!(platform::listed(ended.id()).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_process_of_another_user_runs() {
        let listed = std::process::Command::new("ps")
            .args(["-axo", "pid=,uid=,stat="])
            .output()
            .unwrap();
        // SAFETY: it takes nothing.
        let us = unsafe { libc::geteuid() }.to_string();
        let theirs =
            String::from_utf8_lossy(&listed.stdout)
                .lines()
                .find_map(|line| {
                    let mut fields = line.split_whitespace();
                    let pid = fields.next()?.parse().ok()?;
                    let theirs = fields.next()? != us;
                    let zombie = fields.next()?.starts_with('Z');
                    (pid > 1 && theirs && !zombie).then_some(pid)
                });
        // There is none in some containers.
        if let Some(pid) = theirs {
            assert!(Process::running(pid).unwrap().is_some());
        }
    }

    /// In a process of its own, because it takes away every free file handle.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_process_that_we_cannot_look_at_has_not_ended() {
        const AGAIN: &str = "COPAL_RUN_NO_HANDLES";
        if std::env::var_os(AGAIN).is_none() {
            let test = "process::tests::a_process_that_we_cannot_look_at_has_not_ended";
            let again =
                std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", test])
                    .env(AGAIN, "1")
                    .output()
                    .unwrap();
            assert!(again.status.success(), "{again:?}");
            return;
        }
        let us = Process::running(std::process::id()).unwrap().unwrap();
        let none = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: `none` is a filled in rlimit.
        assert_eq!(
            unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &raw const none) },
            0
        );
        let error = us.is_running().unwrap_err();
        assert_eq!(error.source.raw_os_error(), Some(libc::EMFILE));
        us.kill().unwrap_err();
    }
}
