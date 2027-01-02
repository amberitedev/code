use std::{
    collections::{BTreeSet, HashSet},
    ffi::{OsStr, OsString},
    fs::OpenOptions,
    io::{Error, ErrorKind},
    net::SocketAddr,
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::OwnedHandle},
    path::{Path, PathBuf},
    sync::Arc,
};

use tracing::info;
use windows::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_CANCELLED,
            ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER,
            ERROR_PATH_NOT_FOUND, ERROR_SUCCESS, GENERIC_EXECUTE, GENERIC_READ,
            HANDLE, LocalFree,
        },
        Security::{
            ACCESS_ALLOWED_ACE, ACCESS_DENIED_ACE, ACE_HEADER, ACL,
            Authorization::{
                EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW,
                GetSecurityInfo, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS,
                SE_FILE_OBJECT, SE_OBJECT_TYPE, SE_REGISTRY_KEY,
                SE_WINDOW_OBJECT, SET_ACCESS, SetEntriesInAclW,
                SetNamedSecurityInfoW, SetSecurityInfo, TRUSTEE_IS_GROUP,
                TRUSTEE_IS_SID, TRUSTEE_W,
            },
            CONTAINER_INHERIT_ACE, CreateWellKnownSid,
            DACL_SECURITY_INFORMATION, EqualSid, FreeSid, GetAce,
            GetSecurityDescriptorControl, INHERIT_ONLY_ACE, INHERITED_ACE,
            InitializeSecurityDescriptor,
            Isolation::{
                CreateAppContainerProfile,
                DeriveAppContainerSidFromAppContainerName,
            },
            NO_INHERITANCE, OBJECT_INHERIT_ACE, PSECURITY_DESCRIPTOR, PSID,
            SE_DACL_AUTO_INHERIT_REQ, SE_DACL_AUTO_INHERITED,
            SE_DACL_PROTECTED, SECURITY_CAPABILITIES,
            SECURITY_DESCRIPTOR_CONTROL, SID_AND_ATTRIBUTES, SetFileSecurityW,
            SetSecurityDescriptorControl, SetSecurityDescriptorDacl,
            WELL_KNOWN_SID_TYPE, WinCapabilityInternetClientServerSid,
            WinCapabilityInternetClientSid,
            WinCapabilityPrivateNetworkClientServerSid,
        },
        Storage::FileSystem::{
            DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_GENERIC_EXECUTE,
            FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_TRAVERSE, READ_CONTROL,
            WRITE_DAC,
        },
        System::{
            Registry::KEY_READ,
            StationsAndDesktops::OpenWindowStationW,
            SystemServices::{
                ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE,
                SE_GROUP_ENABLED, SECURITY_DESCRIPTOR_REVISION,
            },
            Threading::PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
        },
        UI::{
            Shell::FOLDERID_UserProfiles,
            WindowsAndMessaging::WINSTA_WRITEATTRIBUTES,
        },
    },
    core::{HRESULT, PCWSTR, PWSTR},
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use async_trait::async_trait;
use derive_more::Debug;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    SandboxCommand, SandboxError, SandboxExitStatus, SandboxRules,
    SavedSandbox,
    backend::{
        Backend, ExposedPath, SandboxChild, SandboxChildOp, SandboxEnv,
        SandboxHandle, SandboxHandleOp,
        pathset::{PathSet, ReadWritePathSet},
    },
    command_line::{self, SecretsFile},
    default_rules::get_known_folder,
    helper::MakeHelper,
    minecraft::{JAVA_AGENT_JVM_ARGUMENT, create_sandbox_agent},
    path_access::{PathPermission, PathRules},
};

use super::{
    Job, WindowsChild,
    acl::{
        AppliedAclLedger, Grant, GrantKind, PermissionType, ProcessIdentity,
        paths_equal,
    },
    blocked,
    desktop::{Desktop, hidden_station},
    drag_intercept::DragInterceptHandle,
    home::link_into_sandbox_home,
    keep, keeper, localhost,
    lock::ProcessLock,
    relay::SavedRelay,
    sid::{Sid, wide},
};

#[derive(Debug)]
pub struct AppContainer;

#[async_trait]
impl Backend for AppContainer {
    async fn init(make_helper: MakeHelper) -> Result<Box<dyn SandboxEnv>> {
        Ok(Box::new(AppContainerEnv {
            make_helper,
            null_device: super::open_null_device()
                .context("error opening null device")?,
        }))
    }
}

#[derive(Clone, Debug)]
#[debug("AppContainerEnv")]
pub struct AppContainerEnv {
    make_helper: MakeHelper,
    null_device: HANDLE,
}

// HANDLE can be sent across threads despite containing *mut c_void
unsafe impl Send for AppContainerEnv {}
unsafe impl Sync for AppContainerEnv {}

#[async_trait]
impl SandboxEnv for AppContainerEnv {
    async fn spawn(
        &self,
        mut command: SandboxCommand,
    ) -> Result<crate::SandboxChild> {
        let repair = command.repair.take();
        let mut repaired = HashSet::new();
        loop {
            let env = self.clone();
            // For the pipes, which belong to it
            let runtime = tokio::runtime::Handle::current();
            let started = crate::backend::run_on_spawn_thread(move || {
                let _runtime = runtime.enter();
                spawn(&env, command)
            })
            .await??;
            let refused = match started {
                Started::Running(child) => return Ok(*child),
                Started::Refused(again, refused) => {
                    command = *again;
                    refused
                }
            };
            let is_new =
                refused.iter().all(|path| repaired.insert(path.clone()));
            let Some(repair) = repair.as_ref().filter(|_| is_new) else {
                return Err(SandboxError::Unreachable(refused).into());
            };
            // Copies whole files. Every sandbox shares the thread that starts them, so not there.
            repair(refused).await?;
        }
    }

    async fn take_back_access(
        &self,
        name: &OsStr,
        folder: &Path,
    ) -> Result<()> {
        let identity = app_container_sid(name)?.to_text()?;
        let folder = folder.to_owned();
        tokio::task::spawn_blocking(move || keep::take_back(&identity, &folder))
            .await?
    }
}

enum Started {
    Running(Box<crate::SandboxChild>),
    /// What in [`SandboxCommand::must_reach`] did not take the sandbox's access, with the command as
    /// it came. All access is taken back, except to what is in [`SandboxCommand::keep_access`].
    Refused(Box<SandboxCommand>, Vec<PathBuf>),
}

