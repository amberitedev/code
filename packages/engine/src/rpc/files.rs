//! The Files tab, its uploads, and the instance's icon.

use std::io::Read;
use std::path::PathBuf;

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use rsfx::schema::Uint8Array;

use super::engine_rpcs::{
    AddInstanceUploadChunk, AddInstanceUploadChunkError, CancelInstanceUpload,
    CancelInstanceUploadError, CreateInstanceDirectory,
    CreateInstanceDirectoryError, DeleteInstanceFile, DeleteInstanceFileError,
    ExtractInstanceZip, ExtractInstanceZipError, FinalizeInstanceUpload,
    FinalizeInstanceUploadError, GetInstanceIcon, GetInstanceIconError,
    GetInstanceUpload, GetInstanceUploadError, ListInstanceFiles,
    ListInstanceFilesError, MoveInstanceFile, MoveInstanceFileError,
    OpenInstanceUpload, OpenInstanceUploadError, ReadInstanceFile,
    ReadInstanceFileError, RemoveInstanceIcon, RemoveInstanceIconError,
    SetEditedInstanceIcon, SetEditedInstanceIconError, SetInstanceIcon,
    SetInstanceIconError, StatInstanceFile, StatInstanceFileError,
    WriteInstanceFile, WriteInstanceFileError, ZipInstanceFiles,
    ZipInstanceFilesError,
};
use super::shared::{die, fail};
use super::{EngineRpcs, Handlers, defect, reason, streams, unary};
use crate::instance;
use crate::instances::IconError;
use crate::instances::content::{ProjectTypeError, infer_project_type_path};

import!({
    ExtractDryRunResult, InstanceFileItem, InstanceFileStat, InstanceUpload, InvalidIcon, NoIcon,
    UnreadableContent, UploadScope,
} from "@amberite/contracts/engine");

/// How much of a file each item of [`ReadInstanceFile`] carries.
const READ_CHUNK: usize = 256 * 1024;

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = unary!(
        builder,
        rpc,
        [
            list_instance_files,
            write_instance_file,
            create_instance_directory,
            move_instance_file,
            delete_instance_file,
            extract_instance_zip,
            stat_instance_file,
            zip_instance_files,
            open_instance_upload,
            get_instance_upload,
            add_instance_upload_chunk,
            finalize_instance_upload,
            cancel_instance_upload,
            get_instance_icon,
            set_instance_icon,
            set_edited_instance_icon,
            remove_instance_icon,
        ]
    );
    streams!(builder, rpc, [read_instance_file])
}

