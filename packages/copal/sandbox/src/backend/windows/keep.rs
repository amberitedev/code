//! Access that stays on a folder after its sandbox has ended. The next start then only reads the
//! permissions of what is in there, which is about five times faster than changing them all.
//!
//! What is left behind may never help another sandbox. So such a folder is not given to its label, but
//! to a random SID that the ledger keeps for this label and this very folder. A process gets that SID
//! only for the folders it is started with. Once the ledger forgets it, no process ever has it again,
//! and it opens nothing, wherever it still is. It forgets it when the folder is gone from its path, is
//! given to another label, or is taken back. Until then it also opens a copy that was made with its
//! permissions, and what was moved out of the folder.
//!
//! The other way around, each start takes away what other sandboxes could do in the folder, such as
//! with a file that was moved here from theirs.

use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, HANDLE},
        Security::{
            ACL_REVISION, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION,
            GetKernelObjectSecurity, INHERITED_ACE, OBJECT_INHERIT_ACE,
            PSECURITY_DESCRIPTOR, SE_DACL_AUTO_INHERIT_REQ,
            SE_DACL_AUTO_INHERITED, SE_DACL_PRESENT, SE_DACL_PROTECTED,
            SE_SELF_RELATIVE, SetKernelObjectSecurity,
        },
        Storage::FileSystem::{
            FILE_ALL_ACCESS, FILE_ATTRIBUTE_DIRECTORY,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_ID_INFO, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES,
            FileIdInfo, GetFileInformationByHandleEx,
            GetFinalPathNameByHandleW, READ_CONTROL, WRITE_DAC,
        },
        System::SystemServices::{
            ACCESS_ALLOWED_ACE_TYPE, ACCESS_ALLOWED_CALLBACK_ACE_TYPE,
            ACCESS_DENIED_ACE_TYPE, ACCESS_DENIED_CALLBACK_ACE_TYPE,
            SECURITY_DESCRIPTOR_REVISION,
        },
    },
    core::HRESULT,
};

use super::{
    acl::{AppliedAclLedger, Grant, GrantKind, PermissionType},
    appcontainer::{
        access_rights, apply_grant, is_access_denied, is_grant_listed,
        strip_verbatim_prefix,
    },
    sid::Sid,
};

/// Tells a folder from another one that takes its place later.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct FolderId {
    volume: u64,
    file: [u8; 16],
}

impl FolderId {
    pub fn of(path: &Path) -> io::Result<Self> {
        let file = open(path, FILE_READ_ATTRIBUTES.0)?;
        let mut id = FILE_ID_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FileIdInfo,
                (&raw mut id).cast(),
                size_of::<FILE_ID_INFO>() as u32,
            )?;
        }
        Ok(Self {
            volume: id.VolumeSerialNumber,
            file: id.FileId.Identifier,
        })
    }
}

/// Gives the sandbox what is missing in the folder, and takes from others what they are not in `in_use`
/// with. Returns what did not let itself be changed. Nobody else may be changing the folder.
pub(super) fn give(grant: &Grant, in_use: &[Grant]) -> Result<Vec<PathBuf>> {
    let key = Key {
        sid: Sid::parse(&grant.sid)?,
        mask: access_rights(grant.permission),
    };
    let path = Path::new(&grant.path);
    // Windows is several times faster at giving it to everything. What it leaves out is found below.
    // Without a list it would make one that locks everyone else out.
    let has_list = open(path, READ_CONTROL.0).is_ok_and(|file| {
        Descriptor::read(&file).is_ok_and(|it| it.has_list())
    });
    if has_list && !is_grant_listed(grant).unwrap_or(true) {
        _ = apply_grant(grant);
    }
    sweep(path, Some(key), in_use)
}

