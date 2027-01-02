//! A Core's big files (`CoreFilesApi`): a backup's zip, a copy of a server's world, its content as
//! a Modrinth pack, and a pack to install. Each takes the caller's session as its bearer, as the
//! RPCs do, or nothing on the local socket.

use std::{
    fmt::Display,
    io::SeekFrom,
    path::PathBuf,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};

use bytes::Bytes;
use futures::{Stream, StreamExt};
use rsfx::http_api::{
    Body, ByteStream, HttpApiBuilder, HttpApp, ServerRequest, WithHeaders,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use super::{Core, api_error, servers::finish_job};
use crate::{
    access::{Caller, activity, local::Local, require_owner},
    backups::records::{self, State as RowState},
    servers::{ServerError, platform, server_rows},
};
use shared::ErrorCode;

rsfx::import!({ Forbidden, NotFound, SessionEnded } from "@amberite/contracts/engine");
rsfx::import!({
    Action, CoreFilesApi, FileFailed, InvalidPack, NoRoomForPack, RangeNotSatisfiable, ServerBusy,
    ServerNotFound, ServerState
} from "@amberite/contracts/core");

use core_files_api::{
    DownloadBackup, DownloadBackupError, DownloadBackupSuccessHeaders,
    DownloadWorld, DownloadWorldError, DownloadWorldSuccessHeaders,
    ExportModpack, ExportModpackError, ExportModpackSuccessHeaders,
    InstallModpack, InstallModpackError,
};

/// The routes under `/files`.
pub fn app(core: Core) -> color_eyre::Result<HttpApp> {
    let (backup, world, export) = (core.clone(), core.clone(), core.clone());
    Ok(HttpApiBuilder::new(CoreFilesApi::api())
        .handle(DownloadBackup, move |request| {
            download_backup(backup.clone(), request)
        })
        .handle(DownloadWorld, move |request| {
            download_world(world.clone(), request)
        })
        .handle(ExportModpack, move |request| {
            export_modpack(export.clone(), request)
        })
        .handle(InstallModpack, move |request| {
            install_modpack(core.clone(), request)
        })
        .build()?)
}

/// The caller, when it owns the Core and `server` exists.
async fn owner<E>(
    core: &Core,
    parts: &axum::http::request::Parts,
    authorization: Option<&str>,
    server: &str,
) -> Result<Caller, E>
where
    E: From<SessionEnded>
        + From<Forbidden>
        + From<ServerNotFound>
        + From<FileFailed>,
{
    let caller = if parts.extensions.get::<Local>().is_some() {
        Caller::Local
    } else {
        core.access
            .authenticate(authorization)
            .await
            .map_err(|error| match error.error {
                ErrorCode::InternalError => E::from(failed(error.description)),
                _ => E::from(SessionEnded {
                    message: error.description,
                }),
            })?
    };
    require_owner(&caller).map_err(|error| {
        E::from(Forbidden {
            message: error.description,
        })
    })?;
    let found = sqlx::query("SELECT 1 FROM servers WHERE id = ?1")
        .bind(server)
        .fetch_optional(&core.db)
        .await
        .map_err(failed)?;
    if found.is_none() {
        return Err(ServerNotFound {
            server_id: server.to_owned(),
        }
        .into());
    }
    Ok(caller)
}

/// The Core could not make or read the file; its log says why.
fn failed(error: impl Display) -> FileFailed {
    tracing::warn!(%error, "a file route failed");
    FileFailed {}
}

/// How a browser saves `name`: an attachment, with what a filename may hold.
fn attachment(name: &str, extension: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("attachment; filename=\"{name}.{extension}\"")
}

/// The first and last byte a `Range` of `bytes=<first>-[<last>]` names in `size` bytes. The
/// route's schema checks the spelling.
fn range(range: &str, size: u64) -> Result<(u64, u64), RangeNotSatisfiable> {
    let unsatisfiable = RangeNotSatisfiable { size };
    let (first, last) = range
        .trim_start_matches("bytes=")
        .split_once('-')
        .ok_or(unsatisfiable.clone())?;
    let first: u64 = first.parse().map_err(|_| unsatisfiable.clone())?;
    let last = match last {
        "" => size.saturating_sub(1),
        last => last
            .parse::<u64>()
            .map_err(|_| unsatisfiable.clone())?
            .min(size.saturating_sub(1)),
    };
    if first >= size || last < first {
        return Err(unsatisfiable);
    }
    Ok((first, last))
}

/// A finished backup's zip, from the byte `Range` asks for.
async fn download_backup(
    core: Core,
    request: ServerRequest<DownloadBackup>,
) -> Result<
    WithHeaders<ByteStream<206>, DownloadBackupSuccessHeaders>,
    DownloadBackupError,
> {
    let (id, backup) = (request.params.server_id, request.params.backup_id);
    let caller = owner::<DownloadBackupError>(
        &core,
        &request.parts,
        request.headers.authorization.as_deref(),
        &id,
    )
    .await?;
    let found = records::backup(&core.db, &id, &backup)
        .await
        .map_err(failed)?
        .filter(|found| found.state == RowState::Done)
        .ok_or_else(|| NotFound {
            message: format!("There is no finished backup {backup}."),
        })?;
    let mut file = tokio::fs::File::open(core.backups.file(&id, &backup))
        .await
        .map_err(failed)?;
    let size = file.metadata().await.map_err(failed)?.len();
    let (first, last) = match &request.headers.range {
        Some(asked) => range(asked, size)?,
        None => (0, size.saturating_sub(1)),
    };
    file.seek(SeekFrom::Start(first)).await.map_err(failed)?;
    // A resumed download is the same download.
    if first == 0 {
        activity::log(
            &core.db,
            &caller,
            Some(&id),
            Action::BackupDownloaded { id: backup },
        )
        .await;
    }
    Ok(WithHeaders {
        body: ByteStream(Body::stream(ReaderStream::new(
            file.take(last + 1 - first),
        ))),
        headers: DownloadBackupSuccessHeaders {
            content_disposition: attachment(&found.name, "zip"),
            content_range: format!("bytes {first}-{last}/{size}"),
        },
    })
}

/// The world and settings as they are now, copied as a backup is (hot when the server runs),
/// streamed, then removed.
async fn download_world(
    core: Core,
    request: ServerRequest<DownloadWorld>,
) -> Result<
    WithHeaders<ByteStream<200>, DownloadWorldSuccessHeaders>,
    DownloadWorldError,
> {
    let id = request.params.server_id;
    let caller = owner::<DownloadWorldError>(
        &core,
        &request.parts,
        request.headers.authorization.as_deref(),
        &id,
    )
    .await?;
    let name = server_name::<DownloadWorldError>(&core, &id).await?;
    let path = core
        .servers
        .paths()
        .backups()
        .join(&id)
        .join(format!("download-{}.zip", Uuid::new_v4()));
    let (state, server) = (Arc::clone(&core.0), id.clone());
    // By itself, as it has to turn saving back on when the caller goes away too.
    let body = tokio::spawn(async move {
        state.backups.snapshot(&server, &path, |_| {}).await?;
        Ok::<_, crate::backups::Error>(temporary(path).await?)
    })
    .await
    .map_err(failed)?
    .map_err(failed)?;
    activity::log(&core.db, &caller, Some(&id), Action::WorldDownloaded {})
        .await;
    Ok(WithHeaders {
        body: ByteStream(body),
        headers: DownloadWorldSuccessHeaders {
            content_disposition: attachment(&name, "zip"),
        },
    })
}

/// The server's content as an `.mrpack`, written to its staging folder, streamed, then removed.
/// A server exports what upstream's export selects by default, with its plugins and its world's
/// datapacks.
async fn export_modpack(
    core: Core,
    request: ServerRequest<ExportModpack>,
) -> Result<
    WithHeaders<ByteStream<200>, ExportModpackSuccessHeaders>,
    ExportModpackError,
> {
    let id = request.params.server_id;
    owner::<ExportModpackError>(
        &core,
        &request.parts,
        request.headers.authorization.as_deref(),
        &id,
    )
    .await?;
    let name = server_name::<ExportModpackError>(&core, &id).await?;
    let staging = core.servers.paths().staging(&id);
    tokio::fs::create_dir_all(&staging).await.map_err(failed)?;
    let path = staging.join(format!("export-{}.mrpack", Uuid::new_v4()));
    let level = copal_files::Folder::open(&core.servers.paths().server(&id))
        .map(|folder| instances::server_files::level_name(&folder))
        .map_err(failed)?;
    let included = engine::instance::DEFAULT_SELECTED_EXPORT_PATH_PREFIXES
        .iter()
        .chain(&["plugins"])
        .map(|path| (*path).to_owned())
        .chain([format!("{level}/datapacks")])
        .collect();
    let exported = engine::instance::export_mrpack(
        &core.engine,
        &id,
        path.clone(),
        included,
        Vec::new(),
        None,
        None,
        None,
    )
    .await;
    if let Err(error) = exported {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(failed(error).into());
    }
    let body = temporary(path).await.map_err(failed)?;
    Ok(WithHeaders {
        body: ByteStream(body),
        headers: ExportModpackSuccessHeaders {
            content_disposition: attachment(&name, "mrpack"),
        },
    })
}

async fn server_name<E: From<ServerNotFound> + From<FileFailed>>(
    core: &Core,
    id: &str,
) -> Result<String, E> {
    Ok(server_rows::get(&core.db, &core.engine, id)
        .await
        .map_err(failed)?
        .ok_or_else(|| ServerNotFound {
            server_id: id.to_owned(),
        })?
        .name)
}

/// Install the `.mrpack` sent over the stopped server, in the background. It is staged in the
/// server's run folder, which the server cannot write, with the disk's free space as its cap.
#[expect(
    clippy::disallowed_methods,
    reason = "the install starts only once all of it is on disk"
)]
async fn install_modpack(
    core: Core,
    request: ServerRequest<InstallModpack>,
) -> Result<(), InstallModpackError> {
    let id = request.params.server_id;
    let caller = owner::<InstallModpackError>(
        &core,
        &request.parts,
        request.headers.authorization.as_deref(),
        &id,
    )
    .await?;
    let busy = |state| ServerBusy {
        server_id: id.clone(),
        state,
    };
    if core.servers.engine_installing(&id) {
        return Err(busy(ServerState::Installing).into());
    }
    let hold = core.servers.hold(&id).map_err(|error| match error {
        ServerError::NotFound(_) => InstallModpackError::from(ServerNotFound {
            server_id: id.clone(),
        }),
        ServerError::AlreadyRunning => busy(ServerState::Running).into(),
        ServerError::CannotTell => busy(ServerState::CannotTell).into(),
        ServerError::Starting => busy(ServerState::Starting).into(),
        ServerError::Installing => busy(ServerState::Installing).into(),
        ServerError::BackingUp => busy(ServerState::BackingUp).into(),
        error => failed(error).into(),
    })?;
    let dir = core.servers.paths().run(&id);
    tokio::fs::create_dir_all(&dir).await.map_err(failed)?;
    let pack = dir.join("upload.mrpack");
    let mut room = engine::disk_room::room(&dir).map_err(failed)?;
    let mut file = tokio::fs::File::create(&pack).await.map_err(failed)?;
    let mut body = request.payload.0;
    while let Some(chunk) = body.chunk().await {
        let chunk = chunk.map_err(|error| InvalidPack {
            detail: error.to_string(),
        })?;
        room = room
            .checked_sub(chunk.len() as u64)
            .ok_or(NoRoomForPack {})?;
        file.write_all(&chunk).await.map_err(failed)?;
    }
    instances::io::finish(&mut file).await.map_err(failed)?;
    drop(file);
    let installed = platform::platform(&core.engine, &id)
        .await
        .map_err(failed)?
        .is_some();
    if installed {
        core.backups.pre_update(&id).await.map_err(failed)?;
    }
    engine::install::install_pack_file(&core.engine, &id, pack)
        .await
        .map_err(|error| InvalidPack {
            detail: api_error(error).description,
        })?;
    activity::log(&core.db, &caller, Some(&id), Action::ContentChanged {})
        .await;
    tokio::spawn(finish_job(Arc::clone(&core.0), hold));
    Ok(())
}

/// The file at `path` as a body that removes it once sent or dropped.
async fn temporary(path: PathBuf) -> std::io::Result<Body> {
    let file = tokio::fs::File::open(&path).await?;
    Ok(Body::stream(Temporary {
        inner: Some(ReaderStream::new(file)),
        path,
    }))
}

struct Temporary {
    inner: Option<ReaderStream<tokio::fs::File>>,
    path: PathBuf,
}

impl Stream for Temporary {
    type Item = std::io::Result<Bytes>;

    fn poll_next(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Self::Item>> {
        match self.inner.as_mut() {
            Some(inner) => inner.poll_next_unpin(cx),
            None => Poll::Ready(None),
        }
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        // Closed first: Windows cannot remove an open file.
        self.inner.take();
        let _ = std::fs::remove_file(&self.path);
    }
}
