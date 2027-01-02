//! Handles tracking which file paths we've given the sandbox access to, in a
//! per-identity [`AppliedAclLedger`].
//!
//! Every sandbox runs as one AppContainer identity and carries a label of its own (a capability).
//! A folder of one game or server is given to its label, so another one, which has the same
//! identity and a different label, can't open it. Only what every sandbox may see is given to the
//! identity: shared read-only files, and listing the folders above a granted one.
//!
//! For each identity, we have a registry key at
//! `HKCU\Software\MinecraftSandbox\<SID>`, under the name `Grant`. When we give
//! the sandbox permission to access a specific path, we add it to the ACL, and
//! record it in the ledger; when we want to reset the sandbox's file access,
//! we can read the ledger to see what access we previously gave it, and revoke
//! those.
//!
//! The reason we need a ledger is because Windows doesn't let us list all files
//! which we've allowed to an AppContainer via ACL. Instead, it works the other
//! way around, where individual files/directories list what AppContainers are
//! allowed to read/write/traverse them. It would be impractical to scan every
//! single file on the disk to see if our container can access it, so instead we
//! keep track of it ourselves.
//!
//! We record grants in the ledger before adding them to the ACL, and revoke
//! grants from the ACL before removing them from the ledger. This means that:
//! - all ACL grants **must** be in the ledger
//! - all grants in the ledger **may** also exist in the ACL
//!
//! The first one is the important part, since we need to ensure that we can
//! always clean up ACL entries after ourselves; and addition/removal of a
//! grant or ACL entry is idempotent, so it's OK to remove or add a path that's
//! already removed/added.
//!
//! While reading/writing the ledger, we take a global Windows mutex keyed to
//! that container, to make sure that reads/writes won't conflict with another
//! process trying to read/write to the same ledger.
//!
//! When we spawn an instance, we keep track of what permissions it has in the
//! ledger, and key those grants by the instance we've just made[^1]. We
//! also prune the ledger - find any entries keyed by a process which is now
//! dead, and remove it. This lets up clean up the grants list automatically.
//!
//! ACL grants are per label or identity, **not** per process. So all processes with the
//! same label share the same access. If you spawn a new process,
//! and it has less permissions than a process that we spawned before, then we
//! wouldn't want that old process to suddenly stop working since it can no
//! longer access some files; to solve this, the real ACL that we apply is the
//! *union* of all grants of all instances. Since instances get cleaned up
//! later, revoking a grant still works.
//!
//! A [`GrantKind::Kept`] is the exception: it stays in the ACL when its instances are gone. Its SID
//! is in the ledger next to the instances, and [`super::keep`] says why it can stay.
//!
//! [^1]: When we're preparing to spawn an instance, we give the ledger entry a
//! UUID; after we've actually spawned the process, *then* we put the PID and
//! process creation time into the ledger (both of these let us uniquely
//! identify the process, since Windows can reuse PIDs).

