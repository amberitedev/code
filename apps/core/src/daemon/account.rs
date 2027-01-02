//! The OS account `core-cli setup` creates. Core runs as it, and so does every server, in a sandbox of
//! its own (see `daemon::sandbox`). Nobody can sign in to it.

use color_eyre::eyre::{Result, WrapErr};

pub const CORE: &str = "amberite-core";

/// The account by its OS id: a uid and its primary group on Linux and macOS.
#[cfg(unix)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Account {
    pub uid: u32,
    pub gid: u32,
}

/// The account by its OS id: a SID on Windows.
#[cfg(windows)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub sid: String,
}

/// What [`create`] made.
pub struct Created {
    pub account: Account,
    /// Only the service manager gets it.
    #[cfg(windows)]
    pub password: String,
}

impl Account {
    /// `None` when the Core is not installed on this machine.
    pub fn find() -> Result<Option<Self>> {
        platform::find()
    }

    /// Whether this process runs as it.
    pub fn is_current(&self) -> Result<bool> {
        platform::is_current(self)
    }
}

/// Create the account, or bring an existing one up to date. Needs admin.
pub fn create() -> Result<Created> {
    platform::create().wrap_err("could not create the Core's account")
}

/// Delete the account. One that is already gone is skipped. Needs admin.
pub fn remove() -> Result<()> {
    platform::remove().wrap_err("could not remove the Core's account")
}

/// The OS id of the account running this process, as the install record stores it.
pub fn current_id() -> Result<String> {
    platform::current_id()
}

/// The OS id of a named account, as the install record stores it.
pub fn id_of(name: &str) -> Result<String> {
    platform::id_of(name)
}

#[cfg(unix)]
mod unix {
    use std::process::Command;

    use color_eyre::eyre::{Result, bail, eyre};
    use nix::unistd::{User, getuid};

    use super::{Account, CORE};

    pub fn find() -> Result<Option<Account>> {
        Ok(User::from_name(CORE)?.map(|user| Account {
            uid: user.uid.as_raw(),
            gid: user.gid.as_raw(),
        }))
    }

    pub fn is_current(core: &Account) -> Result<bool> {
        Ok(nix::unistd::geteuid().as_raw() == core.uid)
    }

    /// `sudo` sets `SUDO_UID` to the account that ran it, which is the one meant.
    pub fn current_id() -> Result<String> {
        Ok(std::env::var("SUDO_UID")
            .ok()
            .filter(|uid| uid.parse::<u32>().is_ok())
            .unwrap_or_else(|| getuid().to_string()))
    }

    pub fn id_of(name: &str) -> Result<String> {
        let user =
            User::from_name(name)?.ok_or_else(|| eyre!("no account {name}"))?;
        Ok(user.uid.to_string())
    }