fn spawn(
    env: &AppContainerEnv,
    mut command: SandboxCommand,
) -> Result<Started> {
    // What is taken out of the command before anyone can refuse
    let asked = (
        command.read_only_paths.clone(),
        command.shared_read_only_paths.clone(),
        command.read_write_paths.clone(),
        command.rules.clone(),
        command.extra_environment.clone(),
    );
    let SandboxRules {
        paths: _,
        never: _,
        never_listen: _,
        folders: _,
        registry_keys,
        environment: _,
        internet,
        // Only for Java
        this_computer,
        // Every AppContainer has these
        desktop: _,
        portals: _,
        requests: _,
    } = command.rules.clone();
    ensure!(
        !command.app_container_name.as_os_str().is_empty(),
        "a sandbox needs the name of its launcher"
    );
    let identity = create_app_container(
        command.app_container_name.as_os_str(),
        command.app_container_description.as_os_str(),
    )?;
    let identity_text = identity.to_text()?;
    let label = label_sid(&command)?;
    let label_text = label.to_text()?;
    // No folder is given to it. It tells this run from another one with the same label.
    let run = Sid::of_capability(format!("sandbox.run.{}", Uuid::now_v7()))?;
    let run_text = run.to_text()?;
    let acl_ledger = AppliedAclLedger::open(&identity_text)
        .context("opening AppContainer ACL ledger")?;

    // The identity has its own folder for these, which every sandbox can reach.
    ensure!(
        !command.private_dir.as_os_str().is_empty(),
        "a sandbox needs a private directory"
    );
    let private_dir = command.private_dir.clone();
    let local_state = private_dir.join("local");
    let roaming_state = private_dir.join("roaming");
    let temp_state = private_dir.join("temp");
    let sandbox_home = private_dir.join("home");
    // Windows points an AppContainer's `TEMP` here itself, whatever we set, and does not create it.
    let windows_temp = local_state
        .join("Packages")
        .join(command.app_container_name.as_os_str())
        .join("AC")
        .join("Temp");
    for path in [
        &local_state,
        &roaming_state,
        &temp_state,
        &windows_temp,
        &sandbox_home,
    ] {
        std::fs::create_dir_all(path).with_context(|| {
            format!("creating the sandbox's own directory {path:?}")
        })?;
    }

    command.read_write_paths.push(command.private_dir.clone());
    let shared = PathSet::from_paths(command.shared_read_only_paths.clone());
    let (path_set, path_rules) = command.take_paths()?;
    let real_home = std::env::home_dir();
    let home = real_home
        .clone()
        .filter(|home| path_set.can_write(home.clone()))
        .unwrap_or_else(|| sandbox_home.clone());

    command.extra_environment.extend([
        ("APPDATA".into(), roaming_state.into()),
        ("LOCALAPPDATA".into(), local_state.into()),
        ("HOME".into(), home.clone().into()),
        ("USERPROFILE".into(), home.clone().into()),
        ("HOMEDRIVE".into(), "".into()),
        ("HOMEPATH".into(), home.clone().into()),
        ("TEMP".into(), temp_state.clone().into()),
        ("TMP".into(), temp_state.into()),
    ]);
    // Such as `C:\Users`
    let users_folder = get_known_folder(&FOLDERID_UserProfiles)
        .context("finding the folder with all users")?;
    let users_folder = strip_verbatim_prefix(
        &users_folder
            .canonicalize()
            .with_context(|| format!("resolving {users_folder:?}"))?,
    );

    let environment = command.take_environment();

    let mut owned_capabilities: Vec<OwnedCapability> = Vec::new();

    if internet {
        owned_capabilities
            .push(OwnedCapability::new(WinCapabilityInternetClientSid)?);
        owned_capabilities
            .push(OwnedCapability::new(WinCapabilityInternetClientServerSid)?);
        owned_capabilities.push(OwnedCapability::new(
            WinCapabilityPrivateNetworkClientServerSid,
        )?);
    }

    let mut capabilities = owned_capabilities
        .iter_mut()
        .map(|cap| SID_AND_ATTRIBUTES {
            Sid: cap.as_psid(),
            Attributes: SE_GROUP_ENABLED as u32,
        })
        .collect::<Vec<_>>();

    capabilities.extend([&label, &run].map(|sid| SID_AND_ATTRIBUTES {
        Sid: sid.as_psid(),
        Attributes: SE_GROUP_ENABLED as u32,
    }));

    // Ideally we could just add the appcontainer's sid to winsta0 directly,
    // but for some reason this triggers a bug in chrome.
    // See https://github.com/Moulberry/PandoraLauncher/issues/415

    let desktop = Desktop::for_sandbox(&identity, &label)?;
    let clip_cursor = desktop.is_none().then(|| {
        let sid = Sid::of_capability(
            "modrinth.grantWinstaWriteAttributesCapability_ikU1gY09aHdb3PsX",
        )?;
        add_writeattributes_to_winsta(&sid.as_psid())?;
        anyhow::Ok(sid)
    });
    match &clip_cursor {
        None => {}
        Some(Ok(sid)) => capabilities.push(SID_AND_ATTRIBUTES {
            Sid: sid.as_psid(),
            Attributes: SE_GROUP_ENABLED as u32,
        }),
        Some(Err(err)) => {
            tracing::error!("Unable to set WINSTA_WRITEATTRIBUTES: {err:#}");
        }
    }

    for path in &command.ensure_dirs_exist {
        std::fs::create_dir_all(path)
            .with_context(|| anyhow!("creating directory {path:?}"))?;
    }

    if let Some(real_home) = &real_home
        && home == sandbox_home
    {
        for path in path_set.iter_both() {
            if let Err(err) =
                link_into_sandbox_home(path, real_home, &sandbox_home)
            {
                tracing::warn!(
                    "unable to link {path:?} into sandbox home: {err:#}"
                );
            }
        }
    }

    let mut parents_to_add: HashSet<std::path::PathBuf> = HashSet::default();
    for path in path_set.iter_both() {
        if let Some(parent) = path.parent() {
            parents_to_add.insert(parent.to_path_buf());
        }
    }

    let mut parents: HashSet<std::path::PathBuf> = HashSet::default();
    loop {
        let taken = std::mem::take(&mut parents_to_add);
        if taken.is_empty() {
            break;
        }
        for to_add in taken {
            if is_closed(&to_add, &users_folder)
                || path_set.can_read(to_add.clone())
            {
                continue;
            }
            let parent = to_add.parent().map(Path::to_path_buf);
            if parents.insert(to_add)
                && let Some(parent) = parent
            {
                parents_to_add.insert(parent);
            }
        }
    }

    // Held until the sandbox runs
    let mut locked_acl_ledger = acl_ledger
        .lock()
        .context("locking AppContainer ACL ledger")?;
    let keep_access = PathSet::from_paths(command.keep_access.clone());
    let mut kept_grant = |path: &PathBuf, permission| {
        if !keep_access.contains(path.clone()) || shared.contains(path.clone())
        {
            return Ok(None);
        }
        locked_acl_ledger
            .keep(&label_text, path, permission)
            .with_context(|| anyhow!("creating lasting grant for {path:?}"))
    };
    let mut kept_sids = Vec::new();

    // Read-only directories can contain a read-write, but not vice-versa. So we bind read then write
    let mut instance_grants = Vec::new();
    for path in path_set.iter_read_only() {
        if let Some(grant) = kept_grant(path, PermissionType::Read)? {
            kept_sids.push(Sid::parse(&grant.sid)?);
            instance_grants.push(grant);
            continue;
        }
        let sid = if shared.contains(path.clone()) {
            &identity_text
        } else {
            &label_text
        };
        instance_grants.extend(
            Grant::from_path(sid, path, PermissionType::Read)
                .with_context(|| anyhow!("creating read grant for {path:?}"))?,
        );
    }
    for path in path_set.iter_read_write() {
        if let Some(grant) = kept_grant(path, PermissionType::Write)? {
            kept_sids.push(Sid::parse(&grant.sid)?);
            instance_grants.push(grant);
            continue;
        }
        instance_grants.extend(
            Grant::from_path(&label_text, path, PermissionType::Write)
                .with_context(|| {
                    anyhow!("creating write grant for {path:?}")
                })?,
        );
    }
    for path in parents {
        instance_grants.extend(
            Grant::from_path(&identity_text, &path, PermissionType::Traverse)
                .with_context(|| {
                    anyhow!("creating traverse grant for {path:?}")
                })?
                // It could be a link to one
                .filter(|grant| {
                    !is_closed(Path::new(&grant.path), &users_folder)
                }),
        );
    }

    instance_grants.extend(
        registry_keys
            .iter()
            .filter_map(|key| Grant::from_registry_key(&identity_text, key)),
    );

    capabilities.extend(kept_sids.iter().map(|sid| SID_AND_ATTRIBUTES {
        Sid: sid.as_psid(),
        Attributes: SE_GROUP_ENABLED as u32,
    }));
    let mut security_capabilities = SECURITY_CAPABILITIES::default();
    security_capabilities.CapabilityCount = capabilities.len() as u32;
    security_capabilities.Capabilities = capabilities.as_mut_ptr();
    security_capabilities.AppContainerSid = identity.as_psid();

    let mut attribute_list = Vec::new();
    attribute_list.push(super::ProcThreadAttribute {
        attribute: PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
        value: &security_capabilities as *const SECURITY_CAPABILITIES
            as *const _,
        size: size_of::<SECURITY_CAPABILITIES>(),
    });

    let own_grants = instance_grants.clone();
    let must_reach: Vec<_> = command
        .must_reach
        .iter()
        .filter_map(|path| path.canonicalize().ok())
        .collect();
    let mut refused = Vec::new();
    let mut prepared = locked_acl_ledger
        .prepare(instance_grants)
        .context("preparing AppContainer ACL instance")?;
    let mut to_elevate = ElevatedChanges {
        identity: identity_text.clone(),
        apply: Vec::new(),
    };
    let mut not_revoked = Vec::new();
    let mut closed_folders = vec![users_folder.clone()];

    for grant in prepared.old_effective() {
        if grant.kind == GrantKind::Kept {
            continue;
        }
        // Giving less than before takes the old access from what is inside the folder too
        if prepared.desired_effective().iter().any(|desired| {
            desired.same_target(grant)
                && (desired.permission != PermissionType::Traverse
                    || grant.permission == PermissionType::Traverse)
        }) {
            continue;
        }
        // This has to be checked before revoking, since a failure could remove it
        // from the path but not from everything inside of it
        let was_listed = is_grant_listed(grant).unwrap_or(true);
        if let Err(err) = revoke_grant(grant)
            && was_listed
        {
            // An administrator is never asked to take something back. What one allowed is only for all
            // sandboxes together, and the next start would have to ask for it again
            tracing::warn!(
                "unable to revoke sandbox access from {:?}: {err:#}",
                grant.path
            );
            not_revoked.push(grant.clone());
        }
    }

    for grant in prepared.desired_effective() {
        let is_own = own_grants.iter().any(|own| own.same_target(grant));
        // Others that are running already have theirs, unless they are left with less now
        if !is_own && prepared.old_effective().contains(grant) {
            continue;
        }
        let path = PathBuf::from(&grant.path);
        let must_reach_it =
            must_reach.iter().any(|folder| path.starts_with(folder));
        if grant.kind == GrantKind::Kept {
            // The same label runs already, and could change the folder under our hands
            if prepared.is_given(grant) {
                continue;
            }
            let left = keep::give(grant, prepared.desired_effective())?;
            if must_reach_it {
                refused.extend(left);
            } else if left.contains(&strip_verbatim_prefix(&path)) {
                return Err(SandboxError::ElevationNeeded(
                    strip_verbatim_prefix(&path),
                )
                .into());
            } else if !left.is_empty() {
                tracing::warn!(
                    "the permissions of {left:?} can't be changed, so they stay as they are for sandboxes"
                );
            }
            continue;
        }
        if is_own
            && grant.kind == GrantKind::File
            && grant.permission != PermissionType::Traverse
            && must_reach_it
        {
            refused.extend(apply_grant_to_all(grant)?);
            continue;
        }
        let Err(err) = apply_grant(grant) else {
            continue;
        };
        if grant.kind == GrantKind::RegistryKey {
            tracing::warn!(
                "unable to grant sandbox access to registry key {path:?}: {err:#}"
            );
            continue;
        }
        // What only another running sandbox uses never stops this one, or asks for an administrator
        if !is_own {
            tracing::warn!(
                "unable to keep another sandbox's access to {path:?}: {err:#}"
            );
            continue;
        }
        if !is_access_denied(&err) {
            return Err(err).with_context(|| {
                format!("granting sandbox access to {path:?}")
            });
        }
        // Such as `D:\Games`, made by an installer. It stays closed, and the Java agent does without it
        if grant.permission == PermissionType::Traverse {
            if !is_already_granted(grant).unwrap_or(false) {
                info!("only an administrator could open up {path:?}");
                closed_folders.push(strip_verbatim_prefix(&path));
            }
            continue;
        }

        let mut grant = grant.clone();
        if grant.permission == PermissionType::Write
            && !can_access_ourselves(&path, grant.permission)
        {
            tracing::warn!(
                "unable to grant sandbox write access to {path:?}, since we can't write to it ourselves, falling back to read access"
            );
            grant.permission = PermissionType::Read;
        }
        if !can_access_ourselves(&path, grant.permission) {
            tracing::warn!(
                "unable to grant sandbox {:?} access to {path:?}, since we don't have access ourselves",
                grant.permission
            );
            continue;
        }
        // Otherwise the user would be prompted for every launch
        if is_already_granted(&grant).unwrap_or(false) {
            continue;
        }
        // One prompt is for all sandboxes. For a label, every new game could bring another one
        if grant.sid != identity_text {
            return Err(SandboxError::ElevationNeeded(strip_verbatim_prefix(
                &path,
            ))
            .into());
        }
        to_elevate.apply.push(grant);
    }

    if !refused.is_empty() {
        // A folder and one inside it can each have a grant, and then both name what is in there.
        refused.sort_unstable();
        refused.dedup();
        (
            command.read_only_paths,
            command.shared_read_only_paths,
            command.read_write_paths,
            command.rules,
            command.extra_environment,
        ) = asked;
        return Ok(Started::Refused(Box::new(command), refused));
    }

    let mut relay = None;
    let mut localhost = None;
    let mut secrets = None;
    ensure!(
        command.is_jvm || command.local_programs.programs.is_empty(),
        "only our Java agent can bring a sandbox to a local program"
    );
    if command.is_jvm {
        let mut relay_options = Vec::new();
        if !command.local_programs.programs.is_empty() {
            let (task, saved, options) =
                super::relay::start(&run_text, &command.local_programs)?;
            command
                .secret_options
                .push(saved.token_option("relay").into());
            relay = Some((task, saved));
            relay_options = options;
        }
        let blocked_file = command.blocked_file.take().filter(|file| {
            blocked::clear(file, |path| path_set.can_write(path))
                .inspect_err(|err| {
                    tracing::warn!("not keeping what is blocked: {err:#}");
                })
                .is_ok()
        });
        if this_computer || blocked_file.is_some() {
            let folder = &command.helper_dir;
            let started = localhost::check_folder(folder, |path| {
                path_set.can_write(path)
            })
            .and_then(|()| {
                localhost::start(
                    env.make_helper,
                    folder,
                    &run_text,
                    localhost::Rules::new(
                        this_computer,
                        &command.closed_programs,
                        blocked_file,
                    ),
                )
            });
            match started {
                Ok((helper, pipe, token)) => {
                    localhost = Some(helper);
                    relay_options.push(pipe);
                    command.secret_options.push(token.into());
                }
                // It only misses these connections.
                Err(err) => tracing::error!(
                    "a sandbox can't reach this computer: {err:#}"
                ),
            }
        }
        // The program can change this copy, but only for itself
        let agent = create_sandbox_agent(&private_dir)
            .context("writing the Java agent")?;
        let options = [
            (format!("{JAVA_AGENT_JVM_ARGUMENT}:"), agent.into()),
            (
                "-Dmodrinth.sandboxagent.closedfolders=".to_owned(),
                closed_folders
                    .iter()
                    .map(|folder| folder.as_os_str())
                    .collect::<Vec<_>>()
                    .join(OsStr::new("|")),
            ),
            ("-Duser.home=".to_owned(), home.clone().into_os_string()),
        ];
        command.args.splice(
            0..0,
            options
                .map(|(option, value)| {
                    let mut option = OsString::from(option);
                    option.push(value);
                    option
                })
                .into_iter()
                .chain(relay_options)
                .map(Into::into),
        );
        // Everything in this folder is open to this sandbox, and to no other one
        secrets = command
            .hide_secrets(&private_dir.join(command_line::FILE), |file| {
                Ok(std::fs::File::create_new(file)?)
            })
            .context("writing what Java starts with")?;
    }

    if let Some(grant) = to_elevate.apply.first() {
        if !command.may_elevate {
            return Err(SandboxError::ElevationNeeded(strip_verbatim_prefix(
                Path::new(&grant.path),
            ))
            .into());
        }
        elevate(env.make_helper, &to_elevate)?;
    }

    prepared
        .finalize_pruning(&not_revoked)
        .context("finalizing AppContainer ACL pruning")?;

    let job =
        Job::create(command.die_with_parent, command.memory_limit, &run_text)
            .context("creating the sandbox's job object")?;
    // Dropped when this returns: the sandbox runs then, or never will.
    let _keeper = (!command.die_with_parent
        && !command.helper_dir.as_os_str().is_empty())
    .then(|| {
        let folder = &command.helper_dir;
        localhost::check_folder(folder, |path| path_set.can_write(path))?;
        keeper::start(env.make_helper, folder, &run_text)
    })
    .transpose()
    .context("starting what lets the next launcher end the sandbox")?;
    let lock = ProcessLock::new(&label)?;
    let (pipes, child) = super::spawn(
        command.executable.clone().into(),
        std::mem::take(&mut command.args),
        environment,
        command.stdin,
        command.stdout,
        command.stderr,
        command.working_directory,
        job.clone(),
        &lock,
        env.null_device.clone(),
        desktop,
        attribute_list,
    )
    .context("spawning child")?;
    if command.die_with_parent {
        job.hold();
    }
    let acl_instance_id = prepared.id();
    let process = match child.process_identity().and_then(|process| {
        prepared.activate(process)?;
        Ok(process)
    }) {
        Ok(process) => process,
        Err(err) => {
            // Nothing would know that its folders are still in use
            child.terminate().context("stopping an untracked process")?;
            return Err(err).context("recording the sandbox's access");
        }
    };
    drop(prepared);
    if let Some(helper) = localhost
        && let Err(err) = helper.look_after(process)
    {
        tracing::error!("a sandbox can't reach this computer: {err:#}");
    }

    let (relay, saved_relay) = relay.unzip();
    let name = command.app_container_name.as_os_str().to_string_lossy();
    let leftovers: Vec<_> =
        secrets.map(SecretsFile::keep).into_iter().collect();
    let saved = SavedSandbox {
        path_set,
        path_rules,
        leftovers: leftovers.clone(),
        api: None,
        windows: SavedAppContainer {
            process,
            name: name.into_owned(),
            identity: identity_text,
            label: label_text,
            run: run_text,
            acl_instance_id,
            users_folder,
            relay: saved_relay,
        },
    };
    let handle = WindowsSandboxHandle::of(&saved);
    let helpers = Helpers {
        _drag_intercept: child
            .process()
            .and_then(|process| {
                intercept_drags(process, &saved.windows.name, &handle)
            })
            .unwrap_or_else(warn_of_no_drops),
        _relay: relay,
    };

    let mut child = crate::SandboxChild {
        stdin: pipes.stdin,
        stdout: pipes.stdout,
        stderr: pipes.stderr,
        on_finish: command.on_finish,
        leftovers,
        saved: (!command.die_with_parent).then_some(saved),
        handle: SandboxHandle::AppContainer(handle),
        imp: SandboxChild::AppContainer(AppContainerChild {
            _helpers: helpers,
            child,
        }),
    };

    for on_start in command.on_start {
        (on_start)(&mut child);
    }

    Ok(Started::Running(Box::new(child)))
}

