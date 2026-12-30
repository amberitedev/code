//! Starting a server's Java for copal-run, and what only its account may do to it.
//!
//! Where `core-cli setup` ran, Java runs as `amberite-servers`. Linux and macOS: through `sudo` and the
//! one helper the sudoers file allows (see `daemon::install::HELPER`), which tells its pid before
//! it becomes Java, because our child is `sudo`. Windows: a batch logon, then
//! `CreateProcessAsUser`. Anywhere else, such as in development, it runs as Core's own account.
//!
//! On Windows every server also runs in a job that caps its memory.

use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};

use color_eyre::eyre::Result;
use copal_run::{Server, Start, StartError};

use crate::daemon::{install::InstallRecord, paths::Paths};

pub use platform::share_with_core;

/// The most a run's output takes up is twice this.
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;

/// Whose account Java runs as.
pub enum RunAs {
    Core,
    Servers {
        /// `amberite-servers`' password, which setup stored to log on with.
        #[cfg(windows)]
        password: String,
    },
}

impl RunAs {
    pub fn load(paths: &Paths) -> Result<Self> {
        Ok(match InstallRecord::load(paths)? {
            None => Self::Core,
            #[cfg(windows)]
            Some(record) => Self::Servers {
                password: record.servers_password.ok_or_else(|| {
                    color_eyre::eyre::eyre!(
                        "install.toml has no password for amberite-servers"
                    )
                })?,
            },
            #[cfg(unix)]
            Some(_) => Self::Servers {},
        })
    }
}

/// What a server runs.
pub struct Launch {
    pub java: PathBuf,
    pub args: Vec<String>,
    /// The server folder, Java's working directory.
    pub dir: PathBuf,
    /// Windows: the cap of the server's job.
    pub memory_limit_mb: u64,
}

/// Start Java, with `run_folder` for what copal-run keeps about it. It outlives Core.
pub async fn start(
    launch: Launch,
    run_folder: &Path,
    run_as: RunAs,
) -> Result<Server, StartError> {
    platform::create_run_folder(run_folder, &run_as)?;
    let start = Start::new(launch.java, launch.dir, run_folder)
        .args(launch.args)
        // It keeps running while Core is gone, also for days.
        .idle_stop(Duration::ZERO)
        .output_limit(MAX_OUTPUT);
    platform::start(start, run_as, launch.memory_limit_mb).await
}

/// Also when the system does not say, as nothing may touch its world then.
pub fn may_run(server: &Server) -> bool {
    server.is_running().unwrap_or(true)
}

/// End the server's Java now, without saving.
pub async fn kill(server: &Server, run_as: RunAs) -> io::Result<()> {
    match run_as {
        // `amberite-core` may not signal a process of `amberite-servers`.
        #[cfg(unix)]
        RunAs::Servers {} => {
            // Its pid may be a stranger's by now.
            if !server.is_running().map_err(io::Error::other)? {
                return Ok(());
            }
            let pid = server.pid();
            tokio::task::spawn_blocking(move || platform::kill(pid))
                .await
                .map_err(io::Error::other)?
        }
        _ => server.kill().await,
    }
}

#[cfg(unix)]
mod platform {
    use std::{
        fs::{self, Permissions},
        io::{self, BufRead, BufReader},
        os::unix::{fs::PermissionsExt, process::CommandExt},
        path::Path,
        process::{Command, Stdio},
    };

    use copal_run::{Launch, Server, Start, StartError};

    use super::RunAs;
    use crate::daemon::{accounts::SERVERS, install::HELPER};

    /// `sudo` without a prompt, as `amberite-servers`, through the helper. The program's output
    /// goes to its stderr, and its stdout only has its pid.
    fn as_servers() -> Command {
        let mut command = Command::new("sudo");
        command.args(["-n", "-u", SERVERS, "--", HELPER]);
        command.stdin(Stdio::null());
        command
    }

