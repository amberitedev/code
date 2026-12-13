//! Upload sessions: files staged outside the instance, a chunk per call, then put in place
//! together. Sessions live in memory, so an engine restart ends them.

use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use tokio::io::AsyncWriteExt;

use rsfx::rpc::Failure;

use super::super::{
    EngineError, EngineFailure, EngineFailureKind, conflict, invalid,
    invalid_input,
};
use super::sandboxed::{inner_path, kind, place, staging};
use super::{
    DiskFull, FileBusy, InstanceNotFound, InstanceUpload, InstanceUploadStatus,
    InvalidPath, LinkRefused, ManagedByContent, ServerOwnedFile, UploadScope,
};
use crate::{Engine, access::Caller, archive, sandbox};

/// An upload's failure, still an `EngineError` until uploads get their own errors: the Files
/// tab's errors they share become its classes here.
struct Upload(EngineError);

impl From<InvalidPath> for Upload {
    fn from(InvalidPath { path }: InvalidPath) -> Self {
        Self(invalid_input(format!(
            "{path:?} is not a path inside the instance's folder"
        )))
    }
}

impl From<InstanceNotFound> for Upload {
    fn from(InstanceNotFound { instance_id }: InstanceNotFound) -> Self {
        Self(super::super::not_found(format!(
            "There is no {instance_id}."
        )))
    }
}

impl From<ManagedByContent> for Upload {
    fn from(ManagedByContent { path }: ManagedByContent) -> Self {
        Self(invalid_input(format!(
            "{path} is managed by the Content tab."
        )))
    }
}

impl From<LinkRefused> for Upload {
    fn from(LinkRefused { path }: LinkRefused) -> Self {
        Self(invalid_input(format!(
            "Files cannot access the link {path}."
        )))
    }
}

impl From<ServerOwnedFile> for Upload {
    fn from(ServerOwnedFile { path }: ServerOwnedFile) -> Self {
        Self(conflict(format!(
            "{path} belongs to the server; uploads never replace it. Edit it instead."
        )))
    }
}

impl From<FileBusy> for Upload {
    fn from(FileBusy { path, .. }: FileBusy) -> Self {
        Self(conflict(format!("Another program is using {path}.")))
    }
}

impl From<DiskFull> for Upload {
    fn from(DiskFull { needed, room }: DiskFull) -> Self {
        let message = match needed {
            Some(needed) => {
                format!("This needs {needed} bytes, and the disk has {room}.")
            }
            None => format!("The disk has only {room} bytes free."),
        };
        Self(
            EngineFailure {
                kind: EngineFailureKind::DiskFull,
                message,
            }
            .into(),
        )
    }
}

/// A Files tab failure, as uploads still answer.
fn bridge(failure: Failure<Upload>) -> EngineError {
    match failure {
        Failure::Fail(Upload(error)) => error,
        Failure::Die(defect) => internal(defect.0),
    }
}

fn internal(error: impl std::fmt::Display) -> EngineError {
    let message = error.to_string();
    tracing::warn!("{message}");
    EngineFailure {
        kind: EngineFailureKind::Internal,
        message,
    }
    .into()
}

/// How long an upload session lives without a request.
const SESSION_IDLE_S: i64 = 3600;

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// A file being sent, and how much of it has arrived.
struct Staged {
    path: PathBuf,
    size: u64,
}

struct Session {
    instance_id: String,
    scope: UploadScope,
    /// Who opened it; `None` for the host's own caller.
    user_id: Option<String>,
    status: InstanceUploadStatus,
    created_at: i64,
    updated_at: i64,
    last_upload_at: Option<i64>,
    /// Where its files wait. Removed whenever the session ends.
    dir: PathBuf,
    /// Each file by where it goes: its path in the instance for `files`, its name for `content`.
    files: BTreeMap<String, Staged>,
    /// Held by the chunk being written: chunks of one session take turns, so each is checked
    /// against what the ones before it left of the disk and of its file.
    turn: Arc<tokio::sync::Mutex<()>>,
}

