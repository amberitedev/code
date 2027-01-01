//! Keeps the sandboxes of one identity out of each other's processes.
//!
//! Windows lets every process of an identity open every other one, and through it the files it has
//! open. So a process, its threads and its token may be opened only by its own label and by the
//! person running this program. Its token's default does the same for the threads and child processes
//! it makes later. Not for named objects: the folder Windows keeps those in gives them to the whole
//! identity.

use std::{
    fs::File,
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::Path,
};

use anyhow::{Context, Result, bail};
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, FALSE, GENERIC_WRITE, HANDLE, HLOCAL, LocalFree,
            WAIT_TIMEOUT,
        },
        Security::{
            ACL,
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW,
                SDDL_REVISION_1,
            },
            DACL_SECURITY_INFORMATION, EqualSid, GetSecurityDescriptorDacl,
            GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
            SID_AND_ATTRIBUTES, SetKernelObjectSecurity, SetTokenInformation,
            TOKEN_ADJUST_DEFAULT, TOKEN_DEFAULT_DACL, TOKEN_GROUPS,
            TOKEN_QUERY, TokenCapabilities, TokenDefaultDacl,
            TokenIsAppContainer,
        },
        Storage::FileSystem::{
            CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE,
            WRITE_DAC,
        },
        System::{
            ProcessStatus::EnumProcesses,
            Threading::{
                OpenProcess, OpenProcessToken,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
            },
        },
    },
    core::{BOOL, PCWSTR},
};

use super::sid::{Sid, wide};

/// The permissions of something that we make.
pub(super) struct Descriptor(PSECURITY_DESCRIPTOR);

impl Descriptor {
    /// `text` is in Microsoft's own language for them, SDDL.
    pub fn new(text: String) -> Result<Self> {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(wide(text).as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
        }?;
        Ok(Self(descriptor))
    }

    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0.0,
            bInheritHandle: FALSE,
        }
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe { LocalFree(Some(HLOCAL(self.0.0))) };
    }
}

pub(super) struct ProcessLock(Descriptor);

impl ProcessLock {
    pub fn new(label: &Sid) -> Result<Self> {
        // Protected, then full access for the system, the person and the label. A sandboxed process
        // needs both the person's entry and its label's to match.
        let text = format!(
            "D:P(A;;GA;;;SY)(A;;GA;;;{})(A;;GA;;;{})",
            Sid::of_current_user()?.to_text()?,
            label.to_text()?,
        );
        let descriptor =
            Descriptor::new(text).context("building the process lock")?;
        Ok(Self(descriptor))
    }

    /// For the process and its first thread.
    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        self.0.attributes()
    }

    /// The process must not have run yet.
    pub fn lock_token(&self, process: HANDLE) -> Result<()> {
        let mut token = HANDLE::default();
        unsafe {
            OpenProcessToken(
                process,
                TOKEN_ADJUST_DEFAULT
                    | windows::Win32::Security::TOKEN_ACCESS_MASK(WRITE_DAC.0),
                &mut token,
            )
        }
        .context("opening the sandboxed process's token")?;
        scopeguard::defer! {
            _ = unsafe { CloseHandle(token) };
        }

        let default = TOKEN_DEFAULT_DACL {
            DefaultDacl: self.acl()?,
        };
        unsafe {
            SetTokenInformation(
                token,
                TokenDefaultDacl,
                (&raw const default).cast(),
                size_of::<TOKEN_DEFAULT_DACL>() as u32,
            )
            .context("setting the default access of the sandboxed process")?;
            SetKernelObjectSecurity(token, DACL_SECURITY_INFORMATION, self.0.0)
                .context("locking the sandboxed process's token")?;
        }
        Ok(())
    }

    fn acl(&self) -> Result<*mut ACL> {
        let mut present = BOOL::default();
        let mut defaulted = BOOL::default();
        let mut acl = std::ptr::null_mut();
        unsafe {
            GetSecurityDescriptorDacl(
                self.0.0,
                &mut present,
                &mut acl,
                &mut defaulted,
            )?;
        }
        Ok(acl)
    }
}