use std::collections::{BTreeMap, HashSet};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::{ffi::OsStr, os::windows::ffi::OsStrExt};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use windows::{
    Win32::{
        Foundation::{
            E_ACCESSDENIED, E_INVALIDARG, FILETIME, HANDLE, WAIT_ABANDONED,
            WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        System::Threading::{
            CreateMutexW, GetCurrentProcess, GetCurrentProcessId,
            GetProcessTimes, INFINITE, OpenProcess, PROCESS_ACCESS_RIGHTS,
            PROCESS_QUERY_LIMITED_INFORMATION, ReleaseMutex,
            WaitForSingleObject,
        },
    },
    core::PCWSTR,
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use crate::path_access::PathPermission;

use super::appcontainer::{
    apply_grant, is_access_denied, is_grant_listed, revoke_grant,
    strip_verbatim_prefix,
};
use super::keep::FolderId;
use super::sid::Sid;

const REGISTRY_BASE: &str = r"Software\MinecraftSandbox";
const GRANT_VALUE: &str = "Grant";
const SYNCHRONIZE_PROCESS: PROCESS_ACCESS_RIGHTS =
    PROCESS_ACCESS_RIGHTS(0x00100000);

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionType {
    /// Allows access through the named directory without inheriting the grant
    /// to any of its children.
    Traverse,
    Read,
    Write,
}

impl From<PathPermission> for PermissionType {
    fn from(permission: PathPermission) -> Self {
        match permission {
            PathPermission::ReadOnly => Self::Read,
            PathPermission::ReadWrite => Self::Write,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrantKind {
    File,
    /// A file or folder whose ACL entries stay: see [`super::keep`].
    Kept,
    RegistryKey,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Grant {
    /// Who may use the path: a label, or the identity that every sandbox shares.
    pub sid: String,
    pub kind: GrantKind,
    pub path: String,
    pub permission: PermissionType,
}

impl Grant {
    /// Grants read access to a key inside of `HKEY_CURRENT_USER`, if it exists.
    pub fn from_registry_key(sid: &str, key: &str) -> Option<Self> {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(key).ok()?;
        Some(Self {
            sid: sid.to_owned(),
            kind: GrantKind::RegistryKey,
            path: format!(r"CURRENT_USER\{key}"),
            permission: PermissionType::Read,
        })
    }

    pub fn from_path(
        sid: &str,
        path: &Path,
        permission: PermissionType,
    ) -> Result<Option<Self>> {
        let Ok(path) = path.canonicalize() else {
            return Ok(None);
        };
        let path = path.to_str().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("ACL path is not valid Unicode: {path:?}"),
            )
        })?;
        Ok(Some(Self {
            sid: sid.to_owned(),
            kind: GrantKind::File,
            path: path.to_owned(),
            permission,
        }))
    }

    /// Whether both are about the same path and the same SID, whatever they permit.
    pub fn same_target(&self, other: &Self) -> bool {
        self.target() == other.target()
    }

    fn target(&self) -> (String, String) {
        (self.sid.clone(), path_key(&self.path))
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct ProcessIdentity {
    pid: u32,
    creation_time: u64,
}

#[derive(Debug, Default, Deserialize, Serialize)]
struct RegistryState {
    #[serde(default)]
    instances: Vec<Instance>,
    #[serde(default)]
    kept: Vec<KeptFolder>,
}

/// A folder that a label is given each time under the same SID, which nothing else is.
#[derive(Debug, Deserialize, Serialize)]
struct KeptFolder {
    label: String,
    path: String,
    id: FolderId,
    sid: String,
}

impl KeptFolder {
    /// Whether the path still leads to it.
    fn is_there(&self) -> bool {
        match FolderId::of(Path::new(&self.path)) {
            Ok(id) => id == self.id,
            Err(err) => err.kind() != io::ErrorKind::NotFound,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct Instance {
    #[serde(with = "uuid_string")]
    id: Uuid,
    #[serde(flatten)]
    state: InstanceState,
    grants: Vec<Grant>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum InstanceState {
    Pending {
        process: ProcessIdentity,
    },
    Running {
        process: ProcessIdentity,
    },
    /// It did not start, and some of its grants could not be taken back.
    Failed,
}

impl InstanceState {
    fn is_alive(&self) -> Result<bool> {
        match self {
            Self::Pending { process } | Self::Running { process } => {
                process.is_alive()
            }
            Self::Failed => Ok(false),
        }
    }
}

pub struct AppliedAclLedger {
    key: RegKey,
    mutex_name: Vec<u16>,
}

impl AppliedAclLedger {
    /// Takes the SID of the identity.
    pub fn open(sid: &str) -> Result<Self> {
        let key_path = format!(r"{REGISTRY_BASE}\{sid}");
        let (key, _) =
            RegKey::predef(HKEY_CURRENT_USER).create_subkey(key_path)?;
        // Another person on this PC has the same identity, but a ledger of their own
        let user = Sid::of_current_user()?.to_text()?;
        let mutex_name = OsStr::new(&format!(
            r"Global\MinecraftSandboxAclLedger-{user}-{sid}"
        ))
        .encode_wide()
        .chain([0])
        .collect();
        Ok(Self { key, mutex_name })
    }

    /// Locks the global Windows mutex, allowing safe access to the sandbox ACL
    /// ledger.
    pub fn lock(&self) -> Result<LockedAclLedger<'_>> {
        let mutex = LedgerMutexGuard::acquire(&self.mutex_name)?;
        LockedAclLedger::open(&self.key, mutex)
    }

    /// Records `grants` for an instance, and calls `apply` for each grant whose
    /// ACL entry needs to be added or upgraded.
    ///
    /// If this fails, grants which weren't applied are removed again. Otherwise
    /// they would be treated as if they were applied, and the next instance to
    /// be spawned would apply them, possibly using the elevated helper.
    ///
    /// `revoke` is called to clean up a grant which may be partially applied.
    pub fn add_grants(
        &self,
        instance_id: Uuid,
        grants: Vec<Grant>,
        apply: impl Fn(&Grant) -> Result<()>,
        revoke: impl Fn(&Grant) -> Result<()>,
    ) -> Result<()> {
        let mut ledger = self.lock()?;
        let old_effective = effective_union(&ledger.state, |_| true);
        let old_grants = ledger.instance_mut(instance_id)?.grants.clone();
        ledger.instance_mut(instance_id)?.grants =
            normalize_grants(old_grants.iter().chain(&grants));

        let find_old = |grant: &Grant| {
            old_effective.iter().find(|old| old.same_target(grant))
        };
        let mut pending = effective_union(&ledger.state, |_| true);
        pending.retain(|grant| {
            find_old(grant).is_none_or(|old| {
                permission_strength(grant.permission)
                    > permission_strength(old.permission)
            })
        });
        ledger.persist()?;

        for (index, grant) in pending.iter().enumerate() {
            let Err(err) = apply(grant) else {
                continue;
            };

            let mut applied = &pending[..index];
            // Traverse isn't inherited, so it can't be partially applied
            if grant.permission != PermissionType::Traverse {
                // Revoke first in order to ensure any partially applied permissions
                // are cleaned up before applying the old grant
                let reverted = revoke(grant)
                    .and_then(|_| find_old(grant).map_or(Ok(()), &apply));
                if let Err(revert_err) = reverted
                    && !is_access_denied(&revert_err)
                {
                    tracing::error!(
                        path = grant.path,
                        "unable to revert failed ACL grant: {revert_err:#}"
                    );
                    applied = &pending[..=index];
                }
            }

            ledger.instance_mut(instance_id)?.grants =
                normalize_grants(old_grants.iter().chain(applied));
            ledger.persist()?;
            return Err(err);
        }
        Ok(())
    }
}

pub struct LockedAclLedger<'a> {
    key: &'a RegKey,
    state: RegistryState,
    _mutex: LedgerMutexGuard,
}

impl<'a> LockedAclLedger<'a> {
    fn open(key: &'a RegKey, mutex: LedgerMutexGuard) -> Result<Self> {
        let state: String = match key.get_value(GRANT_VALUE) {
            Ok(state) => state,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    key,
                    state: RegistryState::default(),
                    _mutex: mutex,
                });
            }
            Err(error) => return Err(error.into()),
        };
        let state = serde_json::from_str(&state).map_err(|error| {
            io::Error::new(io::ErrorKind::InvalidData, error)
        })?;
        Ok(Self {
            key,
            state,
            _mutex: mutex,
        })
    }

    fn instance_mut(&mut self, id: Uuid) -> Result<&mut Instance> {
        Ok(self
            .state
            .instances
            .iter_mut()
            .find(|instance| instance.id == id)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::NotFound,
                    "ACL instance not found",
                )
            })?)
    }

    /// The grant of a folder that stays given to `label`. Everything else loses what it had in there.
    /// `None` when there is nothing, or when it is on a drive that can't tell folders apart.
    pub fn keep(
        &mut self,
        label: &str,
        path: &Path,
        permission: PermissionType,
    ) -> Result<Option<Grant>> {
        let Some(mut grant) = Grant::from_path(label, path, permission)? else {
            return Ok(None);
        };
        let id = match FolderId::of(Path::new(&grant.path)) {
            Ok(id) => id,
            Err(err) => {
                tracing::warn!(
                    "a sandbox can't keep its access to {path:?}: {err}"
                );
                return Ok(None);
            }
        };
        grant.kind = GrantKind::Kept;
        let known = self.state.kept.iter().find(|kept| {
            kept.label == label
                && kept.id == id
                && paths_equal(&kept.path, &grant.path)
        });
        if let Some(known) = known {
            grant.sid = known.sid.clone();
            return Ok(Some(grant));
        }
        let name = format!("sandbox.kept.{}", Uuid::now_v7());
        grant.sid = Sid::of_capability(name)?.to_text()?;
        self.state.kept.retain(|kept| {
            let is_replaced = paths_equal(&kept.path, &grant.path)
                || kept.label != label && is_in(&kept.path, &grant.path);
            !is_replaced && kept.is_there()
        });
        self.state.kept.push(KeptFolder {
            label: label.to_owned(),
            path: grant.path.clone(),
            id,
            sid: grant.sid.clone(),
        });
        Ok(Some(grant))
    }

    /// Lets no sandbox have what was kept for this folder, or for one inside it, again.
    pub fn forget(&mut self, folder: &Path) -> Result<()> {
        self.state.kept.retain(|kept| !is_in(&kept.path, folder));
        self.persist()
    }

    /// The folder above this one that a sandbox keeps, if there is one.
    pub fn kept_above(&self, folder: &Path) -> Option<&Path> {
        self.state
            .kept
            .iter()
            .find(|kept| {
                is_in(folder, &kept.path)
                    && !is_in(&kept.path, folder)
                    && kept.is_there()
            })
            .map(|kept| Path::new(&kept.path))
    }

    /// What the sandboxes that run now were given.
    pub fn in_use(&self) -> Vec<Grant> {
        effective_union(&self.state, |instance| {
            instance.state.is_alive().unwrap_or(true)
        })
    }

    /// Removes stale instances, and prepares the ledger to add a new instance.
    pub fn prepare(
        mut self,
        grants: Vec<Grant>,
    ) -> Result<PreparedInstance<'a>> {
        let process = ProcessIdentity::current()?;
        let grants = normalize_grants(grants.iter());
        let old_effective = effective_union(&self.state, |_| true);
        let mut dead_instances = HashSet::new();
        for instance in &self.state.instances {
            match instance.state.is_alive() {
                Ok(true) => {}
                Ok(false) => {
                    dead_instances.insert(instance.id);
                }
                Err(error) => {
                    tracing::warn!(
                        instance = %instance.id,
                        "unable to determine whether ACL instance is alive, keeping its grants: {error:#}"
                    );
                }
            }
        }
        let id = Uuid::now_v7();
        self.state.instances.push(Instance {
            id,
            state: InstanceState::Pending { process },
            grants,
        });
        let desired_effective = effective_union(&self.state, |instance| {
            !dead_instances.contains(&instance.id)
        });
        self.persist()?;
        Ok(PreparedInstance {
            ledger: self,
            id,
            dead_instances,
            old_effective,
            desired_effective,
            is_active: false,
        })
    }

    fn persist(&self) -> Result<()> {
        let state = serde_json::to_string(&self.state).map_err(|error| {
            io::Error::new(io::ErrorKind::InvalidData, error)
        })?;
        self.key.set_value(GRANT_VALUE, &state)?;
        Ok(())
    }
}