/// See [`crate::SandboxEnv::take_back_access`].
pub(super) fn take_back(identity: &str, folder: &Path) -> Result<()> {
    let folder = match folder.canonicalize() {
        Ok(folder) => folder,
        // Its permissions are gone with it. It could also be on a drive that comes back.
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return AppliedAclLedger::open(identity)?
                .lock()?
                .forget(&std::path::absolute(folder)?);
        }
        Err(err) => {
            return Err(err).with_context(|| format!("resolving {folder:?}"));
        }
    };
    let ledger = AppliedAclLedger::open(identity)?;
    let mut ledger = ledger.lock()?;
    if let Some(above) = ledger.kept_above(&folder) {
        bail!("{folder:?} belongs to {above:?}, which a sandbox keeps");
    }
    let is_used = ledger.in_use().iter().any(|grant| {
        let path = Path::new(&grant.path);
        grant.kind != GrantKind::RegistryKey
            && grant.permission != PermissionType::Traverse
            && (path.starts_with(&folder) || folder.starts_with(path))
    });
    ensure!(!is_used, "a sandbox that is running uses {folder:?}");
    // From here on nothing can use what is left, also if this program ends right now.
    ledger.forget(&folder)?;
    let left = sweep(&folder, None, &[])?;
    ensure!(left.is_empty(), "unable to take access back from {left:?}");
    Ok(())
}

struct Key {
    sid: Sid,
    mask: u32,
}

struct Sweep {
    root: PathBuf,
    key: Option<Key>,
    in_use: Vec<(Sid, PermissionType, PathBuf)>,
    refused: Vec<PathBuf>,
}

/// What everything in a folder gets from it: a SID, and what it may do.
type Inherited = (Vec<u8>, u32);

/// A folder to look in, with the access of other sandboxes that what is in it gets.
type Folder = (PathBuf, Vec<Inherited>);

fn sweep(
    root: &Path,
    key: Option<Key>,
    in_use: &[Grant],
) -> Result<Vec<PathBuf>> {
    let in_use = in_use
        .iter()
        .filter(|grant| grant.kind != GrantKind::RegistryKey)
        .map(|grant| {
            let sid = Sid::parse(&grant.sid)?;
            Ok((sid, grant.permission, PathBuf::from(&grant.path)))
        })
        .collect::<Result<_>>()?;
    let mut sweep = Sweep {
        root: root.to_owned(),
        key,
        in_use,
        refused: Vec::new(),
    };
    let above = root
        .parent()
        .and_then(|parent| {
            Descriptor::read(&open(parent, READ_CONTROL.0).ok()?).ok()
        })
        .map(|parent| parent.inheritable(None))
        .unwrap_or_default();

    let metadata = root
        .symlink_metadata()
        .with_context(|| format!("looking at {root:?}"))?;
    let mut folders = Vec::new();
    sweep.visit(root.to_owned(), &metadata, None, &above, &mut folders)?;
    while let Some((folder, above)) = folders.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(err) => {
                sweep.skip(&folder, &err.into());
                continue;
            }
        };
        for entry in entries {
            let entry = entry.with_context(|| format!("listing {folder:?}"))?;
            // Windows told both with the name, so nothing is opened for it.
            let metadata = entry.metadata()?;
            sweep.visit(
                entry.path(),
                &metadata,
                Some(&folder),
                &above,
                &mut folders,
            )?;
        }
    }
    Ok(sweep.refused)
}

impl Sweep {
    fn visit(
        &mut self,
        path: PathBuf,
        metadata: &fs::Metadata,
        parent: Option<&Path>,
        above: &[Inherited],
        folders: &mut Vec<Folder>,
    ) -> Result<()> {
        let place = Place {
            path: &path,
            // A link to a folder is one too. It gets access itself, what it leads to does not.
            is_folder: metadata.file_attributes() & FILE_ATTRIBUTE_DIRECTORY.0
                != 0,
            is_root: parent.is_none(),
            above,
        };
        match self.correct(&place) {
            Ok(below) if metadata.is_dir() => folders.push((path, below)),
            Ok(_) => {}
            Err(err) if parent.is_none() && !is_access_denied(&err) => {
                return Err(err)
                    .with_context(|| format!("changing who may use {path:?}"));
            }
            Err(err) => self.skip(&path, &err),
        }
        Ok(())
    }