/// Does what [`spawn`] left running in the program that started it.
pub(crate) fn resume(
    saved: &SavedSandbox,
    api: Option<SocketAddr>,
) -> Result<(SandboxHandle, Helpers)> {
    let SavedAppContainer {
        name, run, relay, ..
    } = &saved.windows;
    let running = saved.windows.open()?.context("the sandbox has ended")?;
    let handle = WindowsSandboxHandle::of(saved);
    let relay = match (relay, &saved.api, api) {
        (Some(relay), Some(known), Some(api)) => {
            Some(super::relay::resume(relay.clone(), run, known.port, api))
        }
        _ => None,
    };
    let helpers = Helpers {
        _drag_intercept: intercept_drags(running, name, &handle)
            .unwrap_or_else(warn_of_no_drops),
        _relay: relay,
    };
    Ok((SandboxHandle::AppContainer(handle), helpers))
}

/// No sandbox is ever let into these, not even when this program could: the top of a drive, and the
/// folder with all users. The Java agent finds real paths without them.
fn is_closed(path: &Path, users_folder: &Path) -> bool {
    path.parent().is_none()
        || paths_equal(
            &strip_verbatim_prefix(path).to_string_lossy(),
            &users_folder.to_string_lossy(),
        )
}

/// The label is given to the process as a capability, and to its folders.
pub(super) fn label_sid(command: &SandboxCommand) -> Result<Sid> {
    let label = command.label.as_os_str();
    ensure!(!label.is_empty(), "a sandbox needs a label");
    let mut name = command.app_container_name.as_os_str().to_owned();
    name.push(".sandbox.");
    name.push(label);
    Sid::of_capability(name)
}