pub struct PreparedInstance<'a> {
    ledger: LockedAclLedger<'a>,
    id: Uuid,
    dead_instances: HashSet<Uuid>,
    old_effective: Vec<Grant>,
    desired_effective: Vec<Grant>,
    is_active: bool,
}

impl PreparedInstance<'_> {
    pub fn id(&self) -> Uuid {
        self.id
    }

    pub fn old_effective(&self) -> &[Grant] {
        &self.old_effective
    }

    pub fn desired_effective(&self) -> &[Grant] {
        &self.desired_effective
    }

    /// Whether another sandbox that runs was already given the same.
    pub fn is_given(&self, grant: &Grant) -> bool {
        effective_union(&self.ledger.state, |instance| {
            instance.id != self.id
                && !self.dead_instances.contains(&instance.id)
        })
        .contains(grant)
    }

    /// Removes the grants of stale instances, except for `not_revoked`, which are kept
    /// so that the next instance to be spawned tries to revoke them again.
    pub fn finalize_pruning(&mut self, not_revoked: &[Grant]) -> Result<()> {
        self.ledger.state.instances.retain_mut(|instance| {
            if !self.dead_instances.contains(&instance.id) {
                return true;
            }
            instance.grants.retain(|grant| {
                not_revoked.iter().any(|other| other.same_target(grant))
            });
            !instance.grants.is_empty()
        });
        self.dead_instances.clear();
        self.ledger.persist()
    }

    pub fn activate(&mut self, process: ProcessIdentity) -> Result<()> {
        let instance = self.ledger.instance_mut(self.id)?;
        instance.state = InstanceState::Running { process };
        self.ledger.persist()?;
        self.is_active = true;
        Ok(())
    }

    /// Takes back what this instance was given and no running one also has. What can't be taken back
    /// stays in the ledger for the next start.
    fn abandon(&mut self) -> Result<()> {
        let kept = effective_union(&self.ledger.state, |instance| {
            instance.id != self.id
                && !self.dead_instances.contains(&instance.id)
        });
        let id = self.id;
        let instance = self.ledger.instance_mut(id)?;
        instance.state = InstanceState::Failed;
        instance.grants.retain(|grant| {
            if grant.kind == GrantKind::Kept {
                return false;
            }
            let other = kept.iter().find(|other| other.same_target(grant));
            if other.is_some_and(|other| {
                permission_strength(other.permission)
                    >= permission_strength(grant.permission)
            }) {
                return false;
            }
            let was_listed = is_grant_listed(grant).unwrap_or(true);
            let is_left = revoke_grant(grant).is_err() && was_listed;
            if let Some(other) = other
                && let Err(err) = apply_grant(other)
            {
                tracing::error!(
                    "unable to keep another sandbox's access to {:?}: {err:#}",
                    other.path
                );
            }
            is_left
        });
        self.ledger.state.instances.retain(|instance| {
            instance.id != id || !instance.grants.is_empty()
        });
        self.ledger.persist()
    }
}

