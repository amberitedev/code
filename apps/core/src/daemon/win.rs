//! Small wrappers over the Win32 calls more than one module needs: wide strings, handles, account
//! ids (SIDs), security descriptors written as SDDL, privileges, the registry, and running a
//! program as admin.

use std::{ffi::OsStr, io, os::windows::ffi::OsStrExt, path::Path, ptr};

use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_CANCELLED, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS,
        ERROR_NOT_ALL_ASSIGNED, GetLastError, HANDLE, LUID, LocalFree,
    },
    Security::{
        AdjustTokenPrivileges,
        Authorization::{
            ConvertSidToStringSidW,
            ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1, SE_FILE_OBJECT, SetNamedSecurityInfoW,
        },
        DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl,
        GetTokenInformation, LUID_AND_ATTRIBUTES, LookupAccountNameW,
        LookupPrivilegeValueW, PROTECTED_DACL_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID, SE_PRIVILEGE_ENABLED, SECURITY_ATTRIBUTES,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY, TOKEN_USER,
        TokenUser,
    },
    System::{
        Console::{STD_ERROR_HANDLE, STD_OUTPUT_HANDLE, SetStdHandle},
        Registry::{
            HKEY, KEY_READ, REG_DWORD, REG_EXPAND_SZ, REG_SZ, RRF_NOEXPAND,
            RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey,
            RegDeleteKeyValueW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
            RegSetKeyValueW,
        },
        Threading::{
            GetCurrentProcess, GetExitCodeProcess, INFINITE, OpenProcessToken,
            WaitForSingleObject,
        },
    },
    UI::{
        Shell::{
            ASSOCF_IS_PROTOCOL, ASSOCSTR_COMMAND, AssocQueryStringW,
            IsUserAnAdmin, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC,
            SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
        },
        WindowsAndMessaging::{
            HWND_BROADCAST, SMTO_ABORTIFHUNG, SW_HIDE, SW_SHOWNORMAL,
            SendMessageTimeoutW, WM_SETTINGCHANGE,
        },
    },
};

/// A NUL-terminated UTF-16 copy of `text`, for Win32 calls.
pub fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain(Some(0)).collect()
}

/// `Ok` when a Win32 call that returns `BOOL` succeeded, else the thread's last error.
pub fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// `Ok` when a Win32 call that returns an error code succeeded.
pub fn check_code(code: u32) -> io::Result<()> {
    match code {
        0 => Ok(()),
        code => Err(io::Error::from_raw_os_error(code as i32)),
    }
}

/// A kernel handle, closed on drop.
#[derive(Debug)]
pub struct Handle(pub HANDLE);

// SAFETY: kernel handles are process-wide and may be used from any thread.
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}

impl Handle {
    /// Give up ownership without closing.
    pub fn into_raw(self) -> HANDLE {
        let handle = self.0;
        std::mem::forget(self);
        handle
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: the handle is owned by this value and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Whether this process runs with administrator rights.
pub fn is_admin() -> bool {
    // SAFETY: no arguments.
    unsafe { IsUserAnAdmin() != 0 }
}

/// The SID (`S-1-5-21-...`) of a local account.
pub fn account_sid(name: &str) -> io::Result<String> {
    let name = wide(name);
    let (mut sid_len, mut domain_len, mut kind) = (0u32, 0u32, 0);
    // SAFETY: a size query with null buffers; the lengths are written.
    unsafe {
        LookupAccountNameW(
            ptr::null(),
            name.as_ptr(),
            ptr::null_mut(),
            &raw mut sid_len,
            ptr::null_mut(),
            &raw mut domain_len,
            &raw mut kind,
        );
    }
    if sid_len == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut sid = vec![0usize; (sid_len as usize).div_ceil(size_of::<usize>())];
    let mut domain = vec![0u16; domain_len as usize];
    // SAFETY: both buffers are at least as large as the sizes passed.
    check(unsafe {
        LookupAccountNameW(
            ptr::null(),
            name.as_ptr(),
            sid.as_mut_ptr().cast(),
            &raw mut sid_len,
            domain.as_mut_ptr(),
            &raw mut domain_len,
            &raw mut kind,
        )
    })?;
    sid_string(sid.as_mut_ptr().cast())
}

/// The SID of the account this process runs as.
pub fn current_sid() -> io::Result<String> {
    let token = process_token(TOKEN_QUERY)?;
    let mut len = 0u32;
    // SAFETY: a size query with a null buffer.
    unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            ptr::null_mut(),
            0,
            &raw mut len,
        )
    };
    let mut buffer = vec![0usize; (len as usize).div_ceil(size_of::<usize>())];
    // SAFETY: the buffer is `len` bytes, aligned for TOKEN_USER.
    check(unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            len,
            &raw mut len,
        )
    })?;
    // SAFETY: GetTokenInformation filled the buffer with a TOKEN_USER.
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    sid_string(user.User.Sid)
}

