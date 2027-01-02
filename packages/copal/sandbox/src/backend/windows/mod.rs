use std::{
    collections::BTreeMap,
    ffi::{OsString, c_void},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, HandleOrInvalid, OwnedHandle},
    },
    path::PathBuf,
    sync::Arc,
};

use anyhow::{Context, Result, anyhow};
use async_trait::async_trait;
use windows::Win32::{
    Foundation::{
        DUPLICATE_SAME_ACCESS, DuplicateHandle, ERROR_ACCESS_DENIED,
        ERROR_FILE_NOT_FOUND, GENERIC_READ, GENERIC_WRITE, HANDLE,
        HANDLE_FLAG_INHERIT, SetHandleInformation, TRUE,
    },
    Security::SECURITY_ATTRIBUTES,
    Storage::FileSystem::{
        CreateFileW, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    },
    System::{
        Console::{
            GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
        },
        JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_JOB_MEMORY,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectExtendedLimitInformation, OpenJobObjectW,
            SetInformationJobObject, TerminateJobObject,
        },
        SystemServices::{
            JOB_OBJECT_QUERY, JOB_OBJECT_SET_ATTRIBUTES, JOB_OBJECT_TERMINATE,
        },
        Threading::{
            CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP,
            CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
            CreateProcessW, DeleteProcThreadAttributeList,
            EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess,
            InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
            PROCESS_CREATION_FLAGS, PROCESS_INFORMATION, ResumeThread,
            STARTF_FORCEONFEEDBACK, STARTF_USESTDHANDLES, STARTUPINFOEXW,
            STARTUPINFOW, UpdateProcThreadAttribute,
        },
    },
};
use windows::core::HRESULT;

pub use ports::{KeptPorts, PortTaken, take_tcp, take_udp};

use crate::{
    SandboxArg, SandboxExitStatus, SandboxStdio,
    backend::{Pipes, SandboxChildOp},
    util::resolve_path,
};

mod acl;
pub(crate) mod appcontainer;
mod blocked;
mod desktop;
mod drag_intercept;
mod home;
mod keep;
mod keeper;
mod localhost;
pub(super) mod lock;
mod ports;
mod relay;
pub(crate) mod runas;
mod sid;
#[cfg(all(test, feature = "os-sandbox"))]
pub(super) mod tests;
mod tree;

pub use appcontainer::WindowsSandboxHandle;
pub(crate) use appcontainer::{AppContainerChild, Helpers, SavedAppContainer};

pub(crate) struct ProcThreadAttribute {
    pub(crate) attribute: usize,
    pub(crate) value: *const std::ffi::c_void,
    pub(crate) size: usize,
}

/// The attributes have to outlive the list, which only points at them.
struct AttributeList(Vec<u64>);

impl AttributeList {
    fn new(attributes: &[ProcThreadAttribute]) -> Result<Self> {
        let count = attributes.len() as u32;
        let mut size = 0;
        // Fails with the size it needs.
        _ = unsafe {
            InitializeProcThreadAttributeList(None, count, None, &mut size)
        };
        let mut buffer = vec![0_u64; size.div_ceil(size_of::<u64>())];
        unsafe {
            InitializeProcThreadAttributeList(
                Some(LPPROC_THREAD_ATTRIBUTE_LIST(buffer.as_mut_ptr().cast())),
                count,
                None,
                &mut size,
            )?;
        }
        let list = Self(buffer);
        for attribute in attributes {
            unsafe {
                UpdateProcThreadAttribute(
                    list.as_raw(),
                    0,
                    attribute.attribute,
                    Some(attribute.value),
                    attribute.size,
                    None,
                    None,
                )?;
            }
        }
        Ok(list)
    }

    fn as_raw(&self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        LPPROC_THREAD_ATTRIBUTE_LIST(self.0.as_ptr().cast_mut().cast())
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.as_raw()) };
    }
}