impl Drop for PreparedInstance<'_> {
    fn drop(&mut self) {
        if !self.is_active
            && let Err(err) = self.abandon()
        {
            tracing::error!(
                "unable to take back the access of a sandbox that did not start: {err:#}"
            );
        }
    }
}

impl ProcessIdentity {
    fn current() -> Result<Self> {
        Self::from_handle(unsafe { GetCurrentProcessId() }, unsafe {
            GetCurrentProcess()
        })
    }

    pub(super) fn from_handle(pid: u32, handle: HANDLE) -> Result<Self> {
        Ok(Self {
            pid,
            creation_time: process_creation_time(handle)?,
        })
    }

    /// Also of one that closed itself to us, as everything in a sandbox can.
    pub(super) fn is_alive(self) -> Result<bool> {
        let running = copal_run::Process::running(self.pid)?;
        let ours = format!("{} {}", self.pid, self.creation_time);
        Ok(running.is_some_and(|process| process.to_text() == ours))
    }

    /// `None` when it has ended or closed itself to us. Windows gives its id to no other process while
    /// this is open.
    pub(super) fn open(self) -> Result<Option<OwnedHandle>> {
        let handle = match unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE_PROCESS,
                false,
                self.pid,
            )
        } {
            Ok(handle) => handle,
            Err(error) if error.code() == E_INVALIDARG => return Ok(None),
            // Or an unrelated process has the PID by now
            Err(error) if error.code() == E_ACCESSDENIED => return Ok(None),
            Err(error) => {
                return Err(io::Error::other(error.to_string()).into());
            }
        };
        let process = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        if process_creation_time(handle)? != self.creation_time {
            return Ok(None);
        }
        match unsafe { WaitForSingleObject(handle, 0) } {
            WAIT_TIMEOUT => Ok(Some(process)),
            WAIT_OBJECT_0 => Ok(None),
            WAIT_FAILED => Err(io::Error::last_os_error().into()),
            wait => Err(io::Error::other(format!(
                "unexpected process wait result: {wait:?}"
            ))
            .into()),
        }
    }
}