fn sid_string(sid: PSID) -> io::Result<String> {
    let mut text = ptr::null_mut();
    // SAFETY: `sid` is a valid SID; the string is freed below.
    check(unsafe { ConvertSidToStringSidW(sid, &raw mut text) })?;
    // SAFETY: ConvertSidToStringSidW returns a NUL-terminated string.
    let string = unsafe { from_wide_ptr(text) };
    // SAFETY: allocated by ConvertSidToStringSidW with LocalAlloc.
    unsafe { LocalFree(text.cast()) };
    Ok(string)
}

/// A NUL-terminated UTF-16 string as a `String`.
///
/// # Safety
/// `text` must point to a NUL-terminated UTF-16 string.
unsafe fn from_wide_ptr(text: *const u16) -> String {
    let mut len = 0;
    // SAFETY: the caller promises a terminating NUL.
    while unsafe { *text.add(len) } != 0 {
        len += 1;
    }
    // SAFETY: `len` units were just read.
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) })
}

fn process_token(access: u32) -> io::Result<Handle> {
    let mut token = ptr::null_mut();
    // SAFETY: the pseudo handle needs no closing; the token is owned by `Handle`.
    check(unsafe {
        OpenProcessToken(GetCurrentProcess(), access, &raw mut token)
    })?;
    Ok(Handle(token))
}

/// A security descriptor parsed from SDDL, freed on drop.
pub struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

// SAFETY: the descriptor is plain memory owned by this value.
unsafe impl Send for SecurityDescriptor {}
unsafe impl Sync for SecurityDescriptor {}

impl SecurityDescriptor {
    pub fn from_sddl(sddl: &str) -> io::Result<Self> {
        let mut descriptor = ptr::null_mut();
        // SAFETY: the descriptor is freed by Drop.
        check(unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(sddl).as_ptr(),
                SDDL_REVISION_1,
                &raw mut descriptor,
                ptr::null_mut(),
            )
        })?;
        Ok(Self(descriptor))
    }

    pub fn as_ptr(&self) -> PSECURITY_DESCRIPTOR {
        self.0
    }

    /// Attributes that point at this descriptor. Valid while `self` lives.
    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0,
            bInheritHandle: 0,
        }
    }
}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe { LocalFree(self.0.cast()) };
    }
}

/// Replace the permissions of `path` with the DACL in `sddl`, ignoring the parent's, and pass
/// its inheritable entries down to everything already inside.
pub fn set_path_permissions(path: &Path, sddl: &str) -> io::Result<()> {
    let descriptor = SecurityDescriptor::from_sddl(sddl)?;
    let (mut present, mut defaulted) = (0, 0);
    let mut dacl = ptr::null_mut();
    // SAFETY: `dacl` points into `descriptor`, which outlives its use.
    check(unsafe {
        GetSecurityDescriptorDacl(
            descriptor.as_ptr(),
            &raw mut present,
            &raw mut dacl,
            &raw mut defaulted,
        )
    })?;
    // SAFETY: a valid path and DACL.
    check_code(unsafe {
        SetNamedSecurityInfoW(
            wide(path).as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            dacl,
            ptr::null(),
        )
    })
}

/// Turn on privileges this process already holds. `CreateProcessAsUser` needs "replace a
/// process level token" and "adjust memory quotas" turned on.
pub fn enable_privileges(names: &[&str]) -> io::Result<()> {
    let token = process_token(TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY)?;
    for name in names {
        let mut luid = LUID::default();
        // SAFETY: a valid privilege name.
        check(unsafe {
            LookupPrivilegeValueW(
                ptr::null(),
                wide(name).as_ptr(),
                &raw mut luid,
            )
        })?;
        let privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        // SAFETY: a valid token and privilege list.
        check(unsafe {
            AdjustTokenPrivileges(
                token.0,
                0,
                &raw const privileges,
                0,
                ptr::null_mut(),
                ptr::null_mut(),
            )
        })?;
        // AdjustTokenPrivileges succeeds even when the token lacks the privilege.
        // SAFETY: reads the thread's last error.
        if unsafe { GetLastError() } == ERROR_NOT_ALL_ASSIGNED {
            return Err(io::Error::other(format!(
                "this account does not hold {name}"
            )));
        }
    }
    Ok(())
}

