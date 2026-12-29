//! Upload sessions: files staged outside the instance, a chunk per call, then put in place
//! together. Sessions live in memory, so an engine restart ends them.

use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};

use tokio::io::AsyncWriteExt;

use rsfx::rpc::Failure;
use rsfx::{RcMap, Scope, Semaphore, SubscriptionRef, rc_map};

use super::super::shared::{die, fail};
use super::sandboxed::{inner_path, kind, place, staging};
use super::{
    DiskFull, FileBusy, InstanceNotFound, InstanceUpload, InstanceUploadStatus,
    InvalidPath, LinkRefused, ManagedByContent, ServerOwnedFile,
    UnreadableContent, UploadNotFound, UploadOver, UploadScope, WrongOffset,
};
use crate::{Engine, access::Caller, disk_room, state::DirectoryInfo};

/// What every call that changes an upload can fail with.
pub(super) trait OnUpload:
    From<UploadNotFound> + From<UploadOver>
{
}
impl<E: From<UploadNotFound> + From<UploadOver>> OnUpload for E {}

/// How long an upload lives without a request.
const SESSION_IDLE: Duration = Duration::from_secs(3600);

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// A file being sent, and how much of it has arrived.
#[derive(Clone)]
struct Staged {
    path: PathBuf,
    size: u64,
}

#[derive(Clone)]
struct Session {
    instance_id: String,
    scope: UploadScope,
    /// Who opened it; `None` for the host's own caller.
    user_id: Option<String>,
    status: InstanceUploadStatus,
    created_at: i64,
    updated_at: i64,
    last_upload_at: Option<i64>,
    /// Each file by where it goes: its path in the instance for `files`, its name for `content`.
    files: BTreeMap<String, Staged>,
}

impl Session {
    fn expires_at(&self) -> i64 {
        self.updated_at + SESSION_IDLE.as_secs() as i64
    }

    fn response(&self, upload_id: &str) -> InstanceUpload {
        InstanceUpload {
            upload_id: upload_id.to_owned(),
            status: self.status.clone(),
            created_at: self.created_at,
            updated_at: self.updated_at,
            last_upload_at: self.last_upload_at,
            expires_at: self.expires_at(),
            entry_count: self.files.len() as u32,
            uploaded_byte_count: self
                .files
                .values()
                .map(|file| file.size)
                .sum(),
        }
    }

    fn open(&self) -> bool {
        matches!(
            self.status,
            InstanceUploadStatus::Active | InstanceUploadStatus::Uploading
        )
    }

    fn belongs_to(
        &self,
        caller: &Caller,
        instance_id: &str,
        scope: Option<&UploadScope>,
    ) -> bool {
        self.instance_id == instance_id
            && scope.is_none_or(|scope| self.scope == *scope)
            && self.user_id.as_deref() == caller.user_id()
    }

    /// End the session: it is over, and its answer keeps what it held.
    fn end(
        &mut self,
        status: InstanceUploadStatus,
        upload_id: &str,
    ) -> InstanceUpload {
        self.status = status;
        self.updated_at = now();
        let response = self.response(upload_id);
        self.files.clear();
        response
    }
}

/// One upload: the folder its files wait in, its session, and the turn its chunks take.
#[derive(Clone)]
struct Upload {
    dir: PathBuf,
    /// Set by the call that opens the upload.
    session: SubscriptionRef<Option<Session>>,
    /// Chunks of one upload take turns, so each is checked against what the ones before it left
    /// of the disk and of its file.
    turn: Semaphore,
}

impl Upload {
    /// Run `change` on the caller's session `upload_id`, if it is still open.
    fn change<T, E: OnUpload>(
        &self,
        caller: &Caller,
        instance_id: &str,
        upload_id: &str,
        change: impl FnOnce(&mut Session) -> Result<T, Failure<E>>,
    ) -> Result<T, Failure<E>> {
        self.session.update(|session| {
            let session = session
                .as_mut()
                .filter(|session| session.belongs_to(caller, instance_id, None))
                .ok_or_else(|| not_found(upload_id))?;
            if !session.open() {
                return Err(fail(UploadOver {
                    upload_id: upload_id.to_owned(),
                }));
            }
            change(session)
        })
    }