/// See [`SandboxCommand::sid`].
pub(crate) fn sid(command: &SandboxCommand) -> Result<String> {
    label_sid(command)?.to_text()
}

/// The identities an administrator did not help since this program started. Asking again on every
/// start would only annoy.
static REFUSED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn elevate(make_helper: MakeHelper, changes: &ElevatedChanges) -> Result<()> {
    if REFUSED.lock().contains(&changes.identity) {
        return Err(SandboxError::ElevationRefused.into());
    }
    run_elevated(make_helper, changes).inspect_err(|_| {
        REFUSED.lock().insert(changes.identity.clone());
    })
}

fn run_elevated(
    make_helper: MakeHelper,
    changes: &ElevatedChanges,
) -> Result<()> {
    let changes = serde_json::to_string(changes)?;
    info!(changes, "spawning elevated helper command");
    let mut elevated = super::runas::spawn(make_helper, vec![changes.into()])
        .map_err(|err| {
        let is_no =
            err.downcast_ref::<windows::core::Error>()
                .is_some_and(|err| {
                    err.code() == HRESULT::from_win32(ERROR_CANCELLED.0)
                });
        if is_no {
            SandboxError::ElevationRefused.into()
        } else {
            err.context("spawning elevated helper command")
        }
    })?;
    let status = elevated
        .blocking_wait()
        .context("running elevated helper")?;
    info!("elevated helper command finished: {status}");
    ensure!(status.success(), "elevated helper failed with {status}");
    Ok(())
}

/// Nobody can drop a file on a hidden desktop.
fn intercept_drags(
    process: OwnedHandle,
    name: &str,
    sandbox: &WindowsSandboxHandle,
) -> Result<Option<DragInterceptHandle>> {
    if hidden_station()?.is_some() {
        return Ok(None);
    }
    DragInterceptHandle::start(process, name, sandbox.clone()).map(Some)
}

fn warn_of_no_drops(err: anyhow::Error) -> Option<DragInterceptHandle> {
    tracing::error!("unable to start drag intercept: {err:#}");
    None
}

/// The part of a [`SavedSandbox`] that only Windows has.
#[derive(Clone, Deserialize, Serialize)]
pub struct SavedAppContainer {
    process: ProcessIdentity,
    name: String,
    identity: String,
    label: String,
    run: String,
    acl_instance_id: Uuid,
    users_folder: PathBuf,
    relay: Option<SavedRelay>,
}