/// A `REG_DWORD` value.
pub fn registry_dword(key: HKEY, subkey: &str, value: &str) -> io::Result<u32> {
    let mut data = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: `data` is a DWORD and `size` says so.
    check_code(unsafe {
        RegGetValueW(
            key,
            wide(subkey).as_ptr(),
            wide(value).as_ptr(),
            RRF_RT_REG_DWORD,
            ptr::null_mut(),
            (&raw mut data).cast(),
            &raw mut size,
        )
    })?;
    Ok(data)
}

/// Write a `REG_DWORD` value, creating the key when missing.
pub fn set_registry_dword(
    key: HKEY,
    subkey: &str,
    value: &str,
    data: u32,
) -> io::Result<()> {
    // SAFETY: `data` is a DWORD and the size says so.
    check_code(unsafe {
        RegSetKeyValueW(
            key,
            wide(subkey).as_ptr(),
            wide(value).as_ptr(),
            REG_DWORD,
            (&raw const data).cast(),
            size_of::<u32>() as u32,
        )
    })
}

/// Delete a registry value. A value that is already gone is not an error.
pub fn delete_registry_value(
    key: HKEY,
    subkey: &str,
    value: &str,
) -> io::Result<()> {
    // SAFETY: valid strings.
    let code = unsafe {
        RegDeleteKeyValueW(key, wide(subkey).as_ptr(), wide(value).as_ptr())
    };
    match check_code(code) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// The data of every `REG_SZ` value of a registry key.
pub fn registry_strings(key: HKEY, subkey: &str) -> io::Result<Vec<String>> {
    let mut opened = ptr::null_mut();
    // SAFETY: a valid key and subkey; the opened key is closed below.
    check_code(unsafe {
        RegOpenKeyExW(key, wide(subkey).as_ptr(), 0, KEY_READ, &raw mut opened)
    })?;
    let mut strings = Vec::new();
    // The longest value name the registry allows, plus its NUL.
    let mut name = vec![0u16; 16_384];
    let mut data = vec![0u16; 2048];
    let mut index = 0;
    let result = loop {
        let mut name_len = name.len() as u32;
        let mut data_len = (data.len() * 2) as u32;
        let mut kind = 0;
        // SAFETY: both buffers are as large as the lengths passed.
        let code = unsafe {
            RegEnumValueW(
                opened,
                index,
                name.as_mut_ptr(),
                &raw mut name_len,
                ptr::null(),
                &raw mut kind,
                data.as_mut_ptr().cast(),
                &raw mut data_len,
            )
        };
        match code {
            ERROR_NO_MORE_ITEMS => break Ok(strings),
            ERROR_MORE_DATA => {
                data.resize((data_len as usize).div_ceil(2) + 1, 0);
                continue;
            }
            0 if kind == REG_SZ => {
                let units = &data[..(data_len as usize / 2)];
                let units = units.strip_suffix(&[0]).unwrap_or(units);
                strings.push(String::from_utf16_lossy(units));
            }
            0 => {}
            code => break Err(io::Error::from_raw_os_error(code as i32)),
        }
        index += 1;
    };
    // SAFETY: opened above and closed once.
    unsafe { RegCloseKey(opened) };
    result
}

/// A `REG_SZ` or `REG_EXPAND_SZ` value, as stored: `%SystemRoot%` stays unexpanded.
pub fn registry_string(
    key: HKEY,
    subkey: &str,
    value: &str,
) -> io::Result<String> {
    let (subkey, value) = (wide(subkey), wide(value));
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
    let mut size = 0u32;
    // SAFETY: a size query with a null buffer.
    check_code(unsafe {
        RegGetValueW(
            key,
            subkey.as_ptr(),
            value.as_ptr(),
            flags,
            ptr::null_mut(),
            ptr::null_mut(),
            &raw mut size,
        )
    })?;
    let mut data = vec![0u16; (size as usize).div_ceil(2)];
    // SAFETY: `data` is `size` bytes.
    check_code(unsafe {
        RegGetValueW(
            key,
            subkey.as_ptr(),
            value.as_ptr(),
            flags,
            ptr::null_mut(),
            data.as_mut_ptr().cast(),
            &raw mut size,
        )
    })?;
    let units = &data[..(size as usize / 2)];
    let units = units.strip_suffix(&[0]).unwrap_or(units);
    Ok(String::from_utf16_lossy(units))
}

/// Write a `REG_EXPAND_SZ` value, creating the key when missing.
pub fn set_registry_expand_string(
    key: HKEY,
    subkey: &str,
    value: &str,
    data: &str,
) -> io::Result<()> {
    let data = wide(data);
    // SAFETY: `data` is NUL-terminated UTF-16 and the size says so in bytes.
    check_code(unsafe {
        RegSetKeyValueW(
            key,
            wide(subkey).as_ptr(),
            wide(value).as_ptr(),
            REG_EXPAND_SZ,
            data.as_ptr().cast(),
            (data.len() * 2) as u32,
        )
    })
}

/// Tell running programs the environment changed, so Explorer, and the terminals it opens
/// from then on, see the new PATH.
pub fn environment_changed() {
    let environment = wide("Environment");
    // SAFETY: a broadcast with a NUL-terminated string, given up on after 5 seconds.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            environment.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            5000,
            ptr::null_mut(),
        )
    };
}