    /// End the session and remove what it staged.
    async fn end(
        &self,
        status: InstanceUploadStatus,
        upload_id: &str,
    ) -> Option<InstanceUpload> {
        let response = self.session.update(|session| {
            session
                .as_mut()
                .map(|session| session.end(status, upload_id))
        });
        let _ = tokio::fs::remove_dir_all(&self.dir).await;
        response
    }
}

fn not_found<E: OnUpload>(upload_id: &str) -> Failure<E> {
    fail(UploadNotFound {
        upload_id: upload_id.to_owned(),
    })
}

/// Every upload, by id. One lives an hour past its last request, whatever its state, and its
/// folder goes with it. They live in memory, so an engine restart ends them.
pub struct Uploads(RcMap<String, Upload, String>);

impl Uploads {
    pub(crate) fn new(directories: &DirectoryInfo) -> Self {
        Self::in_folder(staging(directories))
    }

    fn in_folder(staging: PathBuf) -> Self {
        let lookup = move |upload_id: String, scope: Scope| {
            let dir = staging.join(format!("upload-{upload_id}"));
            async move {
                tokio::fs::create_dir_all(&dir)
                    .await
                    .map_err(|error| error.to_string())?;
                let removed = dir.clone();
                scope.add_finalizer(async move {
                    let _ = tokio::fs::remove_dir_all(removed).await;
                });
                Ok(Upload {
                    dir,
                    session: SubscriptionRef::new(None),
                    turn: Semaphore::new(1),
                })
            }
        };
        // The map lives as long as the engine, so its owner scope is never closed.
        let options = rc_map::Options::new().idle_time_to_live(SESSION_IDLE);
        Self(RcMap::make(&Scope::new(), lookup, options))
    }

    /// The upload `upload_id`, held until `scope` closes.
    async fn get<E: OnUpload>(
        &self,
        upload_id: &str,
        scope: &Scope,
    ) -> Result<Upload, Failure<E>> {
        self.0
            .get_option(upload_id.to_owned(), scope)
            .await
            .map_err(die)?
            .ok_or_else(|| not_found(upload_id))
    }

    /// Every upload, with its id, held until `scope` closes.
    async fn all(&self, scope: &Scope) -> Vec<(String, Upload)> {
        let mut all = Vec::new();
        for upload_id in self.0.keys() {
            if let Ok(Some(upload)) =
                self.0.get_option(upload_id.clone(), scope).await
            {
                all.push((upload_id, upload));
            }
        }
        all
    }
}

pub(super) async fn open<E>(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    scope: UploadScope,
) -> Result<InstanceUpload, Failure<E>> {
    let upload_id = uuid::Uuid::new_v4().to_string();
    let now = now();
    let session = Session {
        instance_id: instance_id.to_owned(),
        scope: scope.clone(),
        user_id: caller.user_id().map(str::to_owned),
        status: InstanceUploadStatus::Active,
        created_at: now,
        updated_at: now,
        last_upload_at: None,
        files: BTreeMap::new(),
    };
    let response = session.response(&upload_id);
    rsfx::scoped(|held| async move {
        for (id, other) in engine.uploads.all(&held).await {
            let replaced = other.session.get().is_some_and(|other| {
                other.open()
                    && other.belongs_to(caller, instance_id, Some(&scope))
            });
            if replaced {
                other.end(InstanceUploadStatus::Cancelled, &id).await;
            }
        }
        let upload =
            engine.uploads.0.get(upload_id, &held).await.map_err(die)?;
        upload.session.set(Some(session));
        Ok(response)
    })
    .await
}

pub(super) async fn get(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    scope: &UploadScope,
) -> Option<InstanceUpload> {
    rsfx::scoped(|held| async move {
        engine.uploads.all(&held).await.into_iter().find_map(
            |(upload_id, upload)| {
                upload
                    .session
                    .get()
                    .filter(|session| {
                        session.open()
                            && session.belongs_to(
                                caller,
                                instance_id,
                                Some(scope),
                            )
                    })
                    .map(|session| session.response(&upload_id))
            },
        )
    })
    .await
}

/// A chunk of `needed` bytes fits in `room`.
fn ensure_room<E: From<DiskFull>>(
    needed: u64,
    room: u64,
) -> Result<(), Failure<E>> {
    if needed > room {
        return Err(fail(DiskFull {
            needed: Some(needed),
            room,
        }));
    }
    Ok(())
}