impl SavedAppContainer {
    pub(crate) fn end_all(&self) -> Result<()> {
        ensure!(!self.process.is_alive()?, "the sandbox still runs");
        // What closed itself to us is only in the job. The other way waits until they are gone, and
        // needs no job.
        let job = self.kill().map(|_| ());
        let ended =
            Sid::parse(&self.run).and_then(|run| super::lock::end_all(&run));
        if let Err(err) = job.and(ended) {
            tracing::warn!("unable to end what a sandbox started: {err:#}");
        }
        Ok(())
    }

    /// See [`SavedSandbox::kill`].
    pub(crate) fn kill(&self) -> Result<bool> {
        let Some(job) = Job::open(&self.run)? else {
            return Ok(false);
        };
        job.end()?;
        Ok(true)
    }

    #[cfg(all(test, feature = "os-sandbox"))]
    pub(super) fn job_name(&self) -> String {
        Job::name(&self.run)
    }

    pub(super) fn open(&self) -> Result<Option<OwnedHandle>> {
        self.process.open()
    }
}

/// What runs in this program for a sandbox. The sandbox runs on without it.
#[derive(Debug)]
pub struct Helpers {
    _drag_intercept: Option<DragInterceptHandle>,
    _relay: Option<tokio::task::JoinSet<()>>,
}

#[derive(Debug)]
pub(crate) struct AppContainerChild {
    _helpers: Helpers,
    child: WindowsChild,
}

#[async_trait]
impl SandboxChildOp for AppContainerChild {
    fn id(&self) -> Option<u32> {
        self.child.id()
    }

    fn try_wait(&mut self) -> Result<Option<SandboxExitStatus>> {
        self.child.try_wait()
    }

    async fn wait(&mut self) -> Result<SandboxExitStatus> {
        self.child.wait().await
    }

    async fn kill(&mut self) -> Result<()> {
        self.child.kill().await
    }
}

#[derive(Clone)]
pub struct WindowsSandboxHandle {
    path_set: Arc<Mutex<ReadWritePathSet>>,
    path_rules: Arc<PathRules>,
    identity: Arc<str>,
    label: Arc<str>,
    acl_instance_id: Uuid,
    users_folder: Arc<Path>,
    expose_lock: Arc<Mutex<()>>,
}

impl WindowsSandboxHandle {
    fn of(saved: &SavedSandbox) -> Self {
        let SavedAppContainer {
            identity,
            label,
            acl_instance_id,
            users_folder,
            ..
        } = saved.windows.clone();
        Self {
            path_set: Arc::new(Mutex::new(saved.path_set.clone())),
            path_rules: Arc::new(saved.path_rules.clone()),
            identity: identity.into(),
            label: label.into(),
            acl_instance_id,
            users_folder: users_folder.into(),
            expose_lock: Arc::new(Mutex::new(())),
        }
    }
}

impl std::fmt::Debug for WindowsSandboxHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WindowsSandboxHandle")
            .finish_non_exhaustive()
    }
}

impl SandboxHandleOp for WindowsSandboxHandle {
    fn expose_path(
        &self,
        path: &Path,
        permission: PathPermission,
    ) -> anyhow::Result<ExposedPath> {
        let is_accessible = |path: &Path, permission| match permission {
            PathPermission::ReadOnly => self.is_path_readable(path),
            PathPermission::ReadWrite => self.is_path_writable(path),
        };

        if is_accessible(path, permission) {
            return Ok(ExposedPath::Direct);
        }

        let permission =
            permission.min(self.path_rules.calculate_expose_permission(path)?);

        if permission == PathPermission::ReadWrite {
            // Try create an empty file if one doesn't exist yet
            // Save dialogs return paths which may not exist, creating
            // an empty file allows us to grant permission to that file
            // rather than the whole parent directory
            match OpenOptions::new().write(true).create_new(true).open(path) {
                Ok(_) => {}
                Err(err) if err.kind() == ErrorKind::AlreadyExists => {}
                Err(err) => {
                    return Err(err).with_context(|| {
                        format!("creating empty file {path:?}")
                    });
                }
            }
        }

        let original_path = path;
        let path = path
            .canonicalize()
            .with_context(|| format!("canonicalizing path {path:?}"))?;

        let simplified = strip_verbatim_prefix(&path);
        let exposed = if paths_equal(
            &simplified.to_string_lossy(),
            &strip_verbatim_prefix(original_path).to_string_lossy(),
        ) {
            ExposedPath::Direct
        } else {
            ExposedPath::Proxied(simplified)
        };

        // Grants on directories are inherited by everything inside them, so
        // granting a whole drive would be extremely slow and far too broad
        ensure!(
            path.parent().is_some(),
            "refusing to expose a drive root: {path:?}"
        );

        let _expose_guard = self.expose_lock.lock();

        if is_accessible(&path, permission) {
            return Ok(exposed);
        }

        let mut grants = vec![
            Grant::from_path(&self.label, &path, permission.into())?
                .ok_or_else(|| {
                    anyhow!("unable to canonicalize path: {path:?}")
                })?,
        ];
        let parents = path
            .ancestors()
            .skip(1)
            .take_while(|parent| !is_closed(parent, &self.users_folder));
        for parent_path in parents {
            grants.extend(Grant::from_path(
                &self.identity,
                parent_path,
                PermissionType::Traverse,
            )?);
        }

        let acl_ledger = AppliedAclLedger::open(&self.identity)
            .context("opening AppContainer ACL ledger")?;
        acl_ledger
            .add_grants(
                self.acl_instance_id,
                grants,
                |grant| {
                    let applied = apply_grant(grant);
                    // Such as a folder of an administrator. Only finding its real path needs that.
                    if grant.permission == PermissionType::Traverse
                        && applied.as_ref().is_err_and(is_access_denied)
                    {
                        return Ok(());
                    }
                    applied.with_context(|| {
                        format!(
                            "granting dynamic sandbox {:?} access to {:?}",
                            grant.permission, grant.path
                        )
                    })
                },
                revoke_grant,
            )
            .context("adding dynamic AppContainer ACL grants")?;

        let mut path_set = self.path_set.lock();
        match permission {
            PathPermission::ReadOnly => path_set.insert_readable(path),
            PathPermission::ReadWrite => path_set.insert_writable(path),
        };
        Ok(exposed)
    }

    fn is_path_readable(&self, path: &Path) -> bool {
        self.path_set.lock().can_read(path.to_path_buf())
    }

    fn is_path_writable(&self, path: &Path) -> bool {
        self.path_set.lock().can_write(path.to_path_buf())
    }

    fn is_path_blocked(&self, path: &Path) -> bool {
        self.path_rules.is_blocked(path)
    }
}

/// Some applications, including Java, don't support the verbatim prefix that
/// canonical paths have.
pub(super) fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let Some(path_str) = path.to_str() else {
        return path.to_owned();
    };
    if let Some(rest) = path_str.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = path_str.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_owned()
    }
}

struct OwnedCapability {
    sid_alloc: Vec<u8>,
}

impl OwnedCapability {
    pub fn new(known: WELL_KNOWN_SID_TYPE) -> Result<Self> {
        let mut size = 0;
        let result =
            unsafe { CreateWellKnownSid(known, None, None, &mut size) };
        if result
            != Err(windows::core::Error::from_hresult(HRESULT::from_win32(
                ERROR_INSUFFICIENT_BUFFER.0,
            )))
        {
            result?;
        }
        let mut sid_alloc = vec![0; size as usize];
        unsafe {
            CreateWellKnownSid(
                known,
                None,
                Some(PSID(sid_alloc.as_mut_ptr() as *mut _)),
                &mut size,
            )?
        };
        Ok(Self { sid_alloc })
    }

