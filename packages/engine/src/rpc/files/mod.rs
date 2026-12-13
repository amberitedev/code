//! The Files tab, through [`sandboxed`], its uploads, and the instance's icon.

mod sandboxed;
mod uploads;

use std::io::Read;

use futures::{Stream, StreamExt, stream};
use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use rsfx::schema::Uint8Array;

pub use self::uploads::Uploads;
use super::engine_rpcs::{
    AddInstanceUploadChunk, CancelInstanceUpload, CreateInstanceDirectory,
    CreateInstanceDirectoryError, DeleteInstanceFile, DeleteInstanceFileError,
    ExtractInstanceZip, ExtractInstanceZipError, FinalizeInstanceUpload,
    GetInstanceIcon, GetInstanceUpload, ListInstanceFiles,
    ListInstanceFilesError, MoveInstanceFile, MoveInstanceFileError,
    OpenInstanceUpload, ReadInstanceFile, ReadInstanceFileError,
    RemoveInstanceIcon, SetEditedInstanceIcon, SetInstanceIcon,
    StatInstanceFile, StatInstanceFileError, WriteInstanceFile,
    WriteInstanceFileError, ZipInstanceFiles, ZipInstanceFilesError,
};
use super::shared::{modrinth, to_wire};
use super::{
    EngineError, EngineRpcs, Handlers, failed, invalid, not_found, streams,
    unary,
};
use crate::instance;

import!({
    DiskFull, ExtractDryRunResult, FileBusy, FileExists, FileNotFound, FolderNotEmpty,
    InstanceNotFound, InvalidArchive, InvalidPath, LinkRefused, ManagedByContent,
    ServerOwnedFile, InstanceFileItem, InstanceFileKind, InstanceFileStat, InstanceUpload,
    InstanceUploadStatus, InstanceZipRequest, UploadScope,
} from "@amberite/contracts/engine");

type Answer<T> = Result<<T as rsfx::rpc::Rpc>::Success, EngineError>;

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

fn no_icon() -> EngineError {
    not_found("This instance has no icon.")
}

impl Handlers {
    async fn list_instance_files(
        &self,
        ListInstanceFiles { instance_id, path }: ListInstanceFiles,
        call: RpcContext,
    ) -> Result<Vec<InstanceFileItem>, Failure<ListInstanceFilesError>> {
        self.on_instance(&call, &instance_id).await?;
        let items = sandboxed::list(&self.engine, &instance_id, &path).await?;
        to_wire(&items).map_err(|error| sandboxed::die(format!("{error:?}")))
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
            sandboxed::open_file(&rpc.engine, &instance_id, &path).await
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
        sandboxed::write(
            &self.engine,
            &instance_id,
            &path,
            bytes.0,
            create_only,
        )
        .await
    }

    async fn create_instance_directory(
        &self,
        CreateInstanceDirectory { instance_id, path }: CreateInstanceDirectory,
        call: RpcContext,
    ) -> Result<(), Failure<CreateInstanceDirectoryError>> {
        self.on_instance(&call, &instance_id).await?;
        sandboxed::create_directory(&self.engine, &instance_id, &path).await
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
        sandboxed::rename(&self.engine, &instance_id, &source, &destination)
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
        sandboxed::delete(&self.engine, &instance_id, &path, recursive).await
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
        sandboxed::extract(
            &self.engine,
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
        sandboxed::stat(&self.engine, &instance_id, &path).await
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
        sandboxed::zip(&self.engine, &instance_id, request).await
    }

    async fn open_instance_upload(
        &self,
        OpenInstanceUpload { instance_id, scope }: OpenInstanceUpload,
        call: RpcContext,
    ) -> Result<InstanceUpload, EngineError> {
        let caller = self.instance(&call, &instance_id).await?;
        Ok(uploads::open(&self.engine, &caller, &instance_id, scope).await)
    }

    async fn get_instance_upload(
        &self,
        GetInstanceUpload { instance_id, scope }: GetInstanceUpload,
        call: RpcContext,
    ) -> Answer<GetInstanceUpload> {
        let caller = self.instance(&call, &instance_id).await?;
        Ok(uploads::get(&self.engine, &caller, &instance_id, &scope))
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
    ) -> Result<InstanceUpload, EngineError> {
        let caller = self.instance(&call, &instance_id).await?;
        uploads::add_chunk(
            &self.engine,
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
    ) -> Result<InstanceUpload, EngineError> {
        let caller = self.instance(&call, &instance_id).await?;
        uploads::finalize(&self.engine, &caller, &instance_id, &upload_id).await
    }

    async fn cancel_instance_upload(
        &self,
        CancelInstanceUpload {
            instance_id,
            upload_id,
        }: CancelInstanceUpload,
        call: RpcContext,
    ) -> Result<InstanceUpload, EngineError> {
        let caller = self.instance(&call, &instance_id).await?;
        uploads::cancel(&self.engine, &caller, &instance_id, &upload_id).await
    }

    async fn get_instance_icon(
        &self,
        GetInstanceIcon { instance_id }: GetInstanceIcon,
        call: RpcContext,
    ) -> Answer<GetInstanceIcon> {
        self.instance(&call, &instance_id).await?;
        instance::read_icon(&self.engine, &instance_id)
            .await
            .map_err(failed)?
            .map(Uint8Array)
            .ok_or_else(no_icon)
    }

    async fn set_instance_icon(
        &self,
        SetInstanceIcon { instance_id, image }: SetInstanceIcon,
        call: RpcContext,
    ) -> Answer<SetInstanceIcon> {
        self.instance(&call, &instance_id).await?;
        instance::edit_icon_image(&self.engine, &instance_id, image.0, None)
            .await
            .map_err(invalid)
    }

    async fn set_edited_instance_icon(
        &self,
        SetEditedInstanceIcon {
            instance_id,
            config,
            image,
        }: SetEditedInstanceIcon,
        call: RpcContext,
    ) -> Answer<SetEditedInstanceIcon> {
        self.instance(&call, &instance_id).await?;
        instance::edit_icon_image(
            &self.engine,
            &instance_id,
            image.0,
            Some(modrinth(&config)),
        )
        .await
        .map_err(invalid)
    }

    async fn remove_instance_icon(
        &self,
        RemoveInstanceIcon { instance_id }: RemoveInstanceIcon,
        call: RpcContext,
    ) -> Answer<RemoveInstanceIcon> {
        self.instance(&call, &instance_id).await?;
        if instance::remove_icon(&self.engine, &instance_id)
            .await
            .map_err(failed)?
        {
            Ok(())
        } else {
            Err(no_icon())
        }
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
        Ok(Err(error)) => Some((Err(sandboxed::die(error)), None)),
        Err(error) => Some((Err(sandboxed::die(error)), None)),
    }
}