/// Write `bytes` at `offset` of `staged`: a new file at offset 0, otherwise its end.
async fn stage<E: From<DiskFull>>(
    staged: &std::path::Path,
    offset: u64,
    bytes: &[u8],
) -> Result<(), Failure<E>> {
    let parent = staged.parent().unwrap_or(staged);
    tokio::fs::create_dir_all(parent).await.map_err(die)?;
    ensure_room(bytes.len() as u64, disk_room::room(parent).map_err(die)?)?;
    let mut file = if offset == 0 {
        tokio::fs::File::create(staged).await
    } else {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(staged)
            .await
    }
    .map_err(die)?;
    file.write_all(bytes).await.map_err(die)?;
    file.flush().await.map_err(die)
}

/// Add a chunk of the file `name`: a path in the instance for `files`, a file name for
/// `content`. Offset 0 starts the file over; any other is where the file ends so far.
pub(super) async fn add_chunk<E>(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
    name: &str,
    offset: u64,
    bytes: &[u8],
) -> Result<InstanceUpload, Failure<E>>
where
    E: OnUpload
        + From<InstanceNotFound>
        + From<WrongOffset>
        + From<InvalidPath>
        + From<DiskFull>,
{
    rsfx::scoped(|held| async move {
        let upload = engine.uploads.get(upload_id, &held).await?;
        let scope =
            upload.change(caller, instance_id, upload_id, |session| {
                Ok(session.scope.clone())
            })?;
        let key = match scope {
            UploadScope::Files => {
                inner_path(kind(engine, instance_id).await?, name)?
            }
            UploadScope::Content => copal_files::clean(name).map_err(|_| {
                fail(InvalidPath {
                    path: name.to_owned(),
                })
            })?,
        };
        upload
            .turn
            .with_permit(chunk(
                &upload,
                caller,
                instance_id,
                upload_id,
                &key,
                offset,
                bytes,
            ))
            .await
    })
    .await
}

/// Add the chunk, once it is its turn: what the chunks before it wrote counts.
async fn chunk<E>(
    upload: &Upload,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
    key: &str,
    offset: u64,
    bytes: &[u8],
) -> Result<InstanceUpload, Failure<E>>
where
    E: OnUpload + From<WrongOffset> + From<DiskFull>,
{
    let staged = upload.change(caller, instance_id, upload_id, |session| {
        let size = session.files.get(key).map(|file| file.size);
        match (offset, size) {
            (0, _) => {}
            (offset, Some(size)) if offset == size => {}
            (_, size) => {
                return Err(fail(WrongOffset {
                    path: key.to_owned(),
                    offset,
                    size: size.unwrap_or(0),
                }));
            }
        }
        Ok(session.files.get(key).map_or_else(
            // Its own folder keeps the name, which content reads its kind from.
            || {
                let file_name = key.rsplit('/').next().unwrap_or_default();
                upload
                    .dir
                    .join(uuid::Uuid::new_v4().to_string())
                    .join(file_name)
            },
            |file| file.path.clone(),
        ))
    })?;
    if let Err(error) = stage(&staged, offset, bytes).await {
        // Whatever stopped it, nothing half-written stays.
        let _ = tokio::fs::remove_file(&staged).await;
        let _ =
            upload.change::<_, E>(caller, instance_id, upload_id, |session| {
                session.files.remove(key);
                Ok(())
            });
        return Err(error);
    }
    let committed = upload.change(caller, instance_id, upload_id, |session| {
        let now = now();
        session.files.insert(
            key.to_owned(),
            Staged {
                path: staged.clone(),
                size: offset + bytes.len() as u64,
            },
        );
        session.status = InstanceUploadStatus::Uploading;
        session.updated_at = now;
        session.last_upload_at = Some(now);
        Ok(session.response(upload_id))
    });
    if committed.is_err() {
        let _ = tokio::fs::remove_file(&staged).await;
    }
    committed
}