    pub fn as_psid(&mut self) -> PSID {
        PSID(self.sid_alloc.as_mut_ptr() as *mut _)
    }
}

pub(super) fn create_app_container(
    name: &OsStr,
    description: &OsStr,
) -> Result<Sid> {
    let wide_name = wide(name);
    let description = wide(description);
    let created = unsafe {
        CreateAppContainerProfile(
            PCWSTR(wide_name.as_ptr()),
            PCWSTR(wide_name.as_ptr()),
            PCWSTR(description.as_ptr()),
            None,
        )
    };
    match created {
        Err(err)
            if err.code() == HRESULT::from_win32(ERROR_ALREADY_EXISTS.0) =>
        {
            app_container_sid(name)
        }
        created => {
            let sid = created.context("creating the AppContainer identity")?;
            scopeguard::defer! {
                unsafe { FreeSid(sid) };
            }
            unsafe { Sid::copy_from(sid) }
        }
    }
}

/// The identity with this name, whether it exists yet or not.
fn app_container_sid(name: &OsStr) -> Result<Sid> {
    let name = wide(name);
    let sid = unsafe {
        DeriveAppContainerSidFromAppContainerName(PCWSTR(name.as_ptr()))
    }
    .context("finding the AppContainer identity")?;
    scopeguard::defer! {
        unsafe { FreeSid(sid) };
    }
    unsafe { Sid::copy_from(sid) }
}

pub(super) fn is_access_denied(err: &anyhow::Error) -> bool {
    err.downcast_ref::<std::io::Error>().is_some_and(|err| {
        err.kind() == ErrorKind::PermissionDenied
            || err.raw_os_error().unwrap_or(0)
                == HRESULT::from_win32(ERROR_ACCESS_DENIED.0).0
    }) || err
        .downcast_ref::<windows::core::Error>()
        .is_some_and(|err| {
            err.code() == HRESULT::from_win32(ERROR_ACCESS_DENIED.0)
        })
}

fn add_writeattributes_to_winsta(app_container: &PSID) -> Result<()> {
    let winsta = unsafe {
        OpenWindowStationW(
            windows::core::w!("winsta0"),
            false,
            (READ_CONTROL | WRITE_DAC).0,
        )
    }?;
    // Allows use of ClipCursor / SetCursorPos / etc.
    grant_on_window_object(
        HANDLE(winsta.0),
        app_container,
        WINSTA_WRITEATTRIBUTES as u32,
    )
}

/// Adds these rights on a window station or a desktop to the ones that are there.
pub(super) fn grant_on_window_object(
    object: HANDLE,
    to: &PSID,
    rights: u32,
) -> Result<()> {
    let mut old_acl = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let err = unsafe {
        GetSecurityInfo(
            object,
            SE_WINDOW_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_acl),
            None,
            Some(&mut descriptor),
        )
    };
    // What `old_acl` points into
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(descriptor.0))) };
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    let mut ea = EXPLICIT_ACCESS_W::default();
    ea.grfAccessMode = GRANT_ACCESS;
    ea.grfAccessPermissions = rights;
    ea.grfInheritance = NO_INHERITANCE;
    ea.Trustee.MultipleTrusteeOperation = NO_MULTIPLE_TRUSTEE;
    ea.Trustee.pMultipleTrustee = std::ptr::null_mut();
    ea.Trustee.ptstrName = windows::core::PWSTR(to.0 as *mut u16);
    ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    ea.Trustee.TrusteeType = TRUSTEE_IS_GROUP;

    let mut new_acl = std::ptr::null_mut();
    let err =
        unsafe { SetEntriesInAclW(Some(&[ea]), Some(old_acl), &mut new_acl) };
    if new_acl.is_null() {
        return Err(Error::new(ErrorKind::Other, "new acl was null").into());
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(new_acl as *mut _))) };
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    match acl_eq(old_acl, new_acl) {
        Ok(true) => return Ok(()),
        Ok(false) => {}
        Err(err) => {
            tracing::error!(
                "Error comparing ACL of a window station or desktop, updating acl anyways: {err}"
            );
        }
    }

    let err = unsafe {
        SetSecurityInfo(
            object,
            SE_WINDOW_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(new_acl),
            None,
        )
    };
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    Ok(())
}

pub(super) fn access_rights(permission: PermissionType) -> u32 {
    const TRAVERSE: u32 = FILE_GENERIC_READ.0 | FILE_TRAVERSE.0;
    const READ: u32 = TRAVERSE | FILE_GENERIC_EXECUTE.0;
    const WRITE: u32 = READ | FILE_GENERIC_WRITE.0 | DELETE.0;

    match permission {
        PermissionType::Traverse => TRAVERSE,
        PermissionType::Read => READ,
        PermissionType::Write => WRITE,
    }
}

/// Prevents elevation from giving the sandbox access to something that the user
/// can't normally access.
fn can_access_ourselves(path: &Path, permission: PermissionType) -> bool {
    let result = OpenOptions::new()
        .access_mode(access_rights(permission))
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path);
    // Other errors, such as the file being in use, aren't related to permissions
    !result.is_err_and(|err| err.kind() == ErrorKind::PermissionDenied)
}

struct Ace {
    ace_type: u32,
    flags: u32,
    mask: u32,
}

/// Finds the entries for a SID in an ACL, inherited ones too.
fn find_aces(
    sid: &Sid,
    path: &Path,
    object_type: SE_OBJECT_TYPE,
) -> Result<Vec<Ace>> {
    let encoded_path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut acl = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            object_type,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&raw mut acl),
            None,
            &raw mut descriptor,
        )
        .ok()?;
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(descriptor.0))) };
    }
    let Some(acl_ref) = (unsafe { acl.as_ref() }) else {
        return Ok(Vec::new());
    };

    let mut aces = Vec::new();
    for index in 0..acl_ref.AceCount {
        let mut ace = std::ptr::null_mut();
        unsafe { GetAce(acl, u32::from(index), &raw mut ace)? };
        let header = unsafe { ace.cast::<ACE_HEADER>().read() };
        let ace_type = u32::from(header.AceType);
        let flags = u32::from(header.AceFlags);

        let (ace_sid, mask) = match ace_type {
            ACCESS_ALLOWED_ACE_TYPE => {
                let ace = ace.cast::<ACCESS_ALLOWED_ACE>();
                unsafe { (&raw mut (*ace).SidStart, (*ace).Mask) }
            }
            ACCESS_DENIED_ACE_TYPE => {
                let ace = ace.cast::<ACCESS_DENIED_ACE>();
                unsafe { (&raw mut (*ace).SidStart, (*ace).Mask) }
            }
            _ => continue,
        };
        if unsafe { EqualSid(PSID(ace_sid.cast()), sid.as_psid()) }.is_ok() {
            aces.push(Ace {
                ace_type,
                flags,
                mask,
            });
        }
    }
    Ok(aces)
}

/// The group of every AppContainer. Windows gives it read access to its own folders and to
/// `Program Files`.
const ALL_APPLICATION_PACKAGES: &str = "S-1-15-2-1";