fn spawn(
    program: PathBuf,
    arguments: Vec<SandboxArg>,
    environment: BTreeMap<SandboxArg, SandboxArg>,
    stdin: SandboxStdio,
    stdout: SandboxStdio,
    stderr: SandboxStdio,
    working_directory: Option<PathBuf>,
    job: Job,
    lock: &lock::ProcessLock,
    null_device: HANDLE,
    mut desktop: Option<desktop::Desktop>,
    mut attributes: Vec<ProcThreadAttribute>,
) -> Result<(Pipes, WindowsChild)> {
    let program = resolve_path(&program).context("resolving program path")?;
    let working_directory = working_directory
        .map(|path| resolve_path(&path))
        .transpose()
        .context("resolving working directory path")?;
    let application_name = program
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut command_arguments = Vec::with_capacity(arguments.len() + 1);
    command_arguments.push(program.clone().into());
    command_arguments.extend(arguments);
    let mut command_line = join_windows_shell_arg(&command_arguments)
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let current_directory = working_directory.map(|dir| {
        dir.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>()
    });

    // Create env
    let mut env = Vec::new();
    if environment.is_empty() {
        env.push(0);
    }
    for (k, v) in environment {
        if k.as_os_str().as_encoded_bytes().contains(&b'\0')
            || v.as_os_str().as_encoded_bytes().contains(&b'\0')
        {
            return Err(anyhow!("environment variable contained null byte"));
        }
        if k.as_os_str().as_encoded_bytes().contains(&b'=') {
            return Err(anyhow!(
                "environment variable key contained equals sign"
            ));
        }
        env.extend(k.as_os_str().encode_wide());
        env.push('=' as u16);
        env.extend(v.as_os_str().encode_wide());
        env.push(0);
    }
    env.push(0);

    // Stdio
    let mut stdin_write = None;
    let mut stdout_read = None;
    let mut stderr_read = None;

    let mut handles_to_close = Vec::new();

    let mut stdin_read = None;
    let mut stdout_write = None;
    let mut stderr_write = None;

    match stdin {
        SandboxStdio::Null => {
            stdin_read = Some(null_device);
        }
        SandboxStdio::Inherit => {
            let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) }?;
            if !handle.is_invalid() {
                let handle = duplicate_handle_as_inheritable(handle)?;
                handles_to_close.push(to_owned_handle(handle)?);
                stdin_read = Some(handle);
            }
        }
        SandboxStdio::Pipe => {
            let (read, write) = std::io::pipe()?;
            let owned: OwnedHandle = read.into();

            stdin_write = Some(write);
            unsafe {
                SetHandleInformation(
                    HANDLE(owned.as_raw_handle()),
                    HANDLE_FLAG_INHERIT.0,
                    HANDLE_FLAG_INHERIT,
                )?
            };
            stdin_read = Some(HANDLE(owned.as_raw_handle()));
            handles_to_close.push(owned);
        }
        SandboxStdio::File(file) => {
            let handle =
                duplicate_handle_as_inheritable(HANDLE(file.as_raw_handle()))?;
            handles_to_close.push(to_owned_handle(handle)?);
            stdin_read = Some(handle);
        }
    }
    match stdout {
        SandboxStdio::Pipe => {
            let (read, write) = std::io::pipe()?;
            let owned: OwnedHandle = write.into();

            stdout_read = Some(read);
            unsafe {
                SetHandleInformation(
                    HANDLE(owned.as_raw_handle()),
                    HANDLE_FLAG_INHERIT.0,
                    HANDLE_FLAG_INHERIT,
                )?
            };
            stdout_write = Some(HANDLE(owned.as_raw_handle()));
            handles_to_close.push(owned);
        }
        SandboxStdio::File(file) => {
            let handle =
                duplicate_handle_as_inheritable(HANDLE(file.as_raw_handle()))?;
            handles_to_close.push(to_owned_handle(handle)?);
            stdout_write = Some(handle);
        }
        SandboxStdio::Null => {
            stdout_write = Some(null_device);
        }
        SandboxStdio::Inherit => {
            let handle = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) }?;
            if !handle.is_invalid() {
                let handle = duplicate_handle_as_inheritable(handle)?;
                handles_to_close.push(to_owned_handle(handle)?);
                stdout_write = Some(handle);
            }
        }
    }
    match stderr {
        SandboxStdio::Pipe => {
            let (read, write) = std::io::pipe()?;
            let owned: OwnedHandle = write.into();

            stderr_read = Some(read);
            unsafe {
                SetHandleInformation(
                    HANDLE(owned.as_raw_handle()),
                    HANDLE_FLAG_INHERIT.0,
                    HANDLE_FLAG_INHERIT,
                )?
            };
            stderr_write = Some(HANDLE(owned.as_raw_handle()));
            handles_to_close.push(owned);
        }
        SandboxStdio::File(file) => {
            let handle =
                duplicate_handle_as_inheritable(HANDLE(file.as_raw_handle()))?;
            handles_to_close.push(to_owned_handle(handle)?);
            stderr_write = Some(handle);
        }
        SandboxStdio::Null => {
            stderr_write = Some(null_device);
        }
        SandboxStdio::Inherit => {
            let handle = unsafe { GetStdHandle(STD_ERROR_HANDLE) }?;
            if !handle.is_invalid() {
                let handle = duplicate_handle_as_inheritable(handle)?;
                handles_to_close.push(to_owned_handle(handle)?);
                stderr_write = Some(handle);
            }
        }
    }

    let mut process_creation_flags = PROCESS_CREATION_FLAGS::default();
    process_creation_flags |= CREATE_UNICODE_ENVIRONMENT;

    let mut si: STARTUPINFOW = Default::default();
    si.cb = size_of::<STARTUPINFOW>() as u32;
    if let Some(desktop) = &mut desktop {
        si.lpDesktop = desktop.name();
    }

    let mut handle_list = Vec::new();
    if let Some(stdin_read) = stdin_read {
        si.dwFlags |= STARTF_USESTDHANDLES;
        si.hStdInput = stdin_read;
        handle_list.push(stdin_read);
    }
    if let Some(stdout_write) = stdout_write {
        si.dwFlags |= STARTF_USESTDHANDLES;
        si.hStdOutput = stdout_write;
        handle_list.push(stdout_write);
    }
    if let Some(stderr_write) = stderr_write {
        si.dwFlags |= STARTF_USESTDHANDLES;
        si.hStdError = stderr_write;
        handle_list.push(stderr_write);
    }

    // Windows refuses a list that names a handle twice, such as the null device.
    handle_list.sort_by_key(|handle| handle.0);
    handle_list.dedup();

    si.dwFlags |= STARTF_FORCEONFEEDBACK;

    if !handle_list.is_empty() {
        attributes.push(ProcThreadAttribute {
            attribute: PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            value: handle_list.as_ptr() as *const _,
            size: size_of::<HANDLE>() * handle_list.len(),
        });
    }
    let job_list = &[job.handle()];
    attributes.push(ProcThreadAttribute {
        attribute: PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
        value: job_list.as_ptr() as *const _,
        size: size_of::<HANDLE>() * job_list.len(),
    });

    let attributes = AttributeList::new(&attributes)?;

    // Suspended until the lock is on its token, which nothing it starts could then escape.
    process_creation_flags |= EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED;
    si.cb = size_of::<STARTUPINFOEXW>() as u32;
    let si_ex = STARTUPINFOEXW {
        StartupInfo: si,
        lpAttributeList: attributes.as_raw(),
    };

    let lock_attributes = lock.attributes();
    let mut create = |flags| {
        let mut pi = PROCESS_INFORMATION::default();
        unsafe {
            CreateProcessW(
                windows::core::PCWSTR(application_name.as_ptr()),
                Some(windows::core::PWSTR(command_line.as_mut_ptr())),
                Some(&lock_attributes),
                Some(&lock_attributes),
                !handle_list.is_empty(),
                flags,
                Some(env.as_ptr() as *mut c_void),
                current_directory
                    .as_ref()
                    .map(|dir| windows::core::PCWSTR(dir.as_ptr()))
                    .unwrap_or_default(),
                &si_ex.StartupInfo,
                &mut pi,
            )
        }
        .map(|()| pi)
    };
    // A console of its own that nobody sees. Without one, `java.exe` would show a window, and closing
    // one that we are in ends every program in it.
    let flags = process_creation_flags | CREATE_NO_WINDOW;
    let pi = if job.dies_with_us {
        create(flags)?
    } else {
        let flags = flags | CREATE_NEW_PROCESS_GROUP;
        // A job this program is in itself may kill the child when it closes. Only a job that allows
        // it can be left, and leaving one that doesn't is refused.
        create(flags | CREATE_BREAKAWAY_FROM_JOB)
            .or_else(|err| {
                if err.code() != HRESULT::from_win32(ERROR_ACCESS_DENIED.0) {
                    return Err(err);
                }
                let pi = create(flags)?;
                tracing::warn!(
                    "this program is in a job that lets nothing leave, so a detached sandbox may end when that job does"
                );
                Ok::<_, windows::core::Error>(pi)
            })?
    };
    let thread = to_owned_handle(pi.hThread)?;
    let child = WindowsChild {
        process_handle: pi.hProcess,
        job: Some(job),
        exit_status: None,
    };
    let given = desktop
        .as_ref()
        .map_or(Ok(()), |desktop| desktop.give_to(child.process_handle));
    let locked = given.and_then(|()| lock.lock_token(child.process_handle));
    if let Err(err) = locked.and_then(|()| {
        let resumed = unsafe { ResumeThread(HANDLE(thread.as_raw_handle())) };
        if resumed == u32::MAX {
            return Err(std::io::Error::last_os_error())
                .context("resuming the sandboxed process");
        }
        Ok(())
    }) {
        child
            .terminate()
            .context("stopping a process that could not be prepared")?;
        return Err(err);
    }

    drop(handles_to_close);

    return Ok((
        Pipes {
            stdin: stdin_write,
            stdout: stdout_read,
            stderr: stderr_read,
        },
        child,
    ));
}