/// Put every staged file in place. Files go where their names say, unless their side refuses one
/// ([`place`]); content goes through the instance's content.
pub(super) async fn finalize<E>(
    engine: &Arc<Engine>,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
) -> Result<InstanceUpload, Failure<E>>
where
    E: OnUpload
        + From<InstanceNotFound>
        + From<ManagedByContent>
        + From<LinkRefused>
        + From<ServerOwnedFile>
        + From<FileBusy>
        + From<UnreadableContent>
        + Send
        + 'static,
{
    rsfx::scoped(|held| async move {
        let upload = engine.uploads.get(upload_id, &held).await?;
        // Taken in one step, so a second finalize finds the session over.
        let (scope, files) =
            upload.change(caller, instance_id, upload_id, |session| {
                session.status = InstanceUploadStatus::Finalizing;
                session.updated_at = now();
                let files = session
                    .files
                    .iter()
                    .map(|(key, file)| (key.clone(), file.path.clone()))
                    .collect::<Vec<_>>();
                Ok((session.scope.clone(), files))
            })?;
        let result = put_in_place(engine, instance_id, scope, files).await;
        let status = if result.is_ok() {
            InstanceUploadStatus::Finalized
        } else {
            InstanceUploadStatus::Cancelled
        };
        let response = upload.end(status, upload_id).await;
        result?;
        response.ok_or_else(|| not_found(upload_id))
    })
    .await
}

async fn put_in_place<E>(
    engine: &Arc<Engine>,
    instance_id: &str,
    scope: UploadScope,
    files: Vec<(String, PathBuf)>,
) -> Result<(), Failure<E>>
where
    E: From<InstanceNotFound>
        + From<ManagedByContent>
        + From<LinkRefused>
        + From<ServerOwnedFile>
        + From<FileBusy>
        + From<UnreadableContent>
        + Send
        + 'static,
{
    match scope {
        UploadScope::Files => place(engine, instance_id, files).await,
        UploadScope::Content => {
            for (name, staged) in &files {
                // Read here: a file the engine cannot read as content is the caller's.
                let kind =
                    crate::state::instances::commands::infer_project_type_path(
                        staged,
                    )
                    .await
                    .map_err(|error| {
                        match super::super::input_reason(&error) {
                            Some(reason) => fail(UnreadableContent {
                                path: name.clone(),
                                reason,
                            }),
                            None => super::super::defect(error),
                        }
                    })?;
                crate::instance::add_project_from_path(
                    engine,
                    instance_id,
                    staged,
                    Some(kind),
                )
                .await
                .map_err(super::super::defect)?;
            }
            Ok(())
        }
    }
}

/// Cancel it and remove what it staged. A session being finalized can no longer be cancelled.
pub(super) async fn cancel<E: OnUpload>(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
) -> Result<InstanceUpload, Failure<E>> {
    rsfx::scoped(|held| async move {
        let upload = engine.uploads.get(upload_id, &held).await?;
        upload.change(caller, instance_id, upload_id, |_| Ok(()))?;
        let response =
            upload.end(InstanceUploadStatus::Cancelled, upload_id).await;
        response.ok_or_else(|| not_found(upload_id))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::engine_rpcs::AddInstanceUploadChunkError;

    #[tokio::test(start_paused = true)]
    async fn an_upload_an_hour_without_a_request_goes_with_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let uploads = &Uploads::in_folder(dir.path().into());
        let upload = rsfx::scoped(|held| async move {
            uploads.0.get("u".to_owned(), &held).await.unwrap()
        });
        let dir = upload.await.dir;
        assert!(dir.exists(), "made when the upload opens");

        tokio::time::advance(SESSION_IDLE - Duration::from_secs(1)).await;
        rsfx::scoped(|held| async move {
            uploads
                .get::<AddInstanceUploadChunkError>("u", &held)
                .await
                .unwrap();
        })
        .await;
        tokio::time::advance(SESSION_IDLE - Duration::from_secs(1)).await;
        assert!(dir.exists(), "a request restarts its hour");

        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!dir.exists());
        assert!(uploads.0.keys().is_empty());
    }

    // A full disk is hard to make on demand: this checks what a chunk that does not fit becomes.
    #[test]
    fn a_chunk_that_does_not_fit_is_a_full_disk() {
        let full = ensure_room::<AddInstanceUploadChunkError>(10, 4);
        assert!(
            matches!(&full, Err(Failure::Fail(AddInstanceUploadChunkError::DiskFull(error))) if error.needed == Some(10) && error.room == 4),
            "{full:?}"
        );
        assert!(ensure_room::<AddInstanceUploadChunkError>(4, 4).is_ok());
    }
}
