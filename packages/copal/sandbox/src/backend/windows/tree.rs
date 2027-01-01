//! Gives a folder's permissions to everything in it, and says what did not take them.
//!
//! Windows can only change the permissions of a file for its owner or an administrator. For one that
//! belongs to someone else, `SetNamedSecurityInfoW` on the folder still says that all went well.

use std::{cell::RefCell, ffi::c_void, io, path::PathBuf};

use anyhow::{Context, Result};
use windows::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND,
            ERROR_SUCCESS, WIN32_ERROR,
        },
        Security::{
            ACL,
            Authorization::{
                PROG_INVOKE_SETTING, ProgressInvokeOnError, SE_FILE_OBJECT,
                TREE_SEC_INFO_SET, TreeSetNamedSecurityInfoW,
            },
            DACL_SECURITY_INFORMATION,
        },
    },
    core::{BOOL, PCWSTR},
};

use super::appcontainer::strip_verbatim_prefix;

type Failures = RefCell<Vec<(PathBuf, WIN32_ERROR)>>;

/// Returns the paths that refused. Windows does not look inside a folder that did. A file that turned
/// inheriting off inherits again after this.
pub(super) fn set_dacl(
    encoded_path: &[u16],
    dacl: *const ACL,
) -> Result<Vec<PathBuf>> {
    let failures = Failures::default();
    // SAFETY: the path ends with a zero, and the list and `failures` outlive the call, which calls
    // `note` on this thread only.
    let result = unsafe {
        TreeSetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(dacl),
            None,
            TREE_SEC_INFO_SET,
            Some(note),
            ProgressInvokeOnError,
            Some((&raw const failures).cast()),
        )
    };
    let mut failures = failures.into_inner();
    if result != ERROR_SUCCESS
        && failures.iter().all(|(_, error)| *error != result)
    {
        let path = PathBuf::from(String::from_utf16_lossy(
            encoded_path.strip_suffix(&[0]).unwrap_or(encoded_path),
        ));
        failures.push((path, result));
    }
    let mut refused = Vec::new();
    for (path, error) in failures {
        match error {
            ERROR_ACCESS_DENIED => refused.push(strip_verbatim_prefix(&path)),
            // It went away since its folder was listed.
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => {}
            _ => {
                return Err(io::Error::from_raw_os_error(error.0 as i32))
                    .with_context(|| {
                        format!("giving the sandbox access to {path:?}")
                    });
            }
        }
    }
    Ok(refused)
}

unsafe extern "system" fn note(
    path: PCWSTR,
    status: u32,
    _setting: *mut PROG_INVOKE_SETTING,
    failures: *const c_void,
    _is_set: BOOL,
) {
    if status == ERROR_SUCCESS.0 {
        return;
    }
    // SAFETY: Windows gives the path it is at, and back what `set_dacl` gave it.
    let (path, failures) =
        unsafe { (path.to_hstring(), &*failures.cast::<Failures>()) };
    failures
        .borrow_mut()
        .push((PathBuf::from(path.to_os_string()), WIN32_ERROR(status)));
}

#[cfg(all(test, feature = "os-sandbox"))]
mod tests {
    use std::{
        fs,
        os::windows::fs::OpenOptionsExt,
        path::Path,
        process::Command,
        sync::{Arc, Mutex},
    };