#[derive(Debug)]
pub(crate) struct WindowsChild {
    process_handle: HANDLE,
    /// Missing for the elevated helper, which is not sandboxed.
    job: Option<Job>,
    exit_status: Option<SandboxExitStatus>,
}

// HANDLE can be sent across threads despite containing *mut c_void
unsafe impl Send for WindowsChild {}
unsafe impl Sync for WindowsChild {}

impl Drop for WindowsChild {
    fn drop(&mut self) {
        use windows::core::Free;
        unsafe {
            std::mem::take(&mut self.process_handle).free();
        }
    }
}

#[async_trait]
impl SandboxChildOp for WindowsChild {
    fn id(&self) -> Option<u32> {
        if self.exit_status.is_some() {
            return None;
        }
        return Some(unsafe {
            windows::Win32::System::Threading::GetProcessId(self.process_handle)
        });
    }

    fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        if let Some(exit_status) = self.exit_status {
            return Ok(Some(exit_status));
        }

        unsafe {
            let wait = windows::Win32::System::Threading::WaitForSingleObject(
                self.process_handle,
                0,
            );
            if wait == windows::Win32::Foundation::WAIT_FAILED {
                return Err(anyhow!("wait failed"));
            } else if wait == windows::Win32::Foundation::WAIT_TIMEOUT {
                return Ok(None);
            }

            let mut code = 0;
            windows::Win32::System::Threading::GetExitCodeProcess(
                self.process_handle,
                &mut code,
            )?;
            self.finished(code);
            return Ok(self.exit_status);
        }
    }

    async fn wait(&mut self) -> Result<SandboxExitStatus> {
        if let Some(exit_status) = self.exit_status {
            return Ok(exit_status);
        }

        let process_handle = self.process()?;
        let code = super::on_a_thread_of_its_own(move || unsafe {
            let process_handle = HANDLE(process_handle.as_raw_handle());
            let wait = windows::Win32::System::Threading::WaitForSingleObject(
                process_handle,
                windows::Win32::System::Threading::INFINITE,
            );
            if wait == windows::Win32::Foundation::WAIT_FAILED {
                return Err(anyhow!("wait failed"));
            }

            let mut code = 0;
            windows::Win32::System::Threading::GetExitCodeProcess(
                process_handle,
                &mut code,
            )?;
            Ok(code)
        })
        .await
        .context("joining process wait task")??;

        Ok(self.finished(code))
    }

    async fn kill(&mut self) -> Result<()> {
        self.terminate()
    }
}