    /// Runs a small program as `amberite-servers` to its end. `what` it was for, for the error.
    fn run_as_servers(mut command: Command, what: &str) -> io::Result<()> {
        let output = command.output()?;
        if output.status.success() {
            return Ok(());
        }
        Err(io::Error::other(format!(
            "could not {what}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }

    /// Let Core read what a server wrote in `dir`: every file and folder `amberite-servers` owns
    /// there gets group read, and folders group search. Minecraft writes `level.dat` as 0600,
    /// which Core, reading servers' files through the group, cannot back up otherwise. Only the
    /// owner may change a mode, so this runs as `amberite-servers`; links are left alone. Nothing
    /// becomes readable that the server's own account could not already hand Core.
    pub fn share_with_core(dir: &Path) -> io::Result<()> {
        run_as_servers(
            share_command(dir),
            &format!("let Core read {}", dir.display()),
        )
    }

    fn share_command(dir: &Path) -> Command {
        let mut command = as_servers();
        command
            .arg("find")
            .arg(dir)
            .args(["-user", SERVERS, "!", "-type", "l"])
            .args(["-exec", "chmod", "g+rX", "{}", "+"]);
        command
    }

    pub fn kill(pid: u32) -> io::Result<()> {
        let mut command = as_servers();
        command.args(["kill", "-KILL", &pid.to_string()]);
        run_as_servers(command, "end Java")
    }

    /// `amberite-servers` may add files to its own run folder. Sticky, so it cannot replace those of
    /// Core, which Core trusts.
    pub fn create_run_folder(path: &Path, run_as: &RunAs) -> io::Result<()> {
        fs::create_dir_all(path)?;
        match run_as {
            RunAs::Core => Ok(()),
            // `runs/` has the setgid bit, so both belong to the group of `amberite-servers`.
            RunAs::Servers {} => {
                if let Some(parent) = path.parent() {
                    fs::set_permissions(
                        parent,
                        Permissions::from_mode(0o2750),
                    )?;
                }
                fs::set_permissions(path, Permissions::from_mode(0o3770))
            }
        }
    }

    pub async fn start(
        start: Start,
        run_as: RunAs,
        _memory_limit_mb: u64,
    ) -> Result<Server, StartError> {
        match run_as {
            RunAs::Core => start.start().await,
            RunAs::Servers {} => start.start_with(spawn).await,
        }
    }

    fn spawn(launch: Launch) -> io::Result<u32> {
        for (file, mode) in [
            ("copal-run-agent.jar", 0o640),
            ("agent.properties", 0o640),
            // It starts over when it gets too big.
            ("output.log", 0o660),
        ] {
            fs::set_permissions(
                launch.run_folder.join(file),
                Permissions::from_mode(mode),
            )?;
        }
        let mut child = as_servers()
            .arg(&launch.java)
            .args(&launch.args)
            .current_dir(&launch.folder)
            .stdout(Stdio::piped())
            .stderr(launch.output)
            // So a Ctrl+C for Core does not reach it.
            .process_group(0)
            .spawn()?;
        let mut pid = String::new();
        BufReader::new(child.stdout.take().expect("piped"))
            .read_line(&mut pid)?;
        let Ok(pid) = pid.trim().parse() else {
            child.wait()?;
            return Err(io::Error::other(format!(
                "could not start Java as {SERVERS}"
            )));
        };
        // `sudo` ends with Java, and stays listed until somebody asks.
        std::thread::spawn(move || child.wait());
        Ok(pid)
    }

    #[cfg(test)]
    #[test]
    fn sharing_changes_only_what_the_servers_account_owns_and_never_a_link() {
        let command = share_command(Path::new("/srv/amberite-core/servers/a"));
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert_eq!(command.get_program(), "sudo");
        assert_eq!(
            args,
            [
                "-n",
                "-u",
                SERVERS,
                "--",
                HELPER,
                "find",
                "/srv/amberite-core/servers/a",
                "-user",
                SERVERS,
                "!",
                "-type",
                "l",
                "-exec",
                "chmod",
                "g+rX",
                "{}",
                "+",
            ]
        );
    }
}

#[cfg(windows)]
mod platform {
    use std::{
        ffi::OsString,
        fs::File,
        io,
        os::windows::io::{AsRawHandle, RawHandle},
        path::Path,
        ptr,
    };

    use copal_run::{Launch, Server, Start, StartError};
    use windows_sys::Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, HANDLE, HANDLE_FLAG_INHERIT,
            SetHandleInformation,
        },
        Security::{LOGON32_LOGON_BATCH, LOGON32_PROVIDER_DEFAULT, LogonUserW},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW,
                JOB_OBJECT_LIMIT_JOB_MEMORY,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectExtendedLimitInformation, SetInformationJobObject,
            },
            Threading::{
                CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP,
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
                CreateProcessAsUserW, CreateProcessW,
                DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
                InitializeProcThreadAttributeList,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_ALL_ACCESS,
                PROCESS_INFORMATION, ResumeThread, STARTF_USESTDHANDLES,
                STARTUPINFOEXW, STARTUPINFOW, TerminateProcess,
                UpdateProcThreadAttribute,
            },
        },
    };