    use copal_files::{Folder, TxError, TxFileSystem};
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, WRITE_DAC,
    };

    use super::*;
    use crate::{
        SandboxCommand, SandboxEnv, SandboxError,
        backend::{
            tests::{Fixture, OK, action},
            windows::sid::Sid,
        },
    };

    /// Leaves this account with everything but changing the permissions, as an administrator's file
    /// in a folder on another drive does.
    fn refuse(path: &Path) {
        let user = Sid::of_current_user().unwrap().to_text().unwrap();
        let inside = if path.is_dir() { "(OI)(CI)" } else { "" };
        let icacls = |arguments: &[&str]| {
            Command::new("icacls")
                .arg(path)
                .args(arguments)
                .output()
                .unwrap()
        };
        // `S-1-3-4` stands for the owner, who could change them otherwise.
        let done = icacls(&[
            "/inheritance:r",
            "/grant:r",
            "*S-1-3-4:(M)",
            &format!("*{user}:{inside}(M)"),
        ]);
        assert!(done.status.success(), "{done:?}");
        // On GitHub this is an administrator, who can give the file away and has access of its own.
        icacls(&["/setowner", "*S-1-5-18"]);
        icacls(&["/remove:g", "*S-1-5-18", "*S-1-5-32-544"]);
        let refused = fs::OpenOptions::new()
            .access_mode(WRITE_DAC.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
            .open(path)
            .unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::PermissionDenied);
    }

    /// An instance with a world that has a refused file in a refused folder.
    fn instance(fixture: &Fixture) -> (PathBuf, [PathBuf; 3]) {
        let instance = fixture.folder("instance");
        let world = instance.join("saves").join("world");
        let (level, region) = (world.join("level.dat"), world.join("region"));
        fs::create_dir_all(&region).unwrap();
        fs::write(&level, "level").unwrap();
        fs::write(region.join("r.0.0.mca"), "region").unwrap();
        for path in [&level, &region, &world] {
            refuse(path);
        }
        (instance, [world, level, region])
    }

    fn command(
        fixture: &Fixture,
        instance: &Path,
        actions: &[String],
    ) -> SandboxCommand {
        SandboxCommand {
            read_write_paths: vec![instance.to_owned()],
            must_reach: vec![instance.to_owned()],
            ..fixture.command("a", actions)
        }
    }

    async fn unreachable(command: SandboxCommand) -> Vec<PathBuf> {
        let env = SandboxEnv::new().await.unwrap();
        let error = env.spawn(command).await.unwrap_err();
        match error.downcast::<SandboxError>().unwrap() {
            SandboxError::Unreachable(paths) => paths,
            error => panic!("{error}"),
        }
    }

    fn plain(paths: &[PathBuf]) -> Vec<PathBuf> {
        paths
            .iter()
            .map(|path| strip_verbatim_prefix(&path.canonicalize().unwrap()))
            .collect()
    }

    #[tokio::test]
    async fn a_start_names_each_file_that_refuses_the_sandbox() {
        let fixture = Fixture::new();
        let (instance, [world, level, _]) = instance(&fixture);
        let options = instance.join("options.txt");
        fs::write(&options, "options").unwrap();
        refuse(&options);
        // What a link leads to is not the launcher's.
        let theirs = fixture.folder("theirs");
        fs::write(theirs.join("diary.txt"), "diary").unwrap();
        refuse(&theirs.join("diary.txt"));
        let linked = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&instance.join("link"), &theirs])
            .output()
            .unwrap();
        assert!(linked.status.success(), "{linked:?}");
        for keep_access in [vec![], vec![instance.clone()]] {
            let mut command = command(&fixture, &instance, &[]);
            command.keep_access = keep_access;
            let found = unreachable(command).await;
            assert_eq!(found, plain(&[options.clone(), world.clone()]));
        }

        // Also when it is what was asked for itself, and once for one that no repair helped.
        let asked = Arc::new(Mutex::new(Vec::new()));
        let mut again = command(&fixture, &level, &[]);
        again.repair = Some(Box::new({
            let asked = Arc::clone(&asked);
            move |paths| {
                asked.lock().unwrap().extend(paths);
                Box::pin(async { Ok(()) })
            }
        }));
        assert_eq!(unreachable(again).await, plain(&[level.clone()]));
        assert_eq!(*asked.lock().unwrap(), plain(&[level.clone()]));
        assert_eq!(fs::read_to_string(&level).unwrap(), "level");
    }

    #[tokio::test]
    async fn a_sandbox_uses_the_files_that_were_renewed_for_it() {
        use_renewed_files(false).await;
    }

    #[tokio::test]
    async fn a_sandbox_that_keeps_its_access_uses_renewed_files_too() {
        use_renewed_files(true).await;
    }

    async fn use_renewed_files(keeps_access: bool) {
        let fixture = Fixture::new();
        let (instance, [world, level, region]) = instance(&fixture);
        let chunk = region.join("r.0.0.mca");
        // Longer than the 260 characters that Windows takes without asking.
        let deep = instance.join("saves").join(["deep"; 60].join("/"));
        fs::create_dir_all(&deep).unwrap();
        let deep = deep.join("a.txt");
        fs::write(&deep, "deep").unwrap();
        let actions = [
            action("read", deep.display()),
            action("read", level.display()),
            action("read", chunk.display()),
            action("append", level.display()),
            action("append", chunk.display()),
            action("write", region.join("r.0.1.mca").display()),
            action("write", world.join("session.lock").display()),
        ];
        let mut command = command(&fixture, &instance, &actions);
        // Two grants then name the same world.
        command
            .read_only_paths
            .append(&mut command.read_write_paths);
        command.read_write_paths.push(instance.join("saves"));
        if keeps_access {
            command.keep_access.push(instance.clone());
        }
        let root = strip_verbatim_prefix(&instance.canonicalize().unwrap());
        command.repair = Some(Box::new(move |paths| {
            let root = root.clone();
            Box::pin(async move {
                let files = TxFileSystem::builder(Folder::open(&root)?);
                files
                    .make()
                    .await?
                    .with_transaction(async |tx| {
                        for path in &paths {
                            let path = path.strip_prefix(&root).unwrap();
                            let path = path.to_str().unwrap();
                            tx.renew(&path.replace('\\', "/")).await?;
                        }
                        Ok::<_, TxError>(())
                    })
                    .await?;
                Ok(())
            })
        }));
        let mut sandbox = fixture.start(command).await;
        for action in &actions {
            assert_eq!(sandbox.next(), OK, "{action}");
        }
        sandbox.finish().await;
        assert_eq!(fs::read_to_string(&level).unwrap(), "level");
        assert_eq!(fs::read_to_string(&chunk).unwrap(), "region");
    }
}