/// Open a link with the program registered for its scheme. With none it fails: Windows would
/// offer to find an app instead.
pub fn open(link: &str) -> io::Result<()> {
    let scheme = link.split_once(':').map_or(link, |(scheme, _)| scheme);
    let mut size = 0u32;
    // SAFETY: a size query with a null buffer.
    let found = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_COMMAND,
            wide(scheme).as_ptr(),
            ptr::null(),
            ptr::null_mut(),
            &raw mut size,
        )
    };
    // S_OK, or S_FALSE for the size alone.
    if found != 0 && found != 1 {
        return Err(io::Error::other(format!("nothing opens {scheme} links")));
    }
    let (verb, file) = (wide("open"), wide(link));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // SAFETY: `info` and the strings it points to outlive the call.
    check(unsafe { ShellExecuteExW(&raw mut info) })
}

/// Run `program` with `parameters` as admin, through the UAC prompt, with no window, and wait
/// for it to end. Its exit code, or `None` when the prompt was declined.
pub fn run_elevated(
    program: &Path,
    parameters: &str,
) -> io::Result<Option<u32>> {
    let (verb, file, parameters) =
        (wide("runas"), wide(program), wide(parameters));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: parameters.as_ptr(),
        nShow: SW_HIDE,
        ..Default::default()
    };
    // SAFETY: `info` and the strings it points to outlive the call.
    if unsafe { ShellExecuteExW(&raw mut info) } == 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            return Ok(None);
        }
        return Err(error);
    }
    let process = Handle(info.hProcess);
    let mut code = 0u32;
    // SAFETY: SEE_MASK_NOCLOSEPROCESS gave a handle to the process, closed by `Handle`.
    unsafe { WaitForSingleObject(process.0, INFINITE) };
    // SAFETY: as above.
    check(unsafe { GetExitCodeProcess(process.0, &raw mut code) })?;
    Ok(Some(code))
}

/// `args` as one Windows command line, each quoted as the C runtime splits them again.
pub fn command_line(args: &[String]) -> String {
    args.iter()
        .map(|arg| {
            if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
                return arg.clone();
            }
            let mut quoted = String::from('"');
            let mut backslashes = 0;
            for c in arg.chars() {
                match c {
                    '\\' => backslashes += 1,
                    // Those before a quote are doubled, and the quote escaped.
                    '"' => {
                        quoted.push_str(&"\\".repeat(backslashes + 1));
                        backslashes = 0;
                    }
                    _ => backslashes = 0,
                }
                quoted.push(c);
            }
            // Backslashes before the closing quote are doubled, so they stay backslashes.
            quoted.push_str(&"\\".repeat(backslashes));
            quoted.push('"');
            quoted
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Send everything this process prints, out and err, to a new file at `path`. The path comes
/// from whoever started the command, who may not be the admin who elevated it, so the file must
/// not exist yet: an existing file or a link there is refused, never written over.
pub fn redirect_output(path: &Path) -> io::Result<()> {
    use std::os::windows::io::IntoRawHandle;

    let file = std::fs::File::create_new(path)?;
    let handle = file.into_raw_handle();
    // SAFETY: the handle stays open for the life of the process.
    check(unsafe { SetStdHandle(STD_OUTPUT_HANDLE, handle) })?;
    // SAFETY: as above.
    check(unsafe { SetStdHandle(STD_ERROR_HANDLE, handle) })
}

#[cfg(test)]
mod tests {
    use super::command_line;

    #[test]
    fn a_command_line_quotes_what_the_c_runtime_would_split() {
        let args = [
            "doctor",
            r"C:\Users\A B\Temp\out.txt",
            "",
            r#"say "hi""#,
            r"C:\Dir With Space\",
        ]
        .map(String::from);
        assert_eq!(
            command_line(&args),
            r#"doctor "C:\Users\A B\Temp\out.txt" "" "say \"hi\"" "C:\Dir With Space\\""#
        );
    }
}