    use super::{RunAs, command_line};
    use crate::daemon::{
        accounts::SERVERS,
        folders,
        win::{
            self, Handle, SecurityDescriptor, check, enable_privileges, wide,
        },
    };

    /// Nothing to do on Windows: what a server writes inherits its folder's permissions, which
    /// let Core read it.
    pub fn share_with_core(_dir: &Path) -> io::Result<()> {
        Ok(())
    }

    /// `amberite-servers` may add files to its own run folder, and only read those of Core, which
    /// Core trusts.
    pub fn create_run_folder(path: &Path, run_as: &RunAs) -> io::Result<()> {
        std::fs::create_dir_all(path)?;
        match run_as {
            RunAs::Core => Ok(()),
            RunAs::Servers { .. } => folders::open_run_folder(path),
        }
    }

    pub async fn start(
        start: Start,
        run_as: RunAs,
        memory_limit_mb: u64,
    ) -> Result<Server, StartError> {
        start
            .start_with(move |launch| spawn(launch, &run_as, memory_limit_mb))
            .await
    }

    fn spawn(
        launch: Launch,
        run_as: &RunAs,
        memory_limit_mb: u64,
    ) -> io::Result<u32> {
        let job = job(memory_limit_mb)?;
        let nothing = File::open("NUL")?;
        let inherited =
            [nothing.as_raw_handle(), launch.output.as_raw_handle()];
        for handle in inherited {
            // SAFETY: a valid handle; only its inherit flag changes.
            check(unsafe {
                SetHandleInformation(
                    handle,
                    HANDLE_FLAG_INHERIT,
                    HANDLE_FLAG_INHERIT,
                )
            })?;
        }
        let only_those = HandleList::new(&inherited)?;
        let startup = STARTUPINFOEXW {
            StartupInfo: STARTUPINFOW {
                cb: size_of::<STARTUPINFOEXW>() as u32,
                dwFlags: STARTF_USESTDHANDLES,
                hStdInput: nothing.as_raw_handle(),
                hStdOutput: launch.output.as_raw_handle(),
                hStdError: launch.output.as_raw_handle(),
                ..Default::default()
            },
            lpAttributeList: only_those.as_ptr(),
        };
        let args = launch
            .args
            .into_iter()
            .map(OsString::into_string)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|arg| {
                io::Error::other(format!("Java cannot read {}", arg.display()))
            })?;
        let mut command =
            wide(command_line(&launch.java.to_string_lossy(), &args));
        let environment = environment(&launch.folder);
        let dir = wide(&launch.folder);
        let flags = CREATE_SUSPENDED
            | CREATE_UNICODE_ENVIRONMENT
            | CREATE_NO_WINDOW
            | CREATE_NEW_PROCESS_GROUP
            | EXTENDED_STARTUPINFO_PRESENT;
        let mut info = PROCESS_INFORMATION::default();
        match run_as {
            RunAs::Core => {
                let mut create = |flags| {
                    // SAFETY: every pointer is valid for the call; `command` is writable as
                    // required.
                    check(unsafe {
                        CreateProcessW(
                            ptr::null(),
                            command.as_mut_ptr(),
                            ptr::null(),
                            ptr::null(),
                            1,
                            flags,
                            environment.as_ptr().cast(),
                            dir.as_ptr(),
                            (&raw const startup).cast(),
                            &raw mut info,
                        )
                    })
                };
                // Leave any job Core runs in, so the server does not end with it. A job that
                // forbids that refuses.
                match create(flags | CREATE_BREAKAWAY_FROM_JOB) {
                    Err(error)
                        if error.raw_os_error()
                            == Some(ERROR_ACCESS_DENIED as i32) =>
                    {
                        tracing::warn!(
                            "Core runs in a job that keeps its children; servers stop when it does"
                        );
                        create(flags)?;
                    }
                    created => created?,
                }
            }
            RunAs::Servers { password } => {
                folders::open_output(&launch.run_folder.join("output.log"))?;
                let token = logon(SERVERS, password)?;
                enable_privileges(&[
                    "SeAssignPrimaryTokenPrivilege",
                    "SeIncreaseQuotaPrivilege",
                ])?;
                // Only its own account may see or end it by default, and Core has to.
                let security = SecurityDescriptor::from_sddl(&format!(
                    "D:(A;;{PROCESS_ALL_ACCESS:#x};;;SY)(A;;{PROCESS_ALL_ACCESS:#x};;;{})(A;;{PROCESS_ALL_ACCESS:#x};;;{})",
                    win::current_sid()?,
                    win::account_sid(SERVERS)?,
                ))?;
                let security = security.attributes();
                // An empty desktop name gives the new logon session a window station of its
                // own, which its token can use. Java does not start in one it may not open.
                let mut desktop = wide("");
                let mut startup = startup;
                startup.StartupInfo.lpDesktop = desktop.as_mut_ptr();
                // SAFETY: as above, with a primary token for `amberite-servers`.
                check(unsafe {
                    CreateProcessAsUserW(
                        token.0,
                        ptr::null(),
                        command.as_mut_ptr(),
                        &raw const security,
                        ptr::null(),
                        1,
                        flags,
                        environment.as_ptr().cast(),
                        dir.as_ptr(),
                        (&raw const startup).cast(),
                        &raw mut info,
                    )
                })?;
            }
        }
        let process = Handle(info.hProcess);
        let thread = Handle(info.hThread);
        // SAFETY: valid job, process and thread handles; the process has not run yet.
        let running =
            check(unsafe { AssignProcessToJobObject(job.0, process.0) })
                .and_then(|()| {
                    if unsafe { ResumeThread(thread.0) } == u32::MAX {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
        if let Err(error) = running {
            // SAFETY: a valid process handle.
            unsafe { TerminateProcess(process.0, 1) };
            return Err(error);
        }
        Ok(info.dwProcessId)
    }

    /// The only handles a new process inherits, however many others can be. Core has files open
    /// that a server must not reach.
    struct HandleList {
        list: Vec<usize>,
        // The list only points at these.
        _handles: Box<[RawHandle]>,
    }

    impl HandleList {
        fn new(handles: &[RawHandle]) -> io::Result<Self> {
            let handles: Box<[RawHandle]> = handles.into();
            let mut size = 0;
            // SAFETY: a size query with a null list, which always reports an error.
            unsafe {
                InitializeProcThreadAttributeList(
                    ptr::null_mut(),
                    1,
                    0,
                    &raw mut size,
                );
            }
            let mut list = vec![0usize; size.div_ceil(size_of::<usize>())];
            // SAFETY: `list` is `size` bytes.
            check(unsafe {
                InitializeProcThreadAttributeList(
                    list.as_mut_ptr().cast(),
                    1,
                    0,
                    &raw mut size,
                )
            })?;
            let mut this = Self {
                list,
                _handles: handles,
            };
            // SAFETY: the list was made above, and the handles live as long as it.
            check(unsafe {
                UpdateProcThreadAttribute(
                    this.list.as_mut_ptr().cast(),
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    this._handles.as_ptr().cast(),
                    size_of_val(&*this._handles),
                    ptr::null_mut(),
                    ptr::null(),
                )
            })?;
            Ok(this)
        }

        fn as_ptr(&self) -> *mut core::ffi::c_void {
            self.list.as_ptr().cast_mut().cast()
        }
    }

    impl Drop for HandleList {
        fn drop(&mut self) {
            // SAFETY: made by InitializeProcThreadAttributeList.
            unsafe { DeleteProcThreadAttributeList(self.as_ptr()) };
        }
    }

    fn logon(user: &str, password: &str) -> io::Result<Handle> {
        let mut token: HANDLE = ptr::null_mut();
        // SAFETY: NUL-terminated strings; the token is owned by `Handle`.
        check(unsafe {
            LogonUserW(
                wide(user).as_ptr(),
                wide(".").as_ptr(),
                wide(password).as_ptr(),
                LOGON32_LOGON_BATCH,
                LOGON32_PROVIDER_DEFAULT,
                &raw mut token,
            )
        })?;
        Ok(Handle(token))
    }

    /// A job that caps the memory of everything in it. Not killed when its last handle closes, so
    /// the server outlives Core.
    fn job(memory_limit_mb: u64) -> io::Result<Handle> {
        // SAFETY: an unnamed job with default security.
        let job = Handle(unsafe { CreateJobObjectW(ptr::null(), ptr::null()) });
        if job.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_JOB_MEMORY;
        limits.JobMemoryLimit = (memory_limit_mb * 1024 * 1024) as usize;
        // SAFETY: `limits` is the struct the class names.
        check(unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        })?;
        Ok(job)
    }

    /// The few variables Java needs. An account without a loaded profile has no usable
    /// `%TEMP%`, so Java's temp folder is inside the server folder.
    fn environment(dir: &Path) -> Vec<u16> {
        let system_root = std::env::var("SystemRoot")
            .unwrap_or_else(|_| r"C:\Windows".into());
        let temp = dir.join("tmp").to_string_lossy().into_owned();
        let mut variables = [
            ("PATH", format!(r"{system_root}\System32;{system_root}")),
            ("SystemRoot", system_root.clone()),
            ("TEMP", temp.clone()),
            ("TMP", temp),
            ("windir", system_root),
        ];
        variables.sort_by_key(|(name, _)| name.to_ascii_uppercase());
        let mut block: Vec<u16> = variables
            .iter()
            .flat_map(|(name, value)| wide(format!("{name}={value}")))
            .collect();
        block.push(0);
        block
    }
}

/// A Windows command line that hands each argument to the program unchanged, quoted the way
/// the C runtime splits it.
#[cfg_attr(not(windows), allow(dead_code))]
fn command_line(program: &str, args: &[String]) -> String {
    std::iter::once(program)
        .chain(args.iter().map(String::as_str))
        .map(quote)
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg_attr(not(windows), allow(dead_code))]
fn quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
        return arg.to_owned();
    }
    let mut quoted = String::from('"');
    let mut backslashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                quoted.push_str(&"\\".repeat(backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            }
            c => {
                quoted.push_str(&"\\".repeat(backslashes));
                quoted.push(c);
                backslashes = 0;
            }
        }
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_are_quoted_for_the_c_runtime() {
        assert_eq!(
            command_line(
                r"C:\Java\bin\java.exe",
                &[
                    "-Xmx2G".into(),
                    r"C:\with space\".into(),
                    r#"a"b"#.into(),
                    String::new()
                ]
            ),
            r#"C:\Java\bin\java.exe -Xmx2G "C:\with space\\" "a\"b" """#
        );
    }
}