impl Handlers {
    async fn list_instance_files(
        &self,
        ListInstanceFiles { instance_id, path }: ListInstanceFiles,
        call: RpcContext,
    ) -> Result<Vec<InstanceFileItem>, Failure<ListInstanceFilesError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine.files.list(&instance_id, &path).await
    }

    fn read_instance_file(
        &self,
        ReadInstanceFile { instance_id, path }: ReadInstanceFile,
        call: RpcContext,
    ) -> impl Stream<Item = Result<Uint8Array, Failure<ReadInstanceFileError>>>
    + Send
    + use<> {
        let rpc = self.clone();
        let opened = async move {
            rpc.on_instance(&call, &instance_id).await?;
            rpc.engine.files.open_file(&instance_id, &path).await
        };
        stream::once(opened).flat_map(|opened| match opened {
            Ok(file) => stream::unfold(Some(file), read_chunk).left_stream(),
            Err(error) => stream::iter([Err(error)]).right_stream(),
        })
    }

    async fn write_instance_file(
        &self,
        WriteInstanceFile {
            instance_id,
            path,
            create_only,
            bytes,
        }: WriteInstanceFile,
        call: RpcContext,
    ) -> Result<(), Failure<WriteInstanceFileError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine
            .files
            .write(&instance_id, &path, bytes.0, create_only)
            .await
    }

    async fn create_instance_directory(
        &self,
        CreateInstanceDirectory { instance_id, path }: CreateInstanceDirectory,
        call: RpcContext,
    ) -> Result<(), Failure<CreateInstanceDirectoryError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine
            .files
            .create_directory(&instance_id, &path)
            .await
    }

    async fn move_instance_file(
        &self,
        MoveInstanceFile {
            instance_id,
            source,
            destination,
        }: MoveInstanceFile,
        call: RpcContext,
    ) -> Result<(), Failure<MoveInstanceFileError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine
            .files
            .rename(&instance_id, &source, &destination)
            .await
    }

    async fn delete_instance_file(
        &self,
        DeleteInstanceFile {
            instance_id,
            path,
            recursive,
        }: DeleteInstanceFile,
        call: RpcContext,
    ) -> Result<(), Failure<DeleteInstanceFileError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine
            .files
            .delete(&instance_id, &path, recursive)
            .await
    }

    async fn extract_instance_zip(
        &self,
        ExtractInstanceZip {
            instance_id,
            path,
            target,
            override_conflicts,
            dry_run,
        }: ExtractInstanceZip,
        call: RpcContext,
    ) -> Result<Option<ExtractDryRunResult>, Failure<ExtractInstanceZipError>>
    {
        self.on_instance(&call, &instance_id).await?;
        self.engine
            .files
            .extract(
                &instance_id,
                &path,
                target.as_deref(),
                override_conflicts,
                dry_run,
            )
            .await
    }

    async fn stat_instance_file(
        &self,
        StatInstanceFile { instance_id, path }: StatInstanceFile,
        call: RpcContext,
    ) -> Result<InstanceFileStat, Failure<StatInstanceFileError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine.files.stat(&instance_id, &path).await
    }

    async fn zip_instance_files(
        &self,
        ZipInstanceFiles {
            instance_id,
            request,
        }: ZipInstanceFiles,
        call: RpcContext,
    ) -> Result<(), Failure<ZipInstanceFilesError>> {
        self.on_instance(&call, &instance_id).await?;
        self.engine.files.zip(&instance_id, request).await
    }

    async fn open_instance_upload(
        &self,
        OpenInstanceUpload { instance_id, scope }: OpenInstanceUpload,
        call: RpcContext,
    ) -> Result<InstanceUpload, Failure<OpenInstanceUploadError>> {
        let caller = self.on_existing_instance(&call, &instance_id).await?;
        self.engine.uploads.open(&caller, &instance_id, scope).await
    }

    async fn get_instance_upload(
        &self,
        GetInstanceUpload { instance_id, scope }: GetInstanceUpload,
        call: RpcContext,
    ) -> Result<Option<InstanceUpload>, Failure<GetInstanceUploadError>> {
        let caller = self.on_existing_instance(&call, &instance_id).await?;
        Ok(self
            .engine
            .uploads
            .current(&caller, &instance_id, &scope)
            .await)
    }

    async fn add_instance_upload_chunk(
        &self,
        AddInstanceUploadChunk {
            instance_id,
            upload_id,
            path,
            offset,
            bytes,
        }: AddInstanceUploadChunk,
        call: RpcContext,
    ) -> Result<InstanceUpload, Failure<AddInstanceUploadChunkError>> {
        let caller = self.on_instance(&call, &instance_id).await?;
        self.engine
            .uploads
            .add_chunk(
                &self.engine.files,
                &caller,
                &instance_id,
                &upload_id,
                &path,
                offset,
                &bytes.0,
            )
            .await
    }

    async fn finalize_instance_upload(
        &self,
        FinalizeInstanceUpload {
            instance_id,
            upload_id,
        }: FinalizeInstanceUpload,
        call: RpcContext,
    ) -> Result<InstanceUpload, Failure<FinalizeInstanceUploadError>> {
        let caller = self.on_instance(&call, &instance_id).await?;
        self.engine
            .uploads
            .finalize(&caller, &instance_id, &upload_id, |scope, staged| {
                self.put_in_place(&instance_id, scope, staged)
            })
            .await
    }

    /// Files go where their names say, unless the instance's kind refuses one; content goes
    /// through the instance's content.
    async fn put_in_place(
        &self,
        instance_id: &str,
        scope: UploadScope,
        staged: Vec<(String, PathBuf)>,
    ) -> Result<(), Failure<FinalizeInstanceUploadError>> {
        if scope == UploadScope::Files {
            return self.engine.files.place(instance_id, staged).await;
        }
        for (name, path) in staged {
            // Read here: a file the engine cannot read as content is the caller's.
            let kind =
                infer_project_type_path(&path).await.map_err(|error| {
                    match error {
                        ProjectTypeError::Io(error) => defect(error),
                        unreadable => fail(UnreadableContent {
                            path: name,
                            reason: reason(&crate::Error::from(unreadable)),
                        }),
                    }
                })?;
            instance::add_project_from_path(
                &self.engine,
                instance_id,
                &path,
                Some(kind),
            )
            .await
            .map_err(defect)?;
        }
        Ok(())
    }

    async fn cancel_instance_upload(
        &self,
        CancelInstanceUpload {
            instance_id,
            upload_id,
        }: CancelInstanceUpload,
        call: RpcContext,
    ) -> Result<InstanceUpload, Failure<CancelInstanceUploadError>> {
        let caller = self.on_instance(&call, &instance_id).await?;
        self.engine
            .uploads
            .cancel(&caller, &instance_id, &upload_id)
            .await
    }

    async fn get_instance_icon(
        &self,
        GetInstanceIcon { instance_id }: GetInstanceIcon,
        call: RpcContext,
    ) -> Result<Uint8Array, Failure<GetInstanceIconError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::read_icon(&self.engine, &instance_id)
            .await
            .map_err(defect)?
            .map(Uint8Array)
            .ok_or_else(|| fail(NoIcon { instance_id }))
    }

    async fn set_instance_icon(
        &self,
        SetInstanceIcon { instance_id, image }: SetInstanceIcon,
        call: RpcContext,
    ) -> Result<(), Failure<SetInstanceIconError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::edit_icon_image(&self.engine, &instance_id, image.0, None)
            .await
            .map_err(invalid_icon)
    }

    async fn set_edited_instance_icon(
        &self,
        SetEditedInstanceIcon {
            instance_id,
            config,
            image,
        }: SetEditedInstanceIcon,
        call: RpcContext,
    ) -> Result<(), Failure<SetEditedInstanceIconError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        instance::edit_icon_image(
            &self.engine,
            &instance_id,
            image.0,
            Some(config),
        )
        .await
        .map_err(invalid_icon)
    }

    async fn remove_instance_icon(
        &self,
        RemoveInstanceIcon { instance_id }: RemoveInstanceIcon,
        call: RpcContext,
    ) -> Result<(), Failure<RemoveInstanceIconError>> {
        self.on_existing_instance(&call, &instance_id).await?;
        if instance::remove_icon(&self.engine, &instance_id)
            .await
            .map_err(defect)?
        {
            Ok(())
        } else {
            Err(fail(NoIcon { instance_id }))
        }
    }
}

/// An image the engine refused is the caller's; any other failure is a defect.
fn invalid_icon<E: From<InvalidIcon>>(error: crate::Error) -> Failure<E> {
    match error.downcast_ref::<IconError>() {
        Some(icon) if icon.is_refusal() => fail(InvalidIcon {
            reason: reason(&error),
        }),
        _ => defect(error),
    }
}

/// The next chunk of `file`, read on a blocking thread; the stream ends with the file.
async fn read_chunk(
    file: Option<std::fs::File>,
) -> Option<(
    Result<Uint8Array, Failure<ReadInstanceFileError>>,
    Option<std::fs::File>,
)> {
    let mut file = file?;
    let read = tokio::task::spawn_blocking(move || {
        let mut chunk = Vec::with_capacity(READ_CHUNK);
        (&mut file)
            .take(READ_CHUNK as u64)
            .read_to_end(&mut chunk)
            .map(|_| (chunk, file))
    })
    .await;
    match read {
        Ok(Ok((chunk, _))) if chunk.is_empty() => None,
        Ok(Ok((chunk, file))) => Some((Ok(Uint8Array(chunk)), Some(file))),
        Ok(Err(error)) => Some((Err(die(error)), None)),
        Err(error) => Some((Err(die(error)), None)),
    }
}