impl Session {
    fn expires_at(&self) -> i64 {
        self.updated_at + SESSION_IDLE_S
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

/// Every upload session, by id.
#[derive(Default)]
pub struct Uploads {
    sessions: Mutex<BTreeMap<String, Session>>,
}

impl Uploads {
    /// The sessions, after dropping those an hour without a request, whatever their state, and
    /// removing what they staged.
    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Session>> {
        let mut sessions = self.sessions.lock().expect("not poisoned");
        let now = now();
        sessions.retain(|_, session| {
            let live = session.expires_at() > now;
            if !live {
                let _ = std::fs::remove_dir_all(&session.dir);
            }
            live
        });
        sessions
    }

    /// Run `change` on the caller's session `upload_id`, under the lock, if it is still open.
    fn change<T>(
        &self,
        caller: &Caller,
        instance_id: &str,
        upload_id: &str,
        change: impl FnOnce(&mut Session) -> Result<T, EngineError>,
    ) -> Result<T, EngineError> {
        let mut sessions = self.lock();
        let session = sessions
            .get_mut(upload_id)
            .filter(|session| session.belongs_to(caller, instance_id, None))
            .ok_or_else(|| {
                super::super::not_found("There is no such upload.")
            })?;
        if !session.open() {
            return Err(conflict("This upload is over."));
        }
        change(session)
    }
}

pub(super) async fn open(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    scope: UploadScope,
) -> InstanceUpload {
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
        dir: staging(engine).join(format!("upload-{upload_id}")),
        files: BTreeMap::new(),
        turn: Arc::default(),
    };
    let response = session.response(&upload_id);
    let ended: Vec<PathBuf> = {
        let mut sessions = engine.uploads.lock();
        let ended = sessions
            .iter_mut()
            .filter(|(_, other)| {
                other.open()
                    && other.belongs_to(caller, instance_id, Some(&scope))
            })
            .map(|(id, other)| {
                other.end(InstanceUploadStatus::Cancelled, id);
                other.dir.clone()
            })
            .collect();
        sessions.insert(upload_id, session);
        ended
    };
    for dir in ended {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
    response
}

pub(super) fn get(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    scope: &UploadScope,
) -> Option<InstanceUpload> {
    engine
        .uploads
        .lock()
        .iter()
        .find(|(_, session)| {
            session.open()
                && session.belongs_to(caller, instance_id, Some(scope))
        })
        .map(|(upload_id, session)| session.response(upload_id))
}

/// Write `bytes` at `offset` of `staged`: a new file at offset 0, otherwise its end.
async fn stage(
    staged: &std::path::Path,
    offset: u64,
    bytes: &[u8],
) -> Result<(), EngineError> {
    let parent = staged.parent().unwrap_or(staged);
    tokio::fs::create_dir_all(parent).await.map_err(internal)?;
    let room = archive::room(parent).map_err(internal)?;
    if bytes.len() as u64 > room {
        return Err(Upload::from(DiskFull {
            needed: Some(bytes.len() as u64),
            room,
        })
        .0);
    }
    let mut file = if offset == 0 {
        tokio::fs::File::create(staged).await
    } else {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(staged)
            .await
    }
    .map_err(internal)?;
    file.write_all(bytes).await.map_err(internal)?;
    file.flush().await.map_err(internal)
}

/// Add a chunk of the file `name`: a path in the instance for `files`, a file name for
/// `content`. Offset 0 starts the file over; any other is where the file ends so far.
pub(super) async fn add_chunk(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
    name: &str,
    offset: u64,
    bytes: &[u8],
) -> Result<InstanceUpload, EngineError> {
    let uploads = &engine.uploads;
    let (turn, scope) =
        uploads.change(caller, instance_id, upload_id, |session| {
            Ok((Arc::clone(&session.turn), session.scope.clone()))
        })?;
    let key = match scope {
        UploadScope::Files => {
            inner_path(kind(engine, instance_id), name).map_err(bridge)?
        }
        UploadScope::Content => sandbox::clean(name)
            .map_err(|error| invalid_input(error.to_string()))?,
    };
    let _turn = turn.lock_owned().await;
    // Read once it is this chunk's turn: what the chunks before it wrote counts.
    let staged = uploads.change(caller, instance_id, upload_id, |session| {
        let size = session.files.get(&key).map(|file| file.size);
        match (offset, size) {
            (0, _) => {}
            (offset, Some(size)) if offset == size => {}
            (_, size) => {
                return Err(conflict(format!(
                    "{key} has {} bytes so far, not {offset}.",
                    size.unwrap_or(0)
                )));
            }
        }
        Ok(session.files.get(&key).map_or_else(
            // Its own folder keeps the name, which content reads its kind from.
            || {
                let file_name = key.rsplit('/').next().unwrap_or_default();
                session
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
        let _ = uploads.change(caller, instance_id, upload_id, |session| {
            session.files.remove(&key);
            Ok(())
        });
        return Err(error);
    }
    let committed = uploads.change(caller, instance_id, upload_id, |session| {
        let now = now();
        session.files.insert(
            key.clone(),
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
pub(super) async fn finalize(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
) -> Result<InstanceUpload, EngineError> {
    // Taken in one step, so a second finalize finds the session over.
    let (scope, files, dir) =
        engine
            .uploads
            .change(caller, instance_id, upload_id, |session| {
                session.status = InstanceUploadStatus::Finalizing;
                session.updated_at = now();
                let files = session
                    .files
                    .iter()
                    .map(|(key, file)| (key.clone(), file.path.clone()))
                    .collect::<Vec<_>>();
                Ok((session.scope.clone(), files, session.dir.clone()))
            })?;
    let result = async {
        match scope {
            UploadScope::Files => {
                place(engine, instance_id, files).await.map_err(bridge)
            }
            UploadScope::Content => {
                for (_, staged) in &files {
                    // Read here: a file the engine cannot read as content is the caller's.
                    let kind = crate::state::instances::commands::infer_project_type_path(staged)
                        .await
                        .map_err(invalid)?;
                    crate::instance::add_project_from_path(
                        engine,
                        instance_id,
                        staged,
                        Some(kind),
                    )
                    .await
                    .map_err(super::super::failed)?;
                }
                Ok(())
            }
        }
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    let status = if result.is_ok() {
        InstanceUploadStatus::Finalized
    } else {
        InstanceUploadStatus::Cancelled
    };
    let response = engine
        .uploads
        .lock()
        .get_mut(upload_id)
        .map(|session| session.end(status, upload_id));
    result?;
    response.ok_or_else(|| super::super::not_found("There is no such upload."))
}

/// Cancel it and remove what it staged. A session being finalized can no longer be cancelled.
pub(super) async fn cancel(
    engine: &Engine,
    caller: &Caller,
    instance_id: &str,
    upload_id: &str,
) -> Result<InstanceUpload, EngineError> {
    let (response, dir) =
        engine
            .uploads
            .change(caller, instance_id, upload_id, |session| {
                let response =
                    session.end(InstanceUploadStatus::Cancelled, upload_id);
                Ok((response, session.dir.clone()))
            })?;
    let _ = tokio::fs::remove_dir_all(dir).await;
    Ok(response)
}
