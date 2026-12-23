//! The writer of a share's versions: hash the files, keep the
//! configs the owner still shares, reuse keys from the previous version, encrypt, create the
//! version on the backend, store the objects on the Core it picks, and wait until that Core
//! confirms them.
//!
//! The App pushes an instance's share with [`push`], and a Core pushes a server's share with
//! the same call. Each caller reads what goes into a version from its own state and turns it
//! into the content and files with [`read_content`], [`removed_files`] and [`build_version`].
//!
//! Configs are picked per push, and a version lists every config still shared: one the latest
//! version carries and this push does not send again is kept while the scope still carries it,
//! the owner did not stop sharing it and [`KeptConfigs::locate`] finds it, so the owner's local
//! copy is sent again. Any other is left out of the version and reported with
//! [`PushEvent::Dropped`].

mod content;
mod hash;
mod upload;
mod version;

pub use content::{ContentRow, ReadContent, read_content, removed_files};
pub use hash::HashedFile;
pub use version::{BuildError, VersionInput, build_version};

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

rsfx::import!({ MAX_SHARE_BYTES, MAX_VERSION_FILES, PUSH_BATCH_FILES } from "@amberite/contracts/limits");
use futures::future::BoxFuture;
use futures::{StreamExt, TryStreamExt};
use rsfx::import;
use rsfx::schedule::{Options, Schedule};
use shared::Hash;
use sharing_storage::client::{StoreClient, StoreError};

use crate::sharing::backend::BackendCallError;
use crate::sharing::crypto;
use crate::sharing::rules::ShareScope;
use crate::sharing::shares::{Caller, ShareBackend, Unavailable};
use crate::sharing::versions::configs;

import!({
    BackendError, BackendRpcs, CreatedVersion, ExternalFile, InstanceVersion, VersionContent
} from "@amberite/contracts/backend");

use backend_rpcs::{
    AddServerShareVersionFiles, AddVersionFiles, CreateServerShareVersion,
    CreateVersion, GetLatestShareVersion, GetLatestVersion, GetShareVersion,
    GetVersion,
};

