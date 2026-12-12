/**
 * An instance's Files tab and its icon. Shapes follow Modrinth Hosting's files API, which
 * Modrinth's UI reads. Bytes cross as `Uint8Array`: a read streams chunks, and an upload sends its
 * files in chunks, each at the offset it continues from.
 */
import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import { IconConfig } from '../generated/modrinth-content-management'
import { EngineError, Num, Remote } from './shared'

export const InstanceFileItem = Schema.Struct({
	name: Schema.String,
	type: Schema.Literals(['file', 'directory', 'symlink']),
	path: Schema.String,
	/** Unix seconds. */
	modified: Num.u64,
	created: Num.u64,
	size: Schema.NullOr(Num.u64),
	count: Schema.NullOr(Num.u64),
	readOnly: Schema.Boolean,
})
export type InstanceFileItem = typeof InstanceFileItem.Type

export const InstanceFileKind = Schema.Literals(['regular', 'directory', 'symlink', 'other'])
export type InstanceFileKind = typeof InstanceFileKind.Type

export const InstanceFileStat = Schema.Struct({
	name: Schema.String,
	/** From the instance's folder, with a leading `/`. */
	full_path: Schema.String,
	size_bytes: Num.u64,
	type: InstanceFileKind,
	mtime: Schema.DateTimeUtc,
	ctime: Schema.DateTimeUtc,
})
export type InstanceFileStat = typeof InstanceFileStat.Type

export const ExtractDryRunResult = Schema.Struct({
	modpack_name: Schema.NullOr(Schema.String),
	conflicting_files: Schema.Array(Schema.String),
})
export type ExtractDryRunResult = typeof ExtractDryRunResult.Type

/** A folder, zipped into `<path>.zip`, or `include`'s names inside `parent`, zipped into `target`. */
export const InstanceZipRequest = Schema.Union([
	Schema.Struct({ target_type: Schema.Literal('Directory'), path: Schema.String }),
	Schema.Struct({
		target_type: Schema.Literal('ManyPaths'),
		parent: Schema.String,
		include: Schema.Array(Schema.String),
		target: Schema.String,
	}),
])
export type InstanceZipRequest = typeof InstanceZipRequest.Type

/** Content goes through the instance's content; files land where they are put. */
export const UploadScope = Schema.Literals(['content', 'files'])
export type UploadScope = typeof UploadScope.Type

export const InstanceUploadStatus = Schema.Literals([
	'active',
	'uploading',
	'finalizing',
	'cancelled',
	'finalized',
])
export type InstanceUploadStatus = typeof InstanceUploadStatus.Type

/** An upload session. Times are Unix seconds. */
export const InstanceUpload = Schema.Struct({
	upload_id: Schema.String,
	status: InstanceUploadStatus,
	created_at: Num.i64,
	updated_at: Num.i64,
	last_upload_at: Schema.NullOr(Num.i64),
	expires_at: Num.i64,
	entry_count: Num.u32,
	uploaded_byte_count: Num.u64,
})
export type InstanceUpload = typeof InstanceUpload.Type

const Instance = { instanceId: Schema.String }
/** A path inside the instance's folder, `/`-separated. */
const Path = { instanceId: Schema.String, path: Schema.String }
const Upload = { instanceId: Schema.String, uploadId: Schema.String }

export const FileRpcs = RpcGroup.make(
	/** A folder's entries; `path` is `""` for the instance's own folder. */
	Rpc.make('ListInstanceFiles', {
		payload: Path,
		success: Schema.Array(InstanceFileItem),
		error: EngineError,
	}).annotate(Remote, true),
	/** The file's bytes, in chunks. */
	Rpc.make('ReadInstanceFile', {
		payload: Path,
		success: Schema.Uint8Array,
		error: EngineError,
		stream: true,
	}).annotate(Remote, true),
	Rpc.make('WriteInstanceFile', {
		payload: {
			...Path,
			/** Refuses to replace a file already there. */
			createOnly: Schema.Boolean,
			bytes: Schema.Uint8Array,
		},
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('CreateInstanceDirectory', { payload: Path, error: EngineError }).annotate(Remote, true),
	/** Renames or moves; refused when something is at `destination` already. */
	Rpc.make('MoveInstanceFile', {
		payload: { ...Instance, source: Schema.String, destination: Schema.String },
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('DeleteInstanceFile', {
		payload: {
			...Path,
			/** Deletes a folder that is not empty. */
			recursive: Schema.Boolean,
		},
		error: EngineError,
	}).annotate(Remote, true),
	/**
	 * Extracts a zip into `target`, its own folder when null. A dry run extracts nothing and
	 * answers which files it would replace; a real run answers null.
	 */
	Rpc.make('ExtractInstanceZip', {
		payload: {
			...Path,
			target: Schema.NullOr(Schema.String),
			overrideConflicts: Schema.Boolean,
			dryRun: Schema.Boolean,
		},
		success: Schema.NullOr(ExtractDryRunResult),
		error: EngineError,
	}).annotate(Remote, true),
	/** What is at `path`, without following a link there. */
	Rpc.make('StatInstanceFile', {
		payload: Path,
		success: InstanceFileStat,
		error: EngineError,
	}).annotate(Remote, true),
	/** Writes a zip of a folder, or of some paths in one folder, skipping links. */
	Rpc.make('ZipInstanceFiles', {
		payload: { ...Instance, request: InstanceZipRequest },
		error: EngineError,
	}).annotate(Remote, true),
	/**
	 * Opens an upload for the caller, ending any open one they had in its scope. Files wait outside
	 * the instance until it is finalized.
	 */
	Rpc.make('OpenInstanceUpload', {
		payload: { ...Instance, scope: UploadScope },
		success: InstanceUpload,
		error: EngineError,
	}).annotate(Remote, true),
	/** The caller's open upload in a scope, if any. */
	Rpc.make('GetInstanceUpload', {
		payload: { ...Instance, scope: UploadScope },
		success: Schema.NullOr(InstanceUpload),
		error: EngineError,
	}).annotate(Remote, true),
	/**
	 * Adds a chunk of a file: `path` is where it goes for `files`, its file name for `content`.
	 * Offset 0 starts the file over; any other offset must be where the file ends so far.
	 */
	Rpc.make('AddInstanceUploadChunk', {
		payload: { ...Upload, path: Schema.String, offset: Num.u64, bytes: Schema.Uint8Array },
		success: InstanceUpload,
		error: EngineError,
	}).annotate(Remote, true),
	/** Puts every file in place, never over a Core's own files; content goes through the instance's content. */
	Rpc.make('FinalizeInstanceUpload', {
		payload: Upload,
		success: InstanceUpload,
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('CancelInstanceUpload', {
		payload: Upload,
		success: InstanceUpload,
		error: EngineError,
	}).annotate(Remote, true),
	/** The instance's icon as a PNG, up to 512x512. */
	Rpc.make('GetInstanceIcon', {
		payload: Instance,
		success: Schema.Uint8Array,
		error: EngineError,
	}).annotate(Remote, true),
	/** A PNG, JPEG, GIF or WebP image. Clears the icon editor's settings. */
	Rpc.make('SetInstanceIcon', {
		payload: { ...Instance, image: Schema.Uint8Array },
		error: EngineError,
	}).annotate(Remote, true),
	/** An icon made in the icon editor, kept with the settings it was made from. */
	Rpc.make('SetEditedInstanceIcon', {
		payload: { ...Instance, config: IconConfig, image: Schema.Uint8Array },
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('RemoveInstanceIcon', { payload: Instance, error: EngineError }).annotate(Remote, true),
)