/// See [`create_private`](crate::backend::create_private). A sandbox needs an entry of its own, which
/// this file has for none.
pub(crate) fn create_private(path: &Path) -> Result<File> {
    let descriptor = Descriptor::new(format!(
        "D:P(A;;FA;;;SY)(A;;FA;;;{})",
        Sid::of_current_user()?.to_text()?,
    ))
    .context("building the lock of a private file")?;
    let file = unsafe {
        CreateFileW(
            PCWSTR(wide(path).as_ptr()),
            GENERIC_WRITE.0,
            FILE_SHARE_NONE,
            Some(&descriptor.attributes()),
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            None,
        )?
    };
    Ok(super::to_owned_handle(file)?.into())
}

/// Ends every process that has a capability.
pub(super) fn end_all(capability: &Sid) -> Result<()> {
    // One can start another while we look.
    for _ in 0..10 {
        let mut ended = false;
        let mut stuck = None;
        for process in processes()? {
            // A sandbox can close itself to us on purpose. Then it goes on, with its own folders only.
            let Some(process) = open(process) else {
                continue;
            };
            let handle = HANDLE(process.as_raw_handle());
            if has_capability(handle, capability).unwrap_or(false) {
                // Fails for one that ends by itself right now.
                let result = unsafe { TerminateProcess(handle, 1) };
                if unsafe { WaitForSingleObject(handle, 5000) } == WAIT_TIMEOUT
                {
                    stuck = Some(result);
                }
                ended = true;
            }
        }
        if let Some(result) = stuck {
            result?;
            bail!("a process does not end");
        }
        if !ended {
            return Ok(());
        }
    }
    bail!("it keeps starting programs")
}

pub(super) fn processes() -> Result<Vec<u32>> {
    let mut ids = vec![0_u32; 1024];
    loop {
        let size = size_of_val(ids.as_slice()) as u32;
        let mut used = 0;
        unsafe { EnumProcesses(ids.as_mut_ptr(), size, &mut used) }
            .context("listing processes")?;
        if used < size {
            ids.truncate(used as usize / size_of::<u32>());
            return Ok(ids);
        }
        ids.resize(ids.len() * 2, 0);
    }
}

/// `None` for one that has ended, and one that we may not end.
fn open(process: u32) -> Option<OwnedHandle> {
    let process = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION
                | PROCESS_TERMINATE
                | PROCESS_SYNCHRONIZE,
            false,
            process,
        )
    }
    .ok()?;
    let process = super::to_owned_handle(process).ok()?;
    let handle = HANDLE(process.as_raw_handle());
    (unsafe { WaitForSingleObject(handle, 0) } == WAIT_TIMEOUT)
        .then_some(process)
}

pub(super) fn has_capability(process: HANDLE, wanted: &Sid) -> Result<bool> {
    let token = token_of(process)?;
    let token = HANDLE(token.as_raw_handle());
    let mut length = 0;
    // Fails with the length it needs.
    _ = unsafe {
        GetTokenInformation(token, TokenCapabilities, None, 0, &mut length)
    };
    let mut buffer = vec![0_u64; (length as usize).div_ceil(size_of::<u64>())];
    unsafe {
        GetTokenInformation(
            token,
            TokenCapabilities,
            Some(buffer.as_mut_ptr().cast()),
            length,
            &mut length,
        )?;
        let groups = buffer.as_ptr().cast::<TOKEN_GROUPS>();
        let capabilities = std::slice::from_raw_parts(
            (&raw const (*groups).Groups).cast::<SID_AND_ATTRIBUTES>(),
            (*groups).GroupCount as usize,
        );
        Ok(capabilities.iter().any(|capability| {
            EqualSid(capability.Sid, wanted.as_psid()).is_ok()
        }))
    }
}

/// Whether it runs in any sandbox of Windows, also in one that is not ours.
pub(super) fn is_sandboxed(process: HANDLE) -> Result<bool> {
    let token = token_of(process)?;
    let mut sandboxed = 0_u32;
    unsafe {
        GetTokenInformation(
            HANDLE(token.as_raw_handle()),
            TokenIsAppContainer,
            Some((&raw mut sandboxed).cast()),
            size_of::<u32>() as u32,
            &mut 0,
        )?;
    }
    Ok(sandboxed != 0)
}

fn token_of(process: HANDLE) -> Result<OwnedHandle> {
    let mut token = HANDLE::default();
    unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }?;
    super::to_owned_handle(token)
}