impl WindowsChild {
    /// Stops the process and everything it started.
    fn terminate(&self) -> Result<()> {
        match &self.job {
            Some(job) => job.end()?,
            None => unsafe {
                windows::Win32::System::Threading::TerminateProcess(
                    self.process_handle,
                    1,
                )?;
            },
        }
        Ok(())
    }

    /// Ends what it started too: the next start takes back the folders of a sandbox whose first
    /// process is gone.
    fn finished(&mut self, code: u32) -> SandboxExitStatus {
        if self.job.is_some() {
            _ = self.terminate();
        }
        let exit_status = SandboxExitStatus {
            imp: WindowsSandboxExitStatus(code),
        };
        self.exit_status = Some(exit_status);
        exit_status
    }

    fn process(&self) -> Result<OwnedHandle> {
        to_owned_handle(duplicate_handle(self.process_handle, false)?)
    }

    fn process_identity(&self) -> Result<acl::ProcessIdentity> {
        let pid = unsafe {
            windows::Win32::System::Threading::GetProcessId(self.process_handle)
        };
        if pid == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        acl::ProcessIdentity::from_handle(pid, self.process_handle)
    }

    pub(crate) fn blocking_wait(&mut self) -> Result<SandboxExitStatus> {
        if let Some(exit_status) = self.exit_status {
            return Ok(exit_status);
        }

        unsafe {
            let wait = windows::Win32::System::Threading::WaitForSingleObject(
                self.process_handle,
                windows::Win32::System::Threading::INFINITE,
            );
            if wait == windows::Win32::Foundation::WAIT_FAILED {
                return Err(anyhow!("wait failed"));
            }

            let mut code = 0;
            windows::Win32::System::Threading::GetExitCodeProcess(
                self.process_handle,
                &mut code,
            )?;
            return Ok(self.finished(code));
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct WindowsSandboxExitStatus(pub(crate) u32);

#[cfg(windows)]
impl std::fmt::Display for WindowsSandboxExitStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.0 & 0x80000000 != 0 {
            f.write_fmt(format_args!("exitcode=0x{:#x}", self.0))
        } else {
            f.write_fmt(format_args!("exitcode={}", self.0))
        }
    }
}

impl WindowsSandboxExitStatus {
    pub fn success(&self) -> bool {
        self.0 == 0
    }