fn process_creation_time(handle: HANDLE) -> Result<u64> {
    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetProcessTimes(
            handle,
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        )?;
    }
    Ok((u64::from(creation.dwHighDateTime) << 32)
        | u64::from(creation.dwLowDateTime))
}

fn effective_union<'a>(
    state: &'a RegistryState,
    include_instance: impl Fn(&Instance) -> bool,
) -> Vec<Grant> {
    normalize_grants(
        state
            .instances
            .iter()
            .filter(|instance| include_instance(instance))
            .flat_map(|instance| instance.grants.iter()),
    )
}

pub fn paths_equal(first: &str, second: &str) -> bool {
    path_key(first) == path_key(second)
}

/// Whether it is the folder or something inside it.
fn is_in(path: impl AsRef<Path>, folder: impl AsRef<Path>) -> bool {
    let key =
        |path: &Path| path_key(&strip_verbatim_prefix(path).to_string_lossy());
    Path::new(&key(path.as_ref())).starts_with(key(folder.as_ref()))
}

fn path_key(path: &str) -> String {
    path.to_lowercase()
}

fn normalize_grants<'a>(
    grants: impl IntoIterator<Item = &'a Grant>,
) -> Vec<Grant> {
    let mut normalized = BTreeMap::<(String, String), Grant>::new();
    for grant in grants {
        let key = grant.target();
        match normalized.get_mut(&key) {
            Some(existing)
                if permission_strength(grant.permission)
                    > permission_strength(existing.permission) =>
            {
                existing.permission = grant.permission;
            }
            Some(_) => {}
            None => {
                normalized.insert(key, grant.clone());
            }
        }
    }
    normalized.into_values().collect()
}