/// Checks for an entry that exactly matches what [`set_acl`] would add, or for one that lets every
/// AppContainer read.
pub(super) fn is_already_granted(grant: &Grant) -> Result<bool> {
    let path = Path::new(&grant.path);
    let mut aces = find_aces(&Sid::parse(&grant.sid)?, path, SE_FILE_OBJECT)?;
    aces.retain(|ace| ace.flags & INHERITED_ACE.0 == 0);

    // Windows removes the inheritance flags from files
    let expected_flags =
        if grant.permission == PermissionType::Traverse || !path.is_dir() {
            0
        } else {
            (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE).0
        };
    let expected_mask = access_rights(grant.permission);

    if !aces.is_empty() {
        return Ok(aces.iter().all(|ace| {
            ace.ace_type == ACCESS_ALLOWED_ACE_TYPE
                && ace.flags == expected_flags
                && ace.mask == expected_mask
        }));
    }
    if grant.permission == PermissionType::Write {
        return Ok(false);
    }
    let everyone = find_aces(
        &Sid::parse(ALL_APPLICATION_PACKAGES)?,
        path,
        SE_FILE_OBJECT,
    )?;
    // Often two entries: one for the folder, and one in generic rights for what is inside
    let allows = |ace: &Ace| {
        let mut mask = ace.mask;
        for (generic, rights) in [
            (GENERIC_READ, FILE_GENERIC_READ),
            (GENERIC_EXECUTE, FILE_GENERIC_EXECUTE),
        ] {
            if mask & generic.0 != 0 {
                mask |= rights.0;
            }
        }
        ace.ace_type == ACCESS_ALLOWED_ACE_TYPE
            && mask & expected_mask == expected_mask
    };
    Ok(everyone
        .iter()
        .any(|ace| ace.flags & INHERIT_ONLY_ACE.0 == 0 && allows(ace))
        && (expected_flags == 0
            || everyone.iter().any(|ace| {
                ace.flags & expected_flags == expected_flags && allows(ace)
            })))
}

/// With `refused`, that gets everything inside `path` that did not take it. Otherwise nobody hears.
fn set_acl(
    app_container: &PSID,
    path: &Path,
    perms: PermissionType,
    refused: Option<&mut Vec<PathBuf>>,
) -> Result<()> {
    let encoded_path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut old_acl = std::ptr::null_mut();
    let mut old_descriptor = PSECURITY_DESCRIPTOR::default();
    let err = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_acl),
            None,
            &mut old_descriptor,
        )
    };
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(old_descriptor.0))) };
    }

    let mut ea = EXPLICIT_ACCESS_W::default();
    ea.grfAccessMode = SET_ACCESS;
    ea.grfAccessPermissions = access_rights(perms);
    ea.grfInheritance = if matches!(perms, PermissionType::Traverse) {
        NO_INHERITANCE
    } else {
        OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    };
    ea.Trustee.MultipleTrusteeOperation = NO_MULTIPLE_TRUSTEE;
    ea.Trustee.pMultipleTrustee = std::ptr::null_mut();
    ea.Trustee.ptstrName = windows::core::PWSTR(app_container.0 as *mut u16);
    ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    ea.Trustee.TrusteeType = TRUSTEE_IS_GROUP;

    let mut new_acl = std::ptr::null_mut();
    let err =
        unsafe { SetEntriesInAclW(Some(&[ea]), Some(old_acl), &mut new_acl) };
    if new_acl.is_null() {
        return Err(Error::new(ErrorKind::Other, "new acl was null").into());
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(new_acl as *mut _))) };
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    if ea.grfInheritance == NO_INHERITANCE {
        // Only compare ACLs if inheritance is disabled.
        // Sometimes children don't properly inherit the ACLs,
        // so we need to be sure to apply them even if the parent is correct
        match acl_eq(old_acl, new_acl) {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(err) => {
                tracing::error!(
                    "Error comparing ACL for {path:?}, updating acl anyways: {err}"
                );
            }
        }
    }

    let err = if ea.grfInheritance == NO_INHERITANCE {
        set_dacl_without_children(&encoded_path, new_acl, old_descriptor)?;
        ERROR_SUCCESS
    } else if let Some(refused) = refused {
        refused.extend(super::tree::set_dacl(&encoded_path, new_acl)?);
        ERROR_SUCCESS
    } else {
        unsafe {
            SetNamedSecurityInfoW(
                PCWSTR(encoded_path.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(new_acl),
                None,
            )
        }
    };

    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    Ok(())
}

/// We use SetFileSecurityW (obsolete) instead of SetNamedSecurityInfoW (recommended)
/// because SetFileSecurityW doesn't automatically propagate changes to children.
/// Ideally SetNamedSecurityInfoW would realize that the changes don't affect the
/// children, but it's not smart enough.
/// This is necessary because propagating to all children of C:\ (for example) is extremely slow
fn set_dacl_without_children(
    encoded_path: &[u16],
    new_acl: *const ACL,
    old_descriptor: PSECURITY_DESCRIPTOR,
) -> Result<()> {
    let mut security_buf = vec![0; 64]; // 64 is SECURITY_DESCRIPTOR_MIN_LENGTH

    unsafe {
        InitializeSecurityDescriptor(
            PSECURITY_DESCRIPTOR(security_buf.as_mut_ptr() as *mut _),
            SECURITY_DESCRIPTOR_REVISION,
        )?;
    }

    unsafe {
        SetSecurityDescriptorDacl(
            PSECURITY_DESCRIPTOR(security_buf.as_mut_ptr() as *mut _),
            true,
            Some(new_acl),
            false,
        )?;
    }

    // SetFileSecurityW clears these flags unless they're requested. Without
    // SE_DACL_AUTO_INHERITED, anything created in the directory won't inherit
    // from its new parent after being moved. Without SE_DACL_PROTECTED, the
    // directory can inherit from its parent even if the user disabled that
    let mut old_control = 0;
    let mut revision = 0;
    unsafe {
        GetSecurityDescriptorControl(
            old_descriptor,
            &mut old_control,
            &mut revision,
        )?;
    }
    let preserved = SE_DACL_AUTO_INHERITED | SE_DACL_PROTECTED;
    let mut flags = SECURITY_DESCRIPTOR_CONTROL(old_control) & preserved;
    if flags.contains(SE_DACL_AUTO_INHERITED) {
        flags |= SE_DACL_AUTO_INHERIT_REQ;
    }
    unsafe {
        SetSecurityDescriptorControl(
            PSECURITY_DESCRIPTOR(security_buf.as_mut_ptr() as *mut _),
            preserved | SE_DACL_AUTO_INHERIT_REQ,
            flags,
        )?;
    }

    unsafe {
        SetFileSecurityW(
            PCWSTR(encoded_path.as_ptr()),
            DACL_SECURITY_INFORMATION,
            PSECURITY_DESCRIPTOR(security_buf.as_mut_ptr() as *mut _),
        )
    }
    .ok()?;
    Ok(())
}

fn set_registry_acl(app_container: &PSID, path: &Path) -> Result<()> {
    let encoded_path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut old_acl = std::ptr::null_mut();
    let mut old_descriptor = PSECURITY_DESCRIPTOR::default();
    unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            SE_REGISTRY_KEY,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&raw mut old_acl),
            None,
            &raw mut old_descriptor,
        )
        .ok()?;
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(old_descriptor.0))) };
    }

    let access = EXPLICIT_ACCESS_W {
        grfAccessPermissions: KEY_READ.0,
        grfAccessMode: SET_ACCESS,
        grfInheritance: NO_INHERITANCE,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: std::ptr::null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_GROUP,
            ptstrName: PWSTR(app_container.0.cast()),
        },
    };
    let mut new_acl = std::ptr::null_mut();
    unsafe {
        SetEntriesInAclW(Some(&[access]), Some(old_acl), &raw mut new_acl)
            .ok()?;
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(new_acl.cast()))) };
    }

    if acl_eq(old_acl, new_acl)? {
        return Ok(());
    }
    unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            SE_REGISTRY_KEY,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(new_acl),
            None,
        )
        .ok()?;
    }
    Ok(())
}

pub(super) fn apply_grant(grant: &Grant) -> Result<()> {
    let sid = Sid::parse(&grant.sid)?;
    let path = Path::new(&grant.path);
    match grant.kind {
        GrantKind::File | GrantKind::Kept => {
            set_acl(&sid.as_psid(), path, grant.permission, None)
        }
        GrantKind::RegistryKey => set_registry_acl(&sid.as_psid(), path),
    }
}

