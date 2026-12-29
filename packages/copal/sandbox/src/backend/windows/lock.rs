//! Keeps the sandboxes of one identity out of each other's processes.
//!
//! Windows lets every process of an identity open every other one, and through it the files it has
//! open. So a process, its threads and its token may be opened only by its own label and by the
//! person running this program. Its token's default does the same for the threads and child processes
//! it makes later. Not for named objects: the folder Windows keeps those in gives them to the whole
//! identity.

use anyhow::{Context, Result};
use windows::{
    Win32::{
        Foundation::{CloseHandle, FALSE, HANDLE, HLOCAL, LocalFree},
        Security::{
            ACL,
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW,
                SDDL_REVISION_1,
            },
            DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl,
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, SetKernelObjectSecurity,
            SetTokenInformation, TOKEN_ADJUST_DEFAULT, TOKEN_DEFAULT_DACL,
            TokenDefaultDacl,
        },
        Storage::FileSystem::WRITE_DAC,
        System::Threading::OpenProcessToken,
    },
    core::{BOOL, PCWSTR},
};

use super::sid::{Sid, wide};

pub(super) struct ProcessLock {
    descriptor: PSECURITY_DESCRIPTOR,
}

impl ProcessLock {
    pub fn new(label: &Sid) -> Result<Self> {
        // Protected, then full access for the system, the person and the label. A sandboxed process
        // needs both the person's entry and its label's to match.
        let text = format!(
            "D:P(A;;GA;;;SY)(A;;GA;;;{})(A;;GA;;;{})",
            Sid::of_current_user()?.to_text()?,
            label.to_text()?,
        );
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(wide(text).as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
        }
        .context("building the process lock")?;
        Ok(Self { descriptor })
    }

    /// For the process and its first thread.
    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.descriptor.0,
            bInheritHandle: FALSE,
        }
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
            SetKernelObjectSecurity(
                token,
                DACL_SECURITY_INFORMATION,
                self.descriptor,
            )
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
                self.descriptor,
                &mut present,
                &mut acl,
                &mut defaulted,
            )?;
        }
        Ok(acl)
    }
}

impl Drop for ProcessLock {
    fn drop(&mut self) {
        unsafe { LocalFree(Some(HLOCAL(self.descriptor.0))) };
    }
}