/// Files hashed or encrypted at once.
const CONCURRENCY: usize = 4;
/// The Core confirms a stored version to the backend on its own, so a push waits up to a minute.
const CONFIRM_INTERVAL: Duration = Duration::from_secs(2);
const CONFIRM_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, thiserror::Error)]
pub enum PushError {
    #[error("{0} is an executable, which a share cannot carry")]
    Executable(String),
    #[error("a share can hold at most {MAX_SHARE_BYTES} bytes of files")]
    TooLarge,
    #[error("{0} changed while it was being pushed")]
    FileChanged(String),
    #[error("no Core offers storage for this share")]
    NoStorage,
    #[error("another push of this share is still uploading")]
    PushInFlight,
    #[error("nothing changed since the latest version")]
    Unchanged,
    /// A limit in the words the user is shown.
    #[error("{0}")]
    Refused(String),
    #[error(transparent)]
    Unavailable(Unavailable),
    #[error(transparent)]
    Backend(BackendCallError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the Core did not accept every shared file; push again")]
    NotAccepted,
    #[error("the Core did not confirm the shared files in time")]
    Unconfirmed,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl From<BackendCallError> for PushError {
    fn from(error: BackendCallError) -> Self {
        match Unavailable::of(&error) {
            Some(reason) => Self::Unavailable(reason),
            None => Self::Backend(error),
        }
    }
}

/// A file to push: its manifest name and type, and where its bytes are now.
pub struct PushFile {
    pub file_name: String,
    pub file_type: String,
    pub path: PathBuf,
}

/// Where the owner's copy of a config the latest version carries is now: `Some` while the owner
/// has it, so it is sent again from there; `None` when it is gone. The path must stay readable
/// until the push ends.
pub type LocateConfig = dyn Fn(String) -> BoxFuture<'static, std::io::Result<Option<PathBuf>>>
    + Send
    + Sync;

/// Called with a version's number and files once the backend has it, before they are uploaded:
/// from here on it can become the latest version even if the push fails.
pub type OnCreated =
    dyn Fn(i32, &[ExternalFile]) -> BoxFuture<'static, ()> + Send + Sync;

/// How a push keeps the configs the latest version carries and it does not send again.
#[derive(Clone, Copy)]
pub struct KeptConfigs<'a> {
    /// What the share may carry; a config outside it is dropped.
    pub scope: ShareScope,
    /// Configs the owner stopped sharing with this push, by path.
    pub removed: &'a [String],
    pub locate: &'a LocateConfig,
}

/// How a push is going, for the caller's progress and logs.
pub enum PushEvent<'a> {
    /// Configs of the latest version this one leaves out.
    Dropped(&'a [String]),
    Hashed(&'a [HashedFile]),
    Encrypted(usize),
    Created(i32),
    /// The objects sent to the Core, and the names of the files they hold.
    Stored {
        objects: usize,
        files: HashSet<String>,
    },
    /// Uploaded and total bytes of the objects the Core asked for.
    Progress(u64, u64),
    Confirmed,
}

/// A version a push made, with what the owner's history keeps of it.
pub struct Pushed {
    pub version: i32,
    /// The latest ready version before this push: the one it changed.
    pub previous: Option<InstanceVersion>,
    /// The version's files as its manifest lists them.
    pub external_files: Vec<ExternalFile>,
    /// Where the bytes of each of `external_files` are, in the same order. They stay readable
    /// for as long as the caller keeps the files it pushed.
    pub paths: Vec<PathBuf>,
}

/// An encrypted object of the push.
struct Object {
    object: [u8; 32],
    size: u64,
    path: PathBuf,
    /// The hash of the plain bytes that were encrypted, which the push compares to the hash
    /// it read first.
    plain: [u8; 32],
}

/// Pushes a new version of the share `share_id` holding `files`, plus the configs of the latest
/// version that `kept` keeps, and returns it once members can install it.
/// `server_core` is a Core of the owner running a server of this share, which the backend makes
/// its home. Encrypted files wait in a folder of their own under `scratch` until the Core has
/// them.
#[allow(clippy::too_many_arguments)]
pub async fn push(
    backend: &ShareBackend,
    store: &StoreClient,
    share_id: &str,
    content: &VersionContent,
    server_core: Option<&str>,
    files: Vec<PushFile>,
    kept: KeptConfigs<'_>,
    scratch: &Path,
    on_created: &OnCreated,
    on_event: &mut (dyn FnMut(PushEvent<'_>) + Send),
) -> Result<Pushed, PushError> {
    let previous = previous_versions(backend, share_id).await?;
    let files = with_kept_configs(&previous, files, kept, on_event).await?;
    let hashed = hash::hash_files(&files).await?;
    on_event(PushEvent::Hashed(&hashed));
    if let Some(file) = hashed.iter().find(|file| file.executable) {
        return Err(PushError::Executable(file.file_name.clone()));
    }
    let total_size = hashed
        .iter()
        .fold(0_u64, |total, file| total.saturating_add(file.size));
    if total_size > MAX_SHARE_BYTES as u64 {
        return Err(PushError::TooLarge);
    }
    if hashed.len() > MAX_VERSION_FILES as usize {
        return Err(PushError::Refused(format!(
            "A shared instance can hold at most {MAX_VERSION_FILES} files"
        )));
    }
    if unchanged(&previous, content, &hashed) {
        return Err(PushError::Unchanged);
    }

    let folder = scratch.join(hex::encode(rand::random::<[u8; 16]>()));
    let result = push_hashed(
        backend,
        store,
        share_id,
        content,
        server_core,
        &previous,
        &hashed,
        &folder,
        on_created,
        on_event,
    )
    .await;
    let result = result.map(|(version, external_files)| Pushed {
        version,
        previous: previous.into_iter().next().filter(|latest| latest.ready),
        external_files,
        paths: hashed
            .iter()
            .map(|file| file.path().to_path_buf())
            .collect(),
    });
    if let Err(error) = tokio::fs::remove_dir_all(&folder).await
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(
            folder = %folder.display(),
            error = %error,
            "Could not remove a push's encrypted files"
        );
    }
    result
}

#[allow(clippy::too_many_arguments)]
async fn push_hashed(
    backend: &ShareBackend,
    store: &StoreClient,
    share_id: &str,
    content: &VersionContent,
    server_core: Option<&str>,
    previous: &[InstanceVersion],
    hashed: &[HashedFile],
    folder: &Path,
    on_created: &OnCreated,
    on_event: &mut (dyn FnMut(PushEvent<'_>) + Send),
) -> Result<(i32, Vec<ExternalFile>), PushError> {
    let keys = file_keys(previous, hashed);
    tokio::fs::create_dir_all(folder).await?;
    // Collected first so the stream holds plain futures, not a borrowing closure, which keeps
    // the push future Send for Tauri commands.
    let encryptions = hashed
        .iter()
        .zip(&keys)
        .map(|(file, key)| encrypt_file(key, file.path(), folder))
        .collect::<Vec<_>>();
    let objects = futures::stream::iter(encryptions)
        .buffered(CONCURRENCY)
        .try_collect::<Vec<_>>()
        .await?;
    // A file written to between hashing and encrypting would reach the Core with a hash that its
    // bytes no longer match, and every member's install would fail on it.
    if let Some(file) =
        hashed.iter().zip(&objects).find_map(|(file, object)| {
            (object.plain != file.sha256).then_some(file)
        })
    {
        return Err(PushError::FileChanged(file.file_name.clone()));
    }
    on_event(PushEvent::Encrypted(objects.len()));

    let external_files = hashed
        .iter()
        .zip(&keys)
        .zip(&objects)
        .map(|((file, key), object)| ExternalFile {
            file_name: file.file_name.clone(),
            file_type: file.file_type.clone(),
            file_size: file.size,
            sha1: file.sha1.clone(),
            sha256: Hash(file.sha256).into(),
            object: Hash(object.object).into(),
            object_size: object.size,
            key: (!crypto::is_content_type(&file.file_type))
                .then(|| Hash(*key).into()),
        })
        .collect::<Vec<_>>();
    let root =
        Hash::version_root(objects.iter().map(|object| Hash(object.object)));

    let created = create_version(
        backend,
        share_id,
        content,
        server_core,
        root,
        &external_files,
    )
    .await
    .map_err(refusal)?;
    on_created(created.version, &external_files).await;
    on_event(PushEvent::Created(created.version));
    if created.ready {
        return Ok((created.version, external_files));
    }

    if let Some(grant) = &created.upload {
        let sent = upload::store_version(
            store,
            &grant.core,
            &grant.ticket,
            root,
            &objects,
            on_event,
        )
        .await?;
        on_event(PushEvent::Stored {
            objects: sent.len(),
            files: external_files
                .iter()
                .filter(|file| {
                    Hash::parse(&file.object.0)
                        .is_some_and(|object| sent.contains(&object))
                })
                .map(|file| file.file_name.clone())
                .collect(),
        });
    }

    let ready = || async {
        match version(backend, share_id, created.version).await {
            Ok(version) => Ok(version.ready),
            Err(error)
                if Unavailable::of(&error) == Some(Unavailable::Deleted) =>
            {
                Ok(false)
            }
            // The version is made and stored, so a check that got no answer is made again.
            Err(
                error @ (BackendCallError::Unreachable(_)
                | BackendCallError::Defect(_)),
            ) => {
                tracing::warn!(share_id, %error, "Could not check a pushed version");
                Ok(false)
            }
            Err(error) => Err(PushError::from(error)),
        }
    };
    let polls = Options::new()
        .schedule(Schedule::spaced(CONFIRM_INTERVAL))
        .until(|ready| *ready);
    // The backend's calls have no timeout of their own here, so this also ends one that hangs.
    rsfx::clock::timeout(
        CONFIRM_TIMEOUT,
        rsfx::delay(CONFIRM_INTERVAL, rsfx::repeat(ready, polls)),
    )
    .await
    .map_err(|_| PushError::Unconfirmed)??;
    on_event(PushEvent::Confirmed);
    Ok((created.version, external_files))
}

/// Creates the version on the backend: its files go first, [`PUSH_BATCH_FILES`] at a time and
/// sorted by object, so the backend adds each batch to the last without reading either again.
async fn create_version(
    backend: &ShareBackend,
    share_id: &str,
    content: &VersionContent,
    server_core: Option<&str>,
    version_hash: Hash,
    files: &[ExternalFile],
) -> Result<CreatedVersion, BackendCallError> {
    let mut files = files.to_vec();
    files.sort_by(|a, b| a.object.0.cmp(&b.object.0));
    let batches = files.chunks(PUSH_BATCH_FILES as usize);
    let count = batches.len();
    for (batch, files) in batches.enumerate() {
        let (id, version_hash, files) =
            (share_id.to_owned(), version_hash.into(), files.to_vec());
        match backend.caller {
            Caller::Account => {
                let add = AddVersionFiles {
                    id,
                    version_hash,
                    batch: batch as _,
                    files,
                };
                backend.backend.call(add).await?
            }
            Caller::Core => {
                let add = AddServerShareVersionFiles {
                    id,
                    version_hash,
                    batch: batch as _,
                    files,
                };
                backend.backend.call(add).await?
            }
        }
    }
    let (id, content, version_hash, batches, server_core) = (
        share_id.to_owned(),
        content.clone(),
        version_hash.into(),
        count as _,
        server_core.map(str::to_owned),
    );
    match backend.caller {
        Caller::Account => {
            let push = CreateVersion {
                id,
                content,
                version_hash,
                batches,
                server_core,
            };
            backend.backend.call(push).await
        }
        Caller::Core => {
            let push = CreateServerShareVersion {
                id,
                content,
                version_hash,
                batches,
                server_core,
            };
            backend.backend.call(push).await
        }
    }
}

/// The pool's refusals of a new version. A limit's message names the limit, and is shown as is.
fn refusal(error: BackendCallError) -> PushError {
    match error.refused() {
        Some(BackendError::NoStorage(_)) => PushError::NoStorage,
        Some(BackendError::PushInFlight(_)) => PushError::PushInFlight,
        Some(BackendError::LimitReached(limit)) => {
            PushError::Refused(limit.message.clone())
        }
        _ => error.into(),
    }
}

/// Version `version` of the share.
async fn version(
    backend: &ShareBackend,
    share_id: &str,
    version: i32,
) -> Result<InstanceVersion, BackendCallError> {
    let id = share_id.to_owned();
    match backend.caller {
        Caller::Account => {
            backend.backend.call(GetVersion { id, version }).await
        }
        Caller::Core => {
            backend.backend.call(GetShareVersion { id, version }).await
        }
    }
}

/// The latest version of the share.
async fn latest_version(
    backend: &ShareBackend,
    share_id: &str,
) -> Result<InstanceVersion, BackendCallError> {
    let id = share_id.to_owned();
    match backend.caller {
        Caller::Account => backend.backend.call(GetLatestVersion { id }).await,
        Caller::Core => {
            backend.backend.call(GetLatestShareVersion { id }).await
        }
    }
}

/// The versions a push builds on: the latest one, then the version a crashed push left
/// unconfirmed one past it, if there is one. A share without a version (`NotFound`) is a new
/// share; a caller that no longer reaches it fails the push.
async fn previous_versions(
    backend: &ShareBackend,
    share_id: &str,
) -> Result<Vec<InstanceVersion>, PushError> {
    let unless_missing =
        |result: Result<InstanceVersion, BackendCallError>| match result {
            Ok(version) => Ok(Some(version)),
            Err(error)
                if Unavailable::of(&error) == Some(Unavailable::Deleted) =>
            {
                Ok(None)
            }
            Err(error) => Err(PushError::from(error)),
        };
    let latest = latest_version(backend, share_id).await;
    let Some(latest) = unless_missing(latest)? else {
        return Ok(Vec::new());
    };
    let pending = if latest.ready {
        unless_missing(version(backend, share_id, latest.version + 1).await)?
    } else {
        None
    };
    Ok([latest].into_iter().chain(pending).collect())
}

/// Whether the latest version is ready and has this content and exactly these files, so a push
/// would only add an identical version.
fn unchanged(
    previous: &[InstanceVersion],
    content: &VersionContent,
    files: &[HashedFile],
) -> bool {
    let Some(latest) = previous.first().filter(|latest| latest.ready) else {
        return false;
    };
    let key = |name: &str, kind: &str, sha256| {
        (name.to_owned(), kind.to_owned(), sha256)
    };
    let shared = latest
        .manifest
        .external_files
        .iter()
        .map(|file| {
            key(
                &file.file_name,
                &file.file_type,
                Hash::parse(&file.sha256.0),
            )
        })
        .collect::<HashSet<_>>();
    let pushed = files
        .iter()
        .map(|file| {
            key(&file.file_name, &file.file_type, Some(Hash(file.sha256)))
        })
        .collect::<HashSet<_>>();
    latest.manifest.content == *content && shared == pushed
}

/// `files` plus the configs of the latest ready version that this push does not send again and
/// that `kept` keeps. Reports the ones it leaves out.
async fn with_kept_configs(
    previous: &[InstanceVersion],
    mut files: Vec<PushFile>,
    kept: KeptConfigs<'_>,
    on_event: &mut (dyn FnMut(PushEvent<'_>) + Send),
) -> Result<Vec<PushFile>, PushError> {
    let mut dropped = Vec::new();
    for file_name in kept_configs(previous, &files) {
        let shared = kept.scope.carries(&file_name)
            && !kept.removed.contains(&file_name);
        let path = if shared {
            (kept.locate)(file_name.clone()).await?
        } else {
            None
        };
        match path {
            Some(path) => files.push(PushFile {
                file_name,
                file_type: crate::sharing::rules::CONFIG_FILE_TYPE.to_owned(),
                path,
            }),
            None => dropped.push(file_name),
        }
    }
    if !dropped.is_empty() {
        on_event(PushEvent::Dropped(&dropped));
    }
    Ok(files)
}

/// The configs of the latest ready version that `pushed` does not send again.
fn kept_configs(
    previous: &[InstanceVersion],
    pushed: &[PushFile],
) -> Vec<String> {
    let Some(latest) = previous.first().filter(|version| version.ready) else {
        return Vec::new();
    };
    let pushed = pushed
        .iter()
        .map(|file| (file.file_type.as_str(), file.file_name.as_str()))
        .collect::<HashSet<_>>();
    configs(latest)
        .filter(|file| {
            !pushed
                .contains(&(file.file_type.as_str(), file.file_name.as_str()))
        })
        .map(|file| file.file_name.clone())
        .collect()
}

/// Each file's key. Content files derive theirs from their plain bytes' hash. Other files keep
/// the key an earlier version gave the same plain bytes, so an unchanged file stays the same object and the Core already has
/// it, and get a new random key otherwise. A push that crashed after creating its version left
/// it unconfirmed one past the latest ready one; its keys win, so pushing the same files again
/// gives the same version hash and resumes that upload instead of waiting for it to expire.
fn file_keys(
    previous: &[InstanceVersion],
    files: &[HashedFile],
) -> Vec<[u8; 32]> {
    let mut keys = HashMap::new();
    for file in previous
        .iter()
        .rev()
        .flat_map(|version| &version.manifest.external_files)
    {
        let key = file.key.as_ref().and_then(|key| Hash::parse(&key.0));
        if let (Some(key), Some(plain)) = (key, Hash::parse(&file.sha256.0)) {
            keys.entry(plain).or_insert(key);
        }
    }

    files
        .iter()
        .map(|file| {
            if crypto::is_content_type(&file.file_type) {
                return crypto::content_key(&file.sha256);
            }
            keys.entry(Hash(file.sha256))
                .or_insert_with(|| Hash(rand::random()))
                .0
        })
        .collect()
}

/// Encrypts `source` into `folder`, named by its hash once that is known.
async fn encrypt_file(
    key: &[u8; 32],
    source: &Path,
    folder: &Path,
) -> Result<Object, PushError> {
    let part = folder
        .join(format!("{}.part", hex::encode(rand::random::<[u8; 16]>())));
    let reader = tokio::fs::File::open(source).await?;
    let writer = tokio::fs::File::create(&part).await?;
    let encrypted = crypto::encrypt(key, reader, writer).await?;
    let path = folder.join(hex::encode(encrypted.object));
    tokio::fs::rename(&part, &path).await?;
    Ok(Object {
        object: encrypted.object,
        size: encrypted.size,
        path,
        plain: encrypted.plain,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    import!({ VersionManifest } from "@amberite/contracts/backend");

    fn manifest(
        file_type: &str,
        file_name: &str,
        p: u8,
        key: u8,
    ) -> ExternalFile {
        ExternalFile {
            file_name: file_name.into(),
            file_type: file_type.into(),
            file_size: 1,
            sha1: "sha1".into(),
            sha256: Hash([p; 32]).into(),
            object: Hash([p ^ 0xff; 32]).into(),
            object_size: 17,
            key: Some(Hash([key; 32]).into()),
        }
    }

    fn version(
        version: i32,
        ready: bool,
        files: Vec<ExternalFile>,
    ) -> InstanceVersion {
        InstanceVersion {
            manifest: VersionManifest {
                content: VersionContent {
                    modrinth_ids: Vec::new(),
                    modpack_id: None,
                    removed_files: Vec::new(),
                    game_version: "1.21.1".into(),
                    loader: crate::sharing::versions::loader("fabric").unwrap(),
                    loader_version: String::new(),
                },
                version_hash: Hash([0; 32]).into(),
                external_files: files,
            },
            version,
            ready,
            download: None,
            upload: None,
            reports: None,
        }
    }

    fn pushed(file_type: &str, file_name: &str) -> PushFile {
        PushFile {
            file_name: file_name.into(),
            file_type: file_type.into(),
            path: PathBuf::new(),
        }
    }

    #[test]
    fn a_push_of_the_latest_ready_version_is_unchanged() {
        let content = version(1, true, Vec::new()).manifest.content;
        let latest = [version(1, true, vec![manifest("mod", "a.jar", 1, 9)])];
        let same = [HashedFile::test("mod", "a.jar", 1)];
        assert!(unchanged(&latest, &content, &same));
        assert!(!unchanged(
            &latest,
            &content,
            &[HashedFile::test("mod", "a.jar", 2)]
        ));
        assert!(!unchanged(&latest, &content, &[]));
        let other = VersionContent {
            game_version: "1.20.1".into(),
            ..content.clone()
        };
        assert!(!unchanged(&latest, &other, &same));
        // A version still uploading is resumed by the same push.
        let pending = [version(1, false, vec![manifest("mod", "a.jar", 1, 9)])];
        assert!(!unchanged(&pending, &content, &same));
    }

    #[test]
    fn content_files_derive_their_key_and_configs_keep_theirs() {
        let previous =
            [version(1, true, vec![manifest("config", "a.json", 1, 9)])];
        let files = [
            HashedFile::test("mod", "a.jar", 2),
            HashedFile::test("config", "a.json", 1),
            HashedFile::test("config", "b.json", 3),
        ];
        let keys = file_keys(&previous, &files);
        assert_eq!(keys[0], crypto::content_key(&[2; 32]));
        assert_eq!(keys[1], [9; 32]);
        assert_ne!(keys[2], [9; 32]);
    }

    #[test]
    fn an_unconfirmed_version_s_keys_win() {
        let previous = [
            version(1, true, vec![manifest("config", "a.json", 1, 9)]),
            version(2, false, vec![manifest("config", "a.json", 1, 7)]),
        ];
        let keys =
            file_keys(&previous, &[HashedFile::test("config", "a.json", 1)]);
        assert_eq!(keys[0], [7; 32]);
    }

    #[test]
    fn configs_not_pushed_again_are_kept() {
        let previous = [version(
            1,
            true,
            vec![
                manifest("config", "a.json", 1, 9),
                manifest("config", "b.json", 2, 9),
                manifest("mod", "a.jar", 4, 9),
            ],
        )];
        let kept = kept_configs(&previous, &[pushed("config", "b.json")]);
        assert_eq!(kept, ["a.json"]);
    }

    #[test]
    fn nothing_is_kept_from_an_unready_latest_version() {
        let previous =
            [version(1, false, vec![manifest("config", "a.json", 1, 9)])];
        assert!(kept_configs(&previous, &[]).is_empty());
    }

    #[tokio::test]
    async fn configs_gone_unshared_or_out_of_scope_are_dropped_and_reported() {
        let previous = [version(
            1,
            true,
            vec![
                manifest("config", "config/kept.json", 1, 9),
                manifest("config", "config/gone.json", 2, 9),
                manifest("config", "config/unshared.json", 3, 9),
                manifest("config", "options.txt", 4, 9),
            ],
        )];
        let locate: &LocateConfig = &|name: String| {
            Box::pin(async move {
                Ok((name != "config/gone.json").then(|| PathBuf::from(name)))
            })
        };
        let kept = KeptConfigs {
            scope: ShareScope::Server,
            removed: &["config/unshared.json".to_owned()],
            locate,
        };
        let mut dropped = Vec::new();
        let files =
            with_kept_configs(&previous, Vec::new(), kept, &mut |event| {
                if let PushEvent::Dropped(names) = event {
                    dropped.extend_from_slice(names);
                }
            })
            .await
            .unwrap();
        let names = files
            .iter()
            .map(|file| file.file_name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(names, ["config/kept.json"]);
        assert_eq!(
            dropped,
            ["config/gone.json", "config/unshared.json", "options.txt"]
        );
    }
}