    /// Notes one that can't be changed, and goes on. A sandbox can make a folder that nobody can look
    /// in, and that may not stop its next start with an error that doesn't name it.
    fn skip(&mut self, path: &Path, err: &anyhow::Error) {
        let is_gone = err
            .downcast_ref::<io::Error>()
            .is_some_and(|err| err.kind() == io::ErrorKind::NotFound);
        if is_gone {
            return;
        }
        if !is_access_denied(err) {
            tracing::warn!("unable to change who may use {path:?}: {err:#}");
        }
        self.refused.push(strip_verbatim_prefix(path));
    }

    /// Returns the access of other sandboxes that what is in it gets.
    fn correct(&self, place: &Place<'_>) -> Result<Vec<Inherited>> {
        let mut now = Descriptor::read(&open(place.path, READ_CONTROL.0)?)?;
        if self.corrected(place, &now)?.is_some() {
            // Only now, because changing it takes a right that a file may not give us.
            let file = open(place.path, (READ_CONTROL | WRITE_DAC).0)?;
            now = Descriptor::read(&file)?;
            if let Some(corrected) = self.corrected(place, &now)? {
                // Something that a sandbox left running can put a link in place of a folder on the way
                // here. What is open stays the same file from now on.
                if !final_path(&file)?.starts_with(&self.root) {
                    return Err(io::Error::from(io::ErrorKind::NotFound).into());
                }
                corrected.write(&file)?;
                now = corrected;
            }
        }
        Ok(if place.is_folder {
            now.inheritable(self.key.as_ref())
        } else {
            Vec::new()
        })
    }

    /// `None` when it is right already. Only entries of sandboxes change, so whoever else could use
    /// it still can.
    fn corrected(
        &self,
        place: &Place<'_>,
        now: &Descriptor,
    ) -> Result<Option<Descriptor>> {
        let inherit = if place.is_folder {
            (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE).0 as u8
        } else {
            0
        };
        let (everyone, added);
        let entries = match (now.entries(), &self.key) {
            (Some(entries), _) => entries,
            (None, None) => return Ok(None),
            // Without a list everyone may do everything. One with only the sandbox would lock them out.
            (None, Some(_)) => {
                let sid = Sid::parse("S-1-1-0")?;
                everyone = allow(&sid, FILE_ALL_ACCESS.0, inherit);
                vec![Ace(&everyone)]
            }
        };

        let count = entries.len();
        let mut has_key = false;
        let mut kept = Vec::with_capacity(count + 1);
        for ace in entries {
            let Some(sid) = ace.sid() else {
                kept.push(ace);
                continue;
            };
            if let Some(key) = &self.key
                && sid == key.sid.as_bytes()
            {
                let is_right = u32::from(ace.kind()) == ACCESS_ALLOWED_ACE_TYPE
                    && ace.mask() == key.mask
                    && ace.flags() & !(INHERITED_ACE.0 as u8) == inherit;
                if is_right && !has_key {
                    has_key = true;
                    kept.push(ace);
                }
            } else if !is_sandbox(sid)
                || !ace.allows()
                || self.may_stay(place, &ace, sid)
            {
                kept.push(ace);
            }
        }

        let is_right = kept.len() == count
            && now.has_list()
            && (has_key || self.key.is_none());
        if is_right {
            return Ok(None);
        }
        if let Some(key) = &self.key
            && !has_key
        {
            // As Windows does it, so that its own tools go on with it: what belongs to the file itself
            // is before what it inherits, and what denies before what allows.
            if place.is_root || now.control() & SE_DACL_PROTECTED.0 != 0 {
                added = allow(&key.sid, key.mask, inherit);
                let at = kept
                    .iter()
                    .take_while(|ace| !ace.allows() && !ace.is_inherited())
                    .count();
                kept.insert(at, Ace(&added));
            } else {
                let flags = inherit | INHERITED_ACE.0 as u8;
                added = allow(&key.sid, key.mask, flags);
                kept.push(Ace(&added));
            }
        }
        now.with(&kept).map(Some)
    }

    /// Whether another sandbox has this from a folder above, or runs with it now.
    fn may_stay(&self, place: &Place<'_>, ace: &Ace<'_>, sid: &[u8]) -> bool {
        // Not every file says that it inherited something
        place
            .above
            .iter()
            .any(|(above, mask)| above == sid && ace.mask() & !mask == 0)
            || self.in_use.iter().any(|(user, permission, path)| {
                user.as_bytes() == sid
                    && if *permission == PermissionType::Traverse {
                        place.path == path
                    } else {
                        place.path.starts_with(path)
                    }
            })
    }
}