    pub fn code(&self) -> Option<i32> {
        Some(self.0 as i32)
    }
}

pub fn join_windows_shell_arg(args: &[SandboxArg]) -> OsString {
    let mut string = Vec::new();

    let mut first = true;
    for arg in args {
        let arg = arg.as_os_str();
        let mut backslashes = 0;

        if first {
            first = false;
        } else {
            string.push(b' ');
        }

        if arg.is_empty() {
            string.extend(b"\"\"");
            continue;
        }

        let arg_raw = arg.as_encoded_bytes();
        let quoted = arg_raw.contains(&b' ') || arg_raw.contains(&b'\t');
        if quoted {
            string.push(b'"');
        }

        for byte in arg_raw {
            if *byte == b'\\' {
                backslashes += 1;
            } else if *byte == b'"' {
                for _ in 0..backslashes * 2 {
                    string.push(b'\\');
                }
                string.push(b'\\');
                string.push(b'"');
                backslashes = 0;
            } else {
                for _ in 0..backslashes {
                    string.push(b'\\');
                }
                backslashes = 0;
                string.push(*byte);
            }
        }

        if quoted {
            for _ in 0..backslashes * 2 {
                string.push(b'\\');
            }
        } else {
            for _ in 0..backslashes {
                string.push(b'\\');
            }
        }

        if quoted {
            string.push(b'"');
        }
    }

    unsafe { OsString::from_encoded_bytes_unchecked(string) }
}

/// Holds a sandboxed process and everything it starts.
#[derive(Clone, Debug)]
pub(crate) struct Job {
    handle: Arc<OwnedHandle>,
    dies_with_us: bool,
}

impl Job {
    /// `run` is the SID of this one sandbox, which [`open`](Self::open) finds it by.
    pub fn create(
        dies_with_us: bool,
        memory_limit: Option<u64>,
        run: &str,
    ) -> Result<Self> {
        // A sandbox would need an entry of its own, also when it knows the name.
        let only_us = lock::Descriptor::new(format!(
            "D:P(A;;GA;;;SY)(A;;GA;;;{})",
            sid::Sid::of_current_user()?.to_text()?,
        ))?;
        let handle = to_owned_handle(unsafe {
            CreateJobObjectW(
                Some(&only_us.attributes()),
                windows::core::PCWSTR(sid::wide(Self::name(run)).as_ptr()),
            )?
        })?;
        let job = Self {
            handle: Arc::new(handle),
            dies_with_us,
        };

        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        if dies_with_us {
            info.BasicLimitInformation.LimitFlags |=
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        }
        if let Some(limit) = memory_limit {
            info.BasicLimitInformation.LimitFlags |=
                JOB_OBJECT_LIMIT_JOB_MEMORY;
            info.JobMemoryLimit = usize::try_from(limit)?;
        }
        unsafe {
            SetInformationJobObject(
                job.handle(),
                JobObjectExtendedLimitInformation,
                &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )?
        }
        Ok(job)
    }