/// As [`apply_grant`] for a file or folder, and returns what of it did not take the access.
fn apply_grant_to_all(grant: &Grant) -> Result<Vec<PathBuf>> {
    let sid = Sid::parse(&grant.sid)?;
    let path = Path::new(&grant.path);
    let mut refused = Vec::new();
    match set_acl(&sid.as_psid(), path, grant.permission, Some(&mut refused)) {
        Err(err) if is_access_denied(&err) => {
            refused.push(strip_verbatim_prefix(path));
        }
        result => {
            result.with_context(|| {
                format!("granting sandbox access to {path:?}")
            })?;
        }
    }
    Ok(refused)
}

pub(super) fn revoke_grant(grant: &Grant) -> Result<()> {
    remove_from_acl(
        &Sid::parse(&grant.sid)?.as_psid(),
        Path::new(&grant.path),
        object_type(grant.kind),
        grant.permission != PermissionType::Traverse,
    )
}

/// Whether there's anything for [`revoke_grant`] to remove from the path itself.
pub(super) fn is_grant_listed(grant: &Grant) -> Result<bool> {
    let aces = find_aces(
        &Sid::parse(&grant.sid)?,
        Path::new(&grant.path),
        object_type(grant.kind),
    )?;
    Ok(aces.iter().any(|ace| ace.flags & INHERITED_ACE.0 == 0))
}

fn object_type(kind: GrantKind) -> SE_OBJECT_TYPE {
    match kind {
        GrantKind::File | GrantKind::Kept => SE_FILE_OBJECT,
        GrantKind::RegistryKey => SE_REGISTRY_KEY,
    }
}

fn remove_from_acl(
    app_container: &PSID,
    path: &Path,
    object_type: SE_OBJECT_TYPE,
    is_inherited: bool,
) -> Result<()> {
    let encoded_path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut old_acl = std::ptr::null_mut();
    let mut old_descriptor = PSECURITY_DESCRIPTOR::default();
    let err = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            object_type,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_acl),
            None,
            &mut old_descriptor,
        )
    };
    if err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND {
        return Ok(());
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(old_descriptor.0))) };
    }

    let mut access = EXPLICIT_ACCESS_W::default();
    access.grfAccessMode = REVOKE_ACCESS;
    access.Trustee.MultipleTrusteeOperation = NO_MULTIPLE_TRUSTEE;
    access.Trustee.pMultipleTrustee = std::ptr::null_mut();
    access.Trustee.ptstrName = PWSTR(app_container.0 as *mut u16);
    access.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    access.Trustee.TrusteeType = TRUSTEE_IS_GROUP;

    let mut new_acl = std::ptr::null_mut();
    let err = unsafe {
        SetEntriesInAclW(Some(&[access]), Some(old_acl), &mut new_acl)
    };
    if new_acl.is_null() {
        return Err(Error::new(ErrorKind::Other, "new acl was null").into());
    }
    scopeguard::defer! {
        unsafe { LocalFree(Some(windows::Win32::Foundation::HLOCAL(new_acl.cast()))) };
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }

    if !is_inherited {
        return set_dacl_without_children(
            &encoded_path,
            new_acl,
            old_descriptor,
        );
    }

    let err = unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(encoded_path.as_ptr()),
            object_type,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(new_acl),
            None,
        )
    };
    if err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND {
        return Ok(());
    }
    if err != ERROR_SUCCESS {
        return Err(windows::core::Error::from_hresult(HRESULT::from_win32(
            err.0,
        ))
        .into());
    }
    Ok(())
}

fn acl_eq(first: *const ACL, second: *const ACL) -> Result<bool> {
    if first.is_null() && second.is_null() {
        return Ok(true);
    }
    let first = unsafe { first.as_ref() };
    let Some(first) = first else {
        return Ok(false);
    };
    let second = unsafe { second.as_ref() };
    let Some(second) = second else {
        return Ok(false);
    };
    if first.AceCount != second.AceCount {
        return Ok(false);
    }

    for i in 0..first.AceCount {
        let mut first_ace_ptr = std::ptr::null_mut();
        let mut second_ace_ptr = std::ptr::null_mut();
        unsafe { GetAce(first, i as u32, &mut first_ace_ptr)? };
        unsafe { GetAce(second, i as u32, &mut second_ace_ptr)? };

        if first_ace_ptr.is_null() && second_ace_ptr.is_null() {
            continue;
        }
        let first_ace_header =
            unsafe { first_ace_ptr.cast::<ACE_HEADER>().as_ref() };
        let Some(first_ace_header) = first_ace_header else {
            return Ok(false);
        };
        let second_ace_header =
            unsafe { second_ace_ptr.cast::<ACE_HEADER>().as_ref() };
        let Some(second_ace_header) = second_ace_header else {
            return Ok(false);
        };

        if first_ace_header != second_ace_header {
            return Ok(false);
        }

        let first_data = unsafe {
            std::slice::from_raw_parts(
                first_ace_ptr.cast::<u8>(),
                first_ace_header.AceSize as usize,
            )
        };
        let second_data = unsafe {
            std::slice::from_raw_parts(
                second_ace_ptr.cast::<u8>(),
                second_ace_header.AceSize as usize,
            )
        };

        if first_data != second_data {
            return Ok(false);
        }
    }

    Ok(true)
}

/// What the helper does as an administrator, handed to it as JSON. Only for all sandboxes of one
/// identity together, and never to write.
#[derive(Debug, Deserialize, Serialize)]
struct ElevatedChanges {
    identity: String,
    /// Reading files that are the same for all, such as a Java that belongs to an administrator.
    apply: Vec<Grant>,
}

/// Whether it is the SID of one AppContainer. `S-1-15-2-1` and `-2` are groups of all of them.
fn is_app_container(sid: &str) -> bool {
    sid.strip_prefix("S-1-15-2-")
        .is_some_and(|rest| rest.split('-').count() == 7)
}

pub fn run_helper(
    args: impl IntoIterator<Item = OsString>,
) -> anyhow::Result<bool> {
    let args = args.into_iter().collect::<Vec<_>>();
    if localhost::is_for_us(&args) {
        // A program that calls this from its async `main` has a runtime on this thread already.
        return std::thread::spawn(localhost::run_helper)
            .join()
            .map_err(|_| anyhow::anyhow!("the helper stopped by a bug"))?
            .map(|()| true);
    }
    if let [helper, run] = args.as_slice()
        && helper == keeper::HELPER
    {
        let run = run.to_str().context("reading which job to keep")?;
        return keeper::run(run).map(|()| true);
    }
    let [changes] = args.as_slice() else {
        bail!("invalid arguments");
    };
    let changes: ElevatedChanges =
        serde_json::from_slice(changes.as_encoded_bytes())
            .context("reading the changes to make")?;
    // An administrator's yes is for one sandbox and nobody else.
    ensure!(
        is_app_container(&changes.identity),
        "{} is not a sandbox",
        changes.identity
    );
    for grant in &changes.apply {
        ensure!(
            grant.sid == changes.identity
                && grant.kind == GrantKind::File
                && grant.permission == PermissionType::Read,
            "an administrator can't be asked for {grant:?}"
        );
    }

    let mut tried = 0;
    let applied = changes
        .apply
        .iter()
        .inspect(|_| tried += 1)
        .try_for_each(apply_grant);
    if let Err(err) = applied {
        // Only an administrator can take these back, which nobody is asked for later
        for grant in &changes.apply[..tried] {
            _ = revoke_grant(grant);
        }
        return Err(err);
    }
    Ok(true)
}