struct Place<'a> {
    path: &'a Path,
    is_folder: bool,
    is_root: bool,
    above: &'a [Inherited],
}

/// Where an open file is, in the form that [`Path::canonicalize`] gives.
fn final_path(file: &File) -> Result<PathBuf> {
    let mut path = vec![0; 1024];
    loop {
        let length = unsafe {
            GetFinalPathNameByHandleW(
                HANDLE(file.as_raw_handle()),
                &mut path,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        if length == 0 {
            return Err(io::Error::last_os_error().into());
        }
        if let Some(path) = path.get(..length) {
            return Ok(OsString::from_wide(path).into());
        }
        path.resize(length, 0);
    }
}

/// Doesn't follow a link that is at the path itself. One above it is followed.
fn open(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .custom_flags(
            (FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0,
        )
        .open(path)
}

/// Whether it is one AppContainer, one capability, or a group of either.
fn is_sandbox(sid: &[u8]) -> bool {
    // Its version, how many numbers follow, and who gives them out: Windows, for sandboxes.
    matches!(sid, [1, 2..=15, 0, 0, 0, 0, 0, 15, 2 | 3, 0, 0, 0, ..])
}

fn allow(sid: &Sid, mask: u32, flags: u8) -> Vec<u8> {
    let sid = sid.as_bytes();
    // A SID is at most 68 bytes.
    let length = (8 + sid.len()) as u16;
    let mut ace = vec![ACCESS_ALLOWED_ACE_TYPE as u8, flags];
    ace.extend(length.to_le_bytes());
    ace.extend(mask.to_le_bytes());
    ace.extend(sid);
    ace
}

/// One entry of a list, as Windows has it in memory: `ACCESS_ALLOWED_ACE`.
#[derive(Clone, Copy)]
struct Ace<'a>(&'a [u8]);

impl<'a> Ace<'a> {
    fn kind(&self) -> u8 {
        self.0[0]
    }

    fn flags(&self) -> u8 {
        self.0[1]
    }

    fn is_inherited(&self) -> bool {
        self.flags() & INHERITED_ACE.0 as u8 != 0
    }

    fn allows(&self) -> bool {
        matches!(
            u32::from(self.kind()),
            ACCESS_ALLOWED_ACE_TYPE | ACCESS_ALLOWED_CALLBACK_ACE_TYPE
        )
    }

    fn mask(&self) -> u32 {
        number(self.0, 4)
    }

    /// `None` for the kinds that files don't have.
    fn sid(&self) -> Option<&'a [u8]> {
        let has_sid = matches!(
            u32::from(self.kind()),
            ACCESS_ALLOWED_ACE_TYPE
                | ACCESS_ALLOWED_CALLBACK_ACE_TYPE
                | ACCESS_DENIED_ACE_TYPE
                | ACCESS_DENIED_CALLBACK_ACE_TYPE
        );
        let sid = self.0.get(8..).filter(|_| has_sid)?;
        sid.get(..8 + 4 * usize::from(*sid.get(1)?))
    }
}

/// Who may use a file, in the form that Windows gives and takes: `SECURITY_DESCRIPTOR_RELATIVE`, and
/// the `ACL` that it points at.
struct Descriptor {
    /// Numbers of 4 bytes, because Windows wants it aligned like one.
    memory: Vec<u32>,
}

impl Descriptor {
    const HEADER: usize = 20;
    const LIST_HEADER: usize = 8;

    fn read(file: &File) -> Result<Self> {
        let mut memory = vec![0_u32; 256];
        loop {
            let size = size_of_val(memory.as_slice()) as u32;
            let mut needed = 0;
            let read = unsafe {
                GetKernelObjectSecurity(
                    HANDLE(file.as_raw_handle()),
                    DACL_SECURITY_INFORMATION.0,
                    Some(PSECURITY_DESCRIPTOR(memory.as_mut_ptr().cast())),
                    size,
                    &mut needed,
                )
            };
            match read {
                Err(err)
                    if err.code()
                        == HRESULT::from_win32(ERROR_INSUFFICIENT_BUFFER.0)
                        && needed > size =>
                {
                    memory.resize((needed as usize).div_ceil(4), 0);
                }
                read => {
                    read?;
                    return Ok(Self { memory });
                }
            }
        }
    }

    fn write(&self, file: &File) -> Result<()> {
        unsafe {
            SetKernelObjectSecurity(
                HANDLE(file.as_raw_handle()),
                DACL_SECURITY_INFORMATION,
                PSECURITY_DESCRIPTOR(self.memory.as_ptr().cast_mut().cast()),
            )?;
        }
        Ok(())
    }

    fn bytes(&self) -> &[u8] {
        // SAFETY: the same memory, and every byte of a number is a byte.
        unsafe {
            std::slice::from_raw_parts(
                self.memory.as_ptr().cast(),
                size_of_val(self.memory.as_slice()),
            )
        }
    }

    fn control(&self) -> u16 {
        half(self.bytes(), 2)
    }

    fn list(&self) -> Option<&[u8]> {
        let at = number(self.bytes(), 16) as usize;
        (self.control() & SE_DACL_PRESENT.0 != 0 && at != 0)
            .then(|| &self.bytes()[at..])
    }

    fn has_list(&self) -> bool {
        self.list().is_some()
    }

    fn entries(&self) -> Option<Vec<Ace<'_>>> {
        let list = self.list()?;
        let mut rest = &list[Self::LIST_HEADER..];
        Some(
            (0..half(list, 4))
                .map(|_| {
                    let (ace, after) =
                        rest.split_at(usize::from(half(rest, 2)));
                    rest = after;
                    Ace(ace)
                })
                .collect(),
        )
    }

    /// The access of other sandboxes that what is in this folder gets.
    fn inheritable(&self, own: Option<&Key>) -> Vec<Inherited> {
        let inherit = (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE).0 as u8;
        self.entries()
            .unwrap_or_default()
            .iter()
            .filter(|ace| ace.allows() && ace.flags() & inherit != 0)
            .filter_map(|ace| Some((ace.sid()?, ace.mask())))
            .filter(|(sid, _)| {
                is_sandbox(sid)
                    && own.is_none_or(|own| own.sid.as_bytes() != *sid)
            })
            .map(|(sid, mask)| (sid.to_vec(), mask))
            .collect()
    }

    /// The same with these entries instead.
    fn with(&self, entries: &[Ace<'_>]) -> Result<Self> {
        let length = Self::LIST_HEADER
            + entries.iter().map(|ace| ace.0.len()).sum::<usize>();
        let length = u16::try_from(length)
            .context("more permissions than a file can have")?;
        // Windows drops the first two unless it is asked for them again. Without them the file would
        // inherit from a folder that it should not, or no longer from the one it is moved to.
        let mut control =
            self.control() & (SE_DACL_AUTO_INHERITED | SE_DACL_PROTECTED).0;
        if control & SE_DACL_AUTO_INHERITED.0 != 0 {
            control |= SE_DACL_AUTO_INHERIT_REQ.0;
        }
        control |= (SE_DACL_PRESENT | SE_SELF_RELATIVE).0;
        let revision = self.list().map_or(ACL_REVISION.0 as u8, |list| list[0]);

        let mut bytes = vec![SECURITY_DESCRIPTOR_REVISION as u8, 0];
        bytes.extend(control.to_le_bytes());
        // No owner, group or list of what to log. Those stay as they are.
        bytes.extend([0; 12]);
        bytes.extend((Self::HEADER as u32).to_le_bytes());
        bytes.extend([revision, 0]);
        bytes.extend(length.to_le_bytes());
        bytes.extend((entries.len() as u16).to_le_bytes());
        bytes.extend([0; 2]);
        for ace in entries {
            bytes.extend(ace.0);
        }
        Ok(Self {
            memory: bytes
                .chunks(4)
                .map(|chunk| {
                    let mut number = [0; 4];
                    number[..chunk.len()].copy_from_slice(chunk);
                    u32::from_ne_bytes(number)
                })
                .collect(),
        })
    }
}

fn half(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn number(bytes: &[u8], at: usize) -> u32 {
    u32::from(half(bytes, at)) | u32::from(half(bytes, at + 2)) << 16
}

#[cfg(all(test, feature = "os-sandbox"))]
mod tests {
    use std::process::Command;

    use windows::Win32::Storage::FileSystem::{FILE_BASIC_INFO, FileBasicInfo};

    use super::*;
    use crate::{
        SandboxCommand, SandboxEnv,
        backend::tests::{DENIED, Fixture, OK, action, read, write},
    };

    fn append(path: &Path) -> String {
        action("append", path.display())
    }

    fn keeping(
        fixture: &Fixture,
        label: &'static str,
        folder: &Path,
    ) -> SandboxCommand {
        SandboxCommand {
            read_write_paths: vec![folder.to_owned()],
            keep_access: vec![folder.to_owned()],
            ..fixture.command(label, &[])
        }
    }

    /// Starts it, and checks what each action does.
    async fn check(
        fixture: &Fixture,
        mut command: SandboxCommand,
        expected: &[(String, &str)],
    ) {
        let actions = expected.iter().map(|(action, _)| action.clone());
        let actions = actions.collect::<Vec<_>>();
        command.extra_environment =
            fixture.command("any", &actions).extra_environment;
        let mut sandbox = fixture.start(command).await;
        for (action, result) in expected {
            assert_eq!(sandbox.next(), *result, "{action}");
        }
        sandbox.finish().await;
    }

    /// The sandboxes that may do something with it.
    fn sandboxes(path: &Path) -> Vec<Vec<u8>> {
        let file = open(path, READ_CONTROL.0).unwrap();
        let descriptor = Descriptor::read(&file).unwrap();
        let entries = descriptor.entries().unwrap();
        entries
            .iter()
            .filter(|ace| ace.allows())
            .filter_map(|ace| ace.sid())
            .filter(|sid| is_sandbox(sid))
            .map(<[u8]>::to_vec)
            .collect()
    }

    /// A copy of a folder of the fixture, with the permissions of it and its file. On a Dev Drive,
    /// `robocopy` needs an administrator for those.
    fn copy_with_access(from: &Path, to: &Path) {
        let files = [from, to].map(|folder| folder.join("file.txt"));
        fs::create_dir(to).unwrap();
        fs::copy(&files[0], &files[1]).unwrap();
        for (from, to) in [(from, to), (&files[0], &files[1])] {
            let access = Descriptor::read(&open(from, READ_CONTROL.0).unwrap());
            let to = open(to, WRITE_DAC.0).unwrap();
            access.unwrap().write(&to).unwrap();
        }
    }

    /// When Windows last changed anything about it, its permissions too.
    fn changed_at(path: &Path) -> i64 {
        let file = open(path, FILE_READ_ATTRIBUTES.0).unwrap();
        let mut info = FILE_BASIC_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FileBasicInfo,
                (&raw mut info).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        }
        .unwrap();
        info.ChangeTime
    }

    fn run(program: &str, arguments: &[&str]) -> i32 {
        let done = Command::new(program).args(arguments).output().unwrap();
        done.status.code().unwrap()
    }

    #[tokio::test]
    async fn access_stays_and_what_comes_later_gets_it() {
        let fixture = Fixture::new();
        let server = fixture.folder("server");
        let own = server.join("file.txt");
        let there = server.join("there.txt");
        fs::write(&there, "there").unwrap();
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[(read(&server), OK)],
        )
        .await;
        let kept = sandboxes(&server);
        assert_eq!(kept.len(), 1);
        let changed = changed_at(&own);

        // Each start takes back what the ones before it had.
        check(
            &fixture,
            fixture.command("b", &[]),
            &[(read(&server), DENIED), (write(&server), DENIED)],
        )
        .await;
        assert_eq!(sandboxes(&server), kept);
        assert_eq!(sandboxes(&own), kept);

        // What is moved keeps the permissions of where it was.
        let world = fixture.folder("outside/world");
        fs::rename(world.join("file.txt"), server.join("moved.txt")).unwrap();
        fs::create_dir(world.join("region")).unwrap();
        fs::write(world.join("region").join("chunk"), "chunk").unwrap();
        fs::rename(&world, server.join("world")).unwrap();
        let [moved, chunk, closed, open_to_all, made] = [
            "moved.txt",
            "world/region/chunk",
            "closed.txt",
            "open.txt",
            "made.txt",
        ]
        .map(|name| server.join(name));
        for path in [&closed, &open_to_all, &made] {
            fs::write(path, "later").unwrap();
        }
        // With a list that takes nothing from the folder, and that has only us.
        let us = Sid::of_current_user().unwrap();
        let us = allow(&us, FILE_ALL_ACCESS.0, 0);
        let only_us = Descriptor {
            memory: vec![0x9004_0001, 0, 0, 0, 0],
        };
        let only_us = only_us.with(&[Ace(&us)]).unwrap();
        let no_list = Descriptor {
            memory: vec![0x8004_0001, 0, 0, 0, 0],
        };
        for (path, descriptor) in [(&closed, only_us), (&open_to_all, no_list)]
        {
            let file = open(path, WRITE_DAC.0).unwrap();
            descriptor.write(&file).unwrap();
        }
        for path in [&moved, &chunk, &closed] {
            assert_eq!(sandboxes(path), Vec::<Vec<u8>>::new(), "{path:?}");
        }
        assert_eq!(sandboxes(&made), kept);

        let later = [&there, &moved, &chunk, &closed, &open_to_all, &made];
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &later.map(|path| (append(path), OK)),
        )
        .await;
        // It only read this one, which is what makes a later start quick.
        assert_eq!(changed_at(&own), changed);
        for path in later {
            assert_eq!(sandboxes(path), kept, "{path:?}");
            File::options().append(true).open(path).unwrap();
        }

        let mut read_only = keeping(&fixture, "a", &server);
        read_only.read_only_paths =
            std::mem::take(&mut read_only.read_write_paths);
        check(
            &fixture,
            read_only,
            &[(read(&server), OK), (write(&server), DENIED)],
        )
        .await;
    }

    #[tokio::test]
    async fn what_was_kept_opens_nothing_for_a_later_sandbox() {
        let fixture = Fixture::new();
        let server = fixture.folder("server");
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[(read(&server), OK)],
        )
        .await;

        // A copy of the folder with its permissions, which the caller closes.
        let copy = server.with_file_name("copy");
        copy_with_access(&server, &copy);
        assert_eq!(sandboxes(&copy), sandboxes(&server));
        let env = SandboxEnv::new().await.unwrap();
        env.take_back_access(&fixture.identity, &copy)
            .await
            .unwrap();
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[
                (read(&server), OK),
                (read(&copy), DENIED),
                (write(&copy), DENIED),
            ],
        )
        .await;

        // One that becomes the folder of another sandbox closes by itself.
        fs::remove_dir_all(&copy).unwrap();
        copy_with_access(&server, &copy);
        assert_eq!(sandboxes(&copy), sandboxes(&server));
        check(
            &fixture,
            keeping(&fixture, "b", &copy),
            &[(read(&copy), OK), (read(&server), DENIED)],
        )
        .await;
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[
                (read(&server), OK),
                (read(&copy), DENIED),
                (write(&copy), DENIED),
            ],
        )
        .await;

        // The same label later gets another folder at the same path.
        let old = server.with_file_name("old");
        fs::rename(&server, &old).unwrap();
        fixture.folder("server");
        assert_eq!(sandboxes(&old).len(), 1);
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[
                (read(&server), OK),
                (read(&old), DENIED),
                (write(&old), DENIED),
            ],
        )
        .await;

        // The same folder goes to another label.
        check(
            &fixture,
            keeping(&fixture, "b", &server),
            &[(read(&server), OK)],
        )
        .await;
        check(
            &fixture,
            fixture.command("a", &[]),
            &[(read(&server), DENIED)],
        )
        .await;
    }

    #[tokio::test]
    async fn kept_access_can_be_taken_back() {
        let fixture = Fixture::new();
        let server = fixture.folder("server");
        let world = fixture.folder("server/world");
        let env = SandboxEnv::new().await.unwrap();
        let mut running = keeping(&fixture, "a", &server);
        running.extra_environment =
            fixture.command("a", &["hold".into()]).extra_environment;
        let mut sandbox = fixture.start(running).await;
        assert_eq!(sandbox.next(), "holding");
        let kept = sandboxes(&world.join("file.txt"));
        assert_eq!(kept.len(), 1);
        for used in [&server, &world] {
            env.take_back_access(&fixture.identity, used)
                .await
                .unwrap_err();
        }
        assert_eq!(sandboxes(&world), kept);
        sandbox.finish().await;
        // What is kept is the whole folder.
        env.take_back_access(&fixture.identity, &world)
            .await
            .unwrap_err();
        assert_eq!(sandboxes(&world), kept);

        env.take_back_access(&fixture.identity, &server)
            .await
            .unwrap();
        for path in [&server, &world, &world.join("file.txt")] {
            assert_eq!(sandboxes(path), Vec::<Vec<u8>>::new(), "{path:?}");
        }
        assert_eq!(fs::read(world.join("file.txt")).unwrap(), b"server/world");

        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[(read(&world), OK)],
        )
        .await;
        assert_ne!(sandboxes(&world), kept);
        fs::remove_dir_all(&server).unwrap();
        env.take_back_access(&fixture.identity, &server)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_link_in_a_kept_folder_opens_nothing() {
        let fixture = Fixture::new();
        let server = fixture.folder("server");
        let outside = fixture.folder("outside");
        let link = server.join("link");
        let [at, to] = [&link, &outside].map(|path| path.to_str().unwrap());
        assert_eq!(run("cmd", &["/C", "mklink", "/J", at, to]), 0);
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[(read(&server), OK), (read(&link), DENIED)],
        )
        .await;
        for path in [&outside, &outside.join("file.txt")] {
            assert_eq!(sandboxes(path), Vec::<Vec<u8>>::new(), "{path:?}");
        }

        // As when the link takes the place of a folder while we are in it.
        let key = Key {
            sid: Sid::of_capability("sandbox.kept.test").unwrap(),
            mask: access_rights(PermissionType::Write),
        };
        let sweep = Sweep {
            root: server.canonicalize().unwrap(),
            key: Some(key),
            in_use: Vec::new(),
            refused: Vec::new(),
        };
        for (path, is_ours) in [
            (sweep.root.join("link").join("file.txt"), false),
            (sweep.root.join("file.txt"), true),
        ] {
            let place = Place {
                path: &path,
                is_folder: false,
                is_root: false,
                above: &[],
            };
            assert_eq!(sweep.correct(&place).is_ok(), is_ours);
        }
        assert_eq!(sandboxes(&outside.join("file.txt")), Vec::<Vec<u8>>::new());
    }

    #[tokio::test]
    async fn sandboxes_that_run_or_fail_leave_kept_access_alone() {
        let fixture = Fixture::new();
        let server = fixture.folder("server");
        let mut failing = keeping(&fixture, "a", &server);
        failing.executable = server.join("file.txt");
        let env = SandboxEnv::new().await.unwrap();
        env.spawn(failing).await.unwrap_err();
        let kept = sandboxes(&server);
        assert_eq!(kept.len(), 1);

        let mut running = keeping(&fixture, "a", &server);
        let later = server.join("later.txt");
        running.extra_environment =
            fixture.command("a", &["hold".into()]).extra_environment;
        let mut first = fixture.start(running).await;
        assert_eq!(first.next(), "holding");
        fs::write(&later, "later").unwrap();
        // The same label, and another one that has nothing to do with it.
        check(
            &fixture,
            keeping(&fixture, "a", &server),
            &[(read(&server), OK), (append(&later), OK)],
        )
        .await;
        check(
            &fixture,
            fixture.command("b", &[]),
            &[(read(&server), DENIED)],
        )
        .await;
        assert_eq!(sandboxes(&server), kept);
        assert_eq!(sandboxes(&later), kept);
        first.finish().await;
    }
}
