//! Security identifiers: who a permission on a folder or a process is given to.

use std::{ffi::OsStr, os::windows::ffi::OsStrExt};

use anyhow::{Result, ensure};
use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree},
        Security::{
            Authorization::{ConvertSidToStringSidW, ConvertStringSidToSidW},
            DeriveCapabilitySidsFromName, GetLengthSid, GetTokenInformation,
            IsValidSid, PSID, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    },
    core::{PCWSTR, PWSTR},
};

/// An owned copy of a SID.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Sid(Vec<u32>);

impl Sid {
    /// # Safety
    ///
    /// `sid` must point to a SID.
    pub unsafe fn copy_from(sid: PSID) -> Result<Self> {
        ensure!(
            !sid.is_invalid() && unsafe { IsValidSid(sid) }.as_bool(),
            "Windows returned an invalid SID"
        );
        let length = unsafe { GetLengthSid(sid) } as usize;
        // `u32`s, because a SID is made of them and has to be aligned like one.
        let mut copy = vec![0_u32; length.div_ceil(size_of::<u32>())];
        unsafe {
            std::ptr::copy_nonoverlapping(
                sid.0.cast::<u8>(),
                copy.as_mut_ptr().cast::<u8>(),
                length,
            );
        }
        Ok(Self(copy))
    }

    pub fn parse(text: &str) -> Result<Self> {
        let wide = wide(text);
        let mut sid = PSID::default();
        unsafe { ConvertStringSidToSidW(PCWSTR(wide.as_ptr()), &mut sid)? };
        scopeguard::defer! {
            unsafe { LocalFree(Some(HLOCAL(sid.0))) };
        }
        unsafe { Self::copy_from(sid) }
    }

    /// The label a capability name stands for. The same name always gives the same SID, and nothing
    /// is registered.
    pub fn of_capability(name: impl AsRef<OsStr>) -> Result<Self> {
        let name = wide(name);
        let mut group_sids = std::ptr::null_mut();
        let mut group_sid_count = 0;
        let mut capability_sids = std::ptr::null_mut();
        let mut capability_sid_count = 0;
        unsafe {
            DeriveCapabilitySidsFromName(
                PCWSTR(name.as_ptr()),
                &mut group_sids,
                &mut group_sid_count,
                &mut capability_sids,
                &mut capability_sid_count,
            )?;
        }
        scopeguard::defer! {
            free_sid_array(group_sids, group_sid_count);
            free_sid_array(capability_sids, capability_sid_count);
        }
        ensure!(
            capability_sid_count > 0 && !capability_sids.is_null(),
            "DeriveCapabilitySidsFromName returned no capability SID"
        );
        unsafe { Self::copy_from(capability_sids.read()) }
    }

    /// The person running this program.
    pub fn of_current_user() -> Result<Self> {
        let mut token = HANDLE::default();
        unsafe {
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        }
        scopeguard::defer! {
            _ = unsafe { CloseHandle(token) };
        }
        let mut length = 0;
        // Fails with the size it needs.
        _ = unsafe {
            GetTokenInformation(token, TokenUser, None, 0, &mut length)
        };
        let mut buffer =
            vec![0_u64; (length as usize).div_ceil(size_of::<u64>())];
        unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                Some(buffer.as_mut_ptr().cast()),
                length,
                &mut length,
            )?;
            Self::copy_from((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid)
        }
    }

    /// Windows takes this as a mutable pointer and does not write through it.
    pub fn as_psid(&self) -> PSID {
        PSID(self.0.as_ptr().cast_mut().cast())
    }

    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: the same memory, and every byte of a number is a byte.
        unsafe {
            std::slice::from_raw_parts(
                self.0.as_ptr().cast(),
                size_of_val(self.0.as_slice()),
            )
        }
    }

    pub fn to_text(&self) -> Result<String> {
        let mut text = PWSTR::default();
        unsafe { ConvertSidToStringSidW(self.as_psid(), &mut text)? };
        scopeguard::defer! {
            unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        }
        Ok(unsafe { text.to_string()? })
    }
}

impl std::fmt::Debug for Sid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.to_text().unwrap_or_else(|err| err.to_string()))
    }
}

pub(super) fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

fn free_sid_array(sids: *mut PSID, count: u32) {
    if sids.is_null() {
        return;
    }
    unsafe {
        for index in 0..count as usize {
            LocalFree(Some(HLOCAL(sids.add(index).read().0)));
        }
        LocalFree(Some(HLOCAL(sids.cast())));
    }
}