    /// That of a sandbox which an earlier launcher started. `None` when nobody holds it anymore.
    fn open(run: &str) -> Result<Option<Self>> {
        let handle = unsafe {
            OpenJobObjectW(
                JOB_OBJECT_QUERY
                    | JOB_OBJECT_SET_ATTRIBUTES
                    | JOB_OBJECT_TERMINATE,
                false,
                windows::core::PCWSTR(sid::wide(Self::name(run)).as_ptr()),
            )
        };
        match handle {
            Ok(handle) => Ok(Some(Self {
                handle: Arc::new(to_owned_handle(handle)?),
                dies_with_us: false,
            })),
            Err(err)
                if err.code()
                    == HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0) =>
            {
                Ok(None)
            }
            Err(err) => Err(err).context("opening the sandbox's job object"),
        }
    }

    /// `Global`, because the next launcher can be in another session of the same person.
    fn name(run: &str) -> String {
        format!(r"Global\copal-sandbox.{run}")
    }

    /// Ends everything in it, without asking.
    fn end(&self) -> Result<()> {
        unsafe { TerminateJobObject(self.handle(), 1)? };
        Ok(())
    }

    /// Keeps the job open until this program ends. Windows kills what is in it when its last handle
    /// closes, and the child's own can be dropped while the program runs on.
    fn hold(&self) {
        std::mem::forget(self.handle.clone());
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.handle.as_raw_handle())
    }
}

pub fn open_null_device() -> Result<HANDLE> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: TRUE,
    };
    let handle = unsafe {
        CreateFileW(
            windows::core::w!(r"\\.\NUL"),
            (GENERIC_READ | GENERIC_WRITE).0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            Some(&sa),
            OPEN_EXISTING,
            Default::default(),
            None,
        )?
    };
    if handle.is_invalid() {
        return Err(anyhow!("CreateFileW returned invalid handle"));
    }
    Ok(handle)
}

pub fn duplicate_handle_as_inheritable(handle: HANDLE) -> Result<HANDLE> {
    duplicate_handle(handle, true)
}

fn duplicate_handle(handle: HANDLE, inheritable: bool) -> Result<HANDLE> {
    let mut duplicated = HANDLE::default();
    unsafe {
        let cur_proc = GetCurrentProcess();
        DuplicateHandle(
            cur_proc,
            handle,
            cur_proc,
            &mut duplicated,
            0,
            inheritable,
            DUPLICATE_SAME_ACCESS,
        )?;
    }
    if duplicated.is_invalid() {
        return Err(anyhow!("DuplicateHandle returned invalid handle"));
    }
    Ok(duplicated)
}

pub fn to_owned_handle(handle: HANDLE) -> Result<OwnedHandle> {
    let handle = unsafe { HandleOrInvalid::from_raw_handle(handle.0) };
    if let Ok(handle) = OwnedHandle::try_from(handle) {
        Ok(handle)
    } else {
        Err(anyhow!("cannot convert invalid handle to owned handle"))
    }
}