fn permission_strength(permission: PermissionType) -> u8 {
    match permission {
        PermissionType::Traverse => 0,
        PermissionType::Read => 1,
        PermissionType::Write => 2,
    }
}

struct LedgerMutexGuard {
    handle: OwnedHandle,
}

impl LedgerMutexGuard {
    fn acquire(name: &[u16]) -> Result<Self> {
        let handle =
            unsafe { CreateMutexW(None, false, PCWSTR(name.as_ptr())) }?;
        let handle = super::to_owned_handle(handle)
            .map_err(|error| io::Error::other(error.to_string()))?;
        let wait = unsafe {
            WaitForSingleObject(HANDLE(handle.as_raw_handle()), INFINITE)
        };
        if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
            if wait == WAIT_FAILED {
                return Err(io::Error::last_os_error().into());
            }
            return Err(io::Error::other(format!(
                "unexpected mutex wait result: {wait:?}"
            ))
            .into());
        }
        Ok(Self { handle })
    }
}

impl Drop for LedgerMutexGuard {
    fn drop(&mut self) {
        let _ = unsafe { ReleaseMutex(HANDLE(self.handle.as_raw_handle())) };
    }
}

mod uuid_string {
    use serde::{Deserialize, Deserializer, Serializer};
    use uuid::Uuid;

    pub fn serialize<S>(
        uuid: &Uuid,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&uuid.to_string())
    }

    pub fn deserialize<'de, D>(
        deserializer: D,
    ) -> std::result::Result<Uuid, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Uuid::parse_str(&value).map_err(serde::de::Error::custom)
    }
}