    /// Run a program that must succeed.
    pub fn run(program: &str, args: &[&str]) -> Result<()> {
        let output = Command::new(program).args(args).output()?;
        if !output.status.success() {
            bail!(
                "{program} {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use color_eyre::eyre::{Result, eyre};
    use nix::unistd::{Group, User};

    pub use super::unix::{current_id, find, id_of, is_current};
    use super::{CORE, Created, unix::run};

    fn nologin() -> &'static str {
        ["/usr/sbin/nologin", "/sbin/nologin"]
            .into_iter()
            .find(|path| std::path::Path::new(path).exists())
            .unwrap_or("/bin/false")
    }

    pub fn create() -> Result<Created> {
        if User::from_name(CORE)?.is_none() {
            run(
                "useradd",
                &[
                    "--system",
                    "--user-group",
                    "--no-create-home",
                    "--home-dir",
                    "/nonexistent",
                    "--shell",
                    nologin(),
                    CORE,
                ],
            )?;
        }
        let account =
            find()?.ok_or_else(|| eyre!("the account was not created"))?;
        Ok(Created { account })
    }

    pub fn remove() -> Result<()> {
        if User::from_name(CORE)?.is_some() {
            run("userdel", &[CORE])?;
        }
        if Group::from_name(CORE)?.is_some() {
            run("groupdel", &[CORE])?;
        }
        Ok(())
    }
}

/// Written against `dscl` as documented; not yet run on a Mac.
#[cfg(target_os = "macos")]
mod platform {
    use std::process::Command;

    use color_eyre::eyre::{Result, eyre};
    use nix::unistd::{Group, User};

    pub use super::unix::{current_id, find, id_of, is_current};
    use super::{CORE, Created, unix::run};

    /// Ids below 500 are hidden system accounts on macOS.
    fn free_id() -> Result<u32> {
        let mut used = Vec::new();
        for (kind, key) in
            [("/Users", "UniqueID"), ("/Groups", "PrimaryGroupID")]
        {
            let output = Command::new("dscl")
                .args([".", "-list", kind, key])
                .output()?;
            used.extend(
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .filter_map(|line| line.split_whitespace().last())
                    .filter_map(|id| id.parse::<u32>().ok()),
            );
        }
        (400..500)
            .find(|id| !used.contains(id))
            .ok_or_else(|| eyre!("no free account id between 400 and 499"))
    }

    pub fn create() -> Result<Created> {
        if User::from_name(CORE)?.is_none() {
            let id = free_id()?.to_string();
            let group = format!("/Groups/{CORE}");
            let user = format!("/Users/{CORE}");
            run("dscl", &[".", "-create", &group])?;
            run("dscl", &[".", "-create", &group, "PrimaryGroupID", &id])?;
            run("dscl", &[".", "-create", &group, "Password", "*"])?;
            run("dscl", &[".", "-create", &user])?;
            for (key, value) in [
                ("UniqueID", id.as_str()),
                ("PrimaryGroupID", id.as_str()),
                ("UserShell", "/usr/bin/false"),
                ("NFSHomeDirectory", "/var/empty"),
                ("RealName", CORE),
                ("Password", "*"),
                ("IsHidden", "1"),
            ] {
                run("dscl", &[".", "-create", &user, key, value])?;
            }
        }
        let account =
            find()?.ok_or_else(|| eyre!("the account was not created"))?;
        Ok(Created { account })
    }

    pub fn remove() -> Result<()> {
        if User::from_name(CORE)?.is_some() {
            run("dscl", &[".", "-delete", &format!("/Users/{CORE}")])?;
        }
        if Group::from_name(CORE)?.is_some() {
            run("dscl", &[".", "-delete", &format!("/Groups/{CORE}")])?;
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use std::{io, ptr};

    use color_eyre::eyre::{Result, WrapErr};
    use windows_sys::Win32::{
        Foundation::ERROR_NONE_MAPPED,
        NetworkManagement::NetManagement::{
            NERR_UserExists, NERR_UserNotFound, NetUserAdd, NetUserDel,
            NetUserSetInfo, UF_DONT_EXPIRE_PASSWD, UF_PASSWD_CANT_CHANGE,
            UF_SCRIPT, USER_INFO_1, USER_INFO_1003, USER_PRIV_USER,
        },
        Security::{
            Authentication::Identity::{
                LSA_HANDLE, LSA_OBJECT_ATTRIBUTES, LSA_UNICODE_STRING,
                LsaAddAccountRights, LsaClose, LsaNtStatusToWinError,
                LsaOpenPolicy, LsaRemoveAccountRights, POLICY_CREATE_ACCOUNT,
                POLICY_LOOKUP_NAMES,
            },
            PSID,
        },
        System::Registry::HKEY_LOCAL_MACHINE,
        UI::Shell::DeleteProfileW,
    };

    use super::{Account, CORE, Created};
    use crate::daemon::win::{
        account_sid, check_code, current_sid, delete_registry_value,
        set_registry_dword, wide,
    };

    /// Accounts listed here with 0 are left off the sign-in screen.
    const HIDDEN: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList";
    /// It runs the service, and nobody may sign in to it at the keyboard or over Remote Desktop.
    const RIGHTS: [&str; 3] = [
        "SeServiceLogonRight",
        "SeDenyInteractiveLogonRight",
        "SeDenyRemoteInteractiveLogonRight",
    ];

    pub fn find() -> Result<Option<Account>> {
        match account_sid(CORE) {
            Ok(sid) => Ok(Some(Account { sid })),
            Err(error)
                if error.raw_os_error() == Some(ERROR_NONE_MAPPED as i32) =>
            {
                Ok(None)
            }
            Err(error) => Err(error.into()),
        }
    }

    pub fn is_current(core: &Account) -> Result<bool> {
        Ok(current_sid()? == core.sid)
    }

    /// An elevated process runs as the same account as the one that elevated it.
    pub fn current_id() -> Result<String> {
        Ok(current_sid()?)
    }

    /// A SID is taken as it is: setup run again as admin is told its owner by SID.
    pub fn id_of(name: &str) -> Result<String> {
        if name.starts_with("S-1-") {
            return Ok(name.to_owned());
        }
        account_sid(name).wrap_err_with(|| format!("no account {name}"))
    }

    /// 64 random hex digits plus one upper case letter and one symbol, so every Windows
    /// password policy accepts it.
    fn password() -> String {
        format!(
            "C!{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        )
    }

    pub fn create() -> Result<Created> {
        let password = password();
        user(
            CORE,
            &password,
            "Runs Amberite Core, the Minecraft server manager",
        )?;
        let account = find()?.ok_or_else(|| {
            color_eyre::eyre::eyre!("the account was not created")
        })?;
        Policy::open()?.add(&account.sid, &RIGHTS)?;
        set_registry_dword(HKEY_LOCAL_MACHINE, HIDDEN, CORE, 0)?;
        Ok(Created { account, password })
    }

    /// Create a local account, or reset the password of one that exists.
    fn user(name: &str, password: &str, comment: &str) -> io::Result<()> {
        let mut name_w = wide(name);
        let mut password_w = wide(password);
        let mut comment_w = wide(comment);
        let info = USER_INFO_1 {
            usri1_name: name_w.as_mut_ptr(),
            usri1_password: password_w.as_mut_ptr(),
            usri1_password_age: 0,
            usri1_priv: USER_PRIV_USER,
            usri1_home_dir: ptr::null_mut(),
            usri1_comment: comment_w.as_mut_ptr(),
            usri1_flags: UF_SCRIPT
                | UF_DONT_EXPIRE_PASSWD
                | UF_PASSWD_CANT_CHANGE,
            usri1_script_path: ptr::null_mut(),
        };
        // SAFETY: `info` and its strings live across the call.
        let code = unsafe {
            NetUserAdd(
                ptr::null(),
                1,
                (&raw const info).cast(),
                ptr::null_mut(),
            )
        };
        if code != NERR_UserExists {
            return check_code(code);
        }
        let info = USER_INFO_1003 {
            usri1003_password: password_w.as_mut_ptr(),
        };
        // SAFETY: `info` lives across the call.
        check_code(unsafe {
            NetUserSetInfo(
                ptr::null(),
                name_w.as_ptr(),
                1003,
                (&raw const info).cast(),
                ptr::null_mut(),
            )
        })
    }

    pub fn remove() -> Result<()> {
        if let Some(account) = find()? {
            Policy::open()?.remove_all(&account.sid)?;
            // The service's profile folder.
            // SAFETY: a valid SID string.
            unsafe {
                DeleteProfileW(
                    wide(&account.sid).as_ptr(),
                    ptr::null(),
                    ptr::null(),
                )
            };
        }
        // SAFETY: a valid account name.
        let code = unsafe { NetUserDel(ptr::null(), wide(CORE).as_ptr()) };
        if code != NERR_UserNotFound {
            check_code(code)?;
        }
        delete_registry_value(HKEY_LOCAL_MACHINE, HIDDEN, CORE)?;
        Ok(())
    }

    /// The local security policy, for account rights.
    struct Policy(LSA_HANDLE);

    impl Policy {
        fn open() -> io::Result<Self> {
            let attributes = LSA_OBJECT_ATTRIBUTES::default();
            let mut handle = 0;
            // SAFETY: zeroed attributes are what LsaOpenPolicy expects.
            lsa(unsafe {
                LsaOpenPolicy(
                    ptr::null(),
                    &raw const attributes,
                    (POLICY_CREATE_ACCOUNT | POLICY_LOOKUP_NAMES) as u32,
                    &raw mut handle,
                )
            })?;
            Ok(Self(handle))
        }

        fn add(&self, sid: &str, rights: &[&str]) -> io::Result<()> {
            let sid = Sid::parse(sid)?;
            let mut names: Vec<Vec<u16>> = rights.iter().map(wide).collect();
            let strings: Vec<LSA_UNICODE_STRING> =
                names.iter_mut().map(|name| lsa_string(name)).collect();
            // SAFETY: the strings and SID live across the call.
            lsa(unsafe {
                LsaAddAccountRights(
                    self.0,
                    sid.0,
                    strings.as_ptr(),
                    strings.len() as u32,
                )
            })
        }

        fn remove_all(&self, sid: &str) -> io::Result<()> {
            let sid = Sid::parse(sid)?;
            // SAFETY: a valid SID; `true` removes every right.
            let result = lsa(unsafe {
                LsaRemoveAccountRights(self.0, sid.0, true, ptr::null(), 0)
            });
            match result {
                // An account with no rights left has no policy entry.
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                result => result,
            }
        }
    }

    impl Drop for Policy {
        fn drop(&mut self) {
            // SAFETY: opened by LsaOpenPolicy.
            unsafe { LsaClose(self.0) };
        }
    }

    fn lsa(status: i32) -> io::Result<()> {
        // SAFETY: converts a status code.
        check_code(unsafe { LsaNtStatusToWinError(status) })
    }

    /// `name` without its terminating NUL, which LSA strings leave out.
    fn lsa_string(name: &mut [u16]) -> LSA_UNICODE_STRING {
        let bytes = ((name.len() - 1) * 2) as u16;
        LSA_UNICODE_STRING {
            Length: bytes,
            MaximumLength: bytes + 2,
            Buffer: name.as_mut_ptr(),
        }
    }

    /// A binary SID parsed from its string form, freed on drop.
    struct Sid(PSID);

    impl Sid {
        fn parse(text: &str) -> io::Result<Self> {
            use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
            let mut sid = ptr::null_mut();
            // SAFETY: freed by Drop.
            crate::daemon::win::check(unsafe {
                ConvertStringSidToSidW(wide(text).as_ptr(), &raw mut sid)
            })?;
            Ok(Self(sid))
        }
    }

    impl Drop for Sid {
        fn drop(&mut self) {
            // SAFETY: allocated by ConvertStringSidToSidW with LocalAlloc.
            unsafe { windows_sys::Win32::Foundation::LocalFree(self.0) };
        }
    }
}
