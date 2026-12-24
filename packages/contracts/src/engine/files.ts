/**
 * An instance's Files tab and its icon. Shapes follow Modrinth Hosting's files API, which
 * Modrinth's UI reads. Bytes cross as `Uint8Array`: a read streams chunks, and an upload sends its
 * files in chunks, each at the offset it continues from.
 */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { IconConfig } from '@modrinth/content-management'
import { Forbidden, InstanceNotFound, Num, Remote, SessionEnded } from './shared'

export const InstanceFileType = Schema.Literals(['file', 'directory', 'symlink'])
export type InstanceFileType = typeof InstanceFileType.Type

export const InstanceFileItem = Schema.Struct({
	name: Schema.String,
	type: InstanceFileType,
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

// A path in these errors is the one the caller sent, from the instance's folder.

/** The path leaves the instance's folder, or names the folder itself where a file is needed. */
export class InvalidPath extends Schema.TaggedError<InvalidPath>()('InvalidPath', {
	path: Schema.String,
}) {
	override get message(): string {
		return `"${this.path}" does not name a file or folder inside the instance.`
	}
}

export class FileNotFound extends Schema.TaggedError<FileNotFound>()('FileNotFound', {
	path: Schema.String,
}) {
	override get message(): string {
		return `There is no ${this.path}.`
	}
}

/** Something is at the path already, and the call does not replace it. */
export class FileExists extends Schema.TaggedError<FileExists>()('FileExists', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} already exists.`
	}
}

export class FolderNotEmpty extends Schema.TaggedError<FolderNotEmpty>()('FolderNotEmpty', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} is not empty.`
	}
}

/** On a player's instance, `mods/` and installed content belong to the Content tab. */
export class ManagedByContent extends Schema.TaggedError<ManagedByContent>()('ManagedByContent', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} is managed from the Content tab.`
	}
}

/** The path goes through a link, or names something other than a file or folder. */
export class LinkRefused extends Schema.TaggedError<LinkRefused>()('LinkRefused', {
	path: Schema.String,
}) {
	override get message(): string {
		return `Files does not follow links, so it cannot reach ${this.path}.`
	}
}

/** A server's own file, such as `server.properties`, which only an explicit edit replaces. */
export class ServerOwnedFile extends Schema.TaggedError<ServerOwnedFile>()('ServerOwnedFile', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} belongs to the server and is never replaced in bulk. Edit it instead.`
	}
}

/** Another program holds the file. It may pass once that program lets go. */
export class FileBusy extends Schema.TaggedError<FileBusy>()('FileBusy', {
	path: Schema.String,
	cause: Schema.Defect(),
}) {
	override get message(): string {
		return `${this.path} is open in another program. Close it and try again.`
	}
}

export class InvalidArchive extends Schema.TaggedError<InvalidArchive>()('InvalidArchive', {
	path: Schema.String,
	cause: Schema.Defect(),
}) {
	override get message(): string {
		return `${this.path} is not a zip that can be extracted here.`
	}
}

/** In bytes. `needed` is null when the size is not known ahead. */
export class DiskFull extends Schema.TaggedError<DiskFull>()('DiskFull', {
	needed: Schema.NullOr(Num.u64),
	room: Num.u64,
}) {
	override get message(): string {
		return 'There is not enough room on the disk.'
	}
}

/** The upload is not the caller's, or it ended long enough ago that the engine forgot it. */
export class UploadNotFound extends Schema.TaggedError<UploadNotFound>()('UploadNotFound', {
	uploadId: Schema.String,
}) {
	override get message(): string {
		return 'There is no such upload.'
	}
}

/** The upload was finalized or cancelled. */
export class UploadOver extends Schema.TaggedError<UploadOver>()('UploadOver', {
	uploadId: Schema.String,
}) {
	override get message(): string {
		return 'This upload is over.'
	}
}

/** A chunk at an offset other than where its file ends so far. */
export class WrongOffset extends Schema.TaggedError<WrongOffset>()('WrongOffset', {
	path: Schema.String,
	offset: Num.u64,
	size: Num.u64,
}) {
	override get message(): string {
		return `${this.path} has ${this.size} bytes so far, not ${this.offset}.`
	}
}

/** A file the engine cannot read as content. */
export class UnreadableContent extends Schema.TaggedError<UnreadableContent>()(
	'UnreadableContent',
	{ path: Schema.String, reason: Schema.String },
) {
	override get message(): string {
		return this.reason
	}
}

/** The instance has no icon. */
export class NoIcon extends Schema.TaggedError<NoIcon>()('NoIcon', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'This instance has no icon.'
	}
}

/** An image the engine cannot use as an icon. */
export class InvalidIcon extends Schema.TaggedError<InvalidIcon>()('InvalidIcon', {
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

const Instance = { instanceId: Schema.String }
/** A path inside the instance's folder, `/`-separated. */
const Path = { instanceId: Schema.String, path: Schema.String }
const Upload = { instanceId: Schema.String, uploadId: Schema.String }

/** Every instance call can be refused by the host's access check. */
const access = [SessionEnded, Forbidden, InstanceNotFound] as const

/**
 * The Files tab. Each call fails only with its own errors; anything else is a defect. An engine
 * answers each for the instance's kind (`InstanceKind`), and both kinds do all of them.
 */
export const InstanceFileRpcs = RpcGroup.make(
	/** A folder's entries; `path` is `""` for the instance's own folder. */
	Rpc.make('ListInstanceFiles', {
		payload: Path,
		success: Schema.Array(InstanceFileItem),
		error: Schema.Union([...access, InvalidPath, FileNotFound]),
	}).annotate(Remote, true),
	/** The file's bytes, in chunks. */
	Rpc.make('ReadInstanceFile', {
		payload: Path,
		success: Schema.Uint8Array,
		error: Schema.Union([...access, InvalidPath, FileNotFound, LinkRefused, FileBusy]),
		stream: true,
	}).annotate(Remote, true),
	Rpc.make('WriteInstanceFile', {
		payload: {
			...Path,
			/** Refuses to replace a file already there. */
			createOnly: Schema.Boolean,
			bytes: Schema.Uint8Array,
		},
		error: Schema.Union([
			...access,
			InvalidPath,
			FileExists,
			ManagedByContent,
			LinkRefused,
			FileBusy,
		]),
	}).annotate(Remote, true),
	Rpc.make('CreateInstanceDirectory', {
		payload: Path,
		error: Schema.Union([...access, InvalidPath, ManagedByContent, LinkRefused, FileBusy]),
	}).annotate(Remote, true),
	/** Renames or moves; refused when something is at `destination` already. */
	Rpc.make('MoveInstanceFile', {
		payload: { ...Instance, source: Schema.String, destination: Schema.String },
		error: Schema.Union([
			...access,
			InvalidPath,
			FileNotFound,
			FileExists,
			ManagedByContent,
			LinkRefused,
			FileBusy,
		]),
	}).annotate(Remote, true),
	Rpc.make('DeleteInstanceFile', {
		payload: {
			...Path,
			/** Deletes a folder that is not empty. */
			recursive: Schema.Boolean,
		},
		error: Schema.Union([
			...access,
			InvalidPath,
			FileNotFound,
			FolderNotEmpty,
			ManagedByContent,
			LinkRefused,
			FileBusy,
		]),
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
		error: Schema.Union([
			...access,
			InvalidPath,
			FileNotFound,
			ManagedByContent,
			LinkRefused,
			FileBusy,
			InvalidArchive,
			DiskFull,
		]),
	}).annotate(Remote, true),
	/** What is at `path`, without following a link there. */
	Rpc.make('StatInstanceFile', {
		payload: Path,
		success: InstanceFileStat,
		error: Schema.Union([...access, InvalidPath, FileNotFound]),
	}).annotate(Remote, true),
	/** Writes a new zip of a folder, or of some paths in one folder, skipping links. */
	Rpc.make('ZipInstanceFiles', {
		payload: { ...Instance, request: InstanceZipRequest },
		error: Schema.Union([
			...access,
			InvalidPath,
			FileNotFound,
			FileExists,
			ManagedByContent,
			LinkRefused,
			ServerOwnedFile,
			FileBusy,
		]),
	}).annotate(Remote, true),
)

/** Uploads: files staged outside the instance, then put in place together. */
export const InstanceUploadRpcs = RpcGroup.make(
	/**
	 * Opens an upload for the caller, ending any open one they had in its scope. Files wait outside
	 * the instance until it is finalized.
	 */
	Rpc.make('OpenInstanceUpload', {
		payload: { ...Instance, scope: UploadScope },
		success: InstanceUpload,
		error: Schema.Union([...access]),
	}).annotate(Remote, true),
	/** The caller's open upload in a scope, if any. */
	Rpc.make('GetInstanceUpload', {
		payload: { ...Instance, scope: UploadScope },
		success: Schema.NullOr(InstanceUpload),
		error: Schema.Union([...access]),
	}).annotate(Remote, true),
	/**
	 * Adds a chunk of a file: `path` is where it goes for `files`, its file name for `content`.
	 * Offset 0 starts the file over; any other offset must be where the file ends so far.
	 */
	Rpc.make('AddInstanceUploadChunk', {
		payload: { ...Upload, path: Schema.String, offset: Num.u64, bytes: Schema.Uint8Array },
		success: InstanceUpload,
		error: Schema.Union([
			...access,
			UploadNotFound,
			UploadOver,
			WrongOffset,
			InvalidPath,
			DiskFull,
		]),
	}).annotate(Remote, true),
	/** Puts every file in place, never over a Core's own files; content goes through the instance's content. */
	Rpc.make('FinalizeInstanceUpload', {
		payload: Upload,
		success: InstanceUpload,
		error: Schema.Union([
			...access,
			UploadNotFound,
			UploadOver,
			ManagedByContent,
			LinkRefused,
			ServerOwnedFile,
			FileBusy,
			UnreadableContent,
		]),
	}).annotate(Remote, true),
	Rpc.make('CancelInstanceUpload', {
		payload: Upload,
		success: InstanceUpload,
		error: Schema.Union([...access, UploadNotFound, UploadOver]),
	}).annotate(Remote, true),
)

/** The instance's icon. Both kinds keep one. */
export const InstanceIconRpcs = RpcGroup.make(
	/** The instance's icon as a PNG, up to 512x512. */
	Rpc.make('GetInstanceIcon', {
		payload: Instance,
		success: Schema.Uint8Array,
		error: Schema.Union([...access, NoIcon]),
	}).annotate(Remote, true),
	/** A PNG, JPEG, GIF or WebP image. Clears the icon editor's settings. */
	Rpc.make('SetInstanceIcon', {
		payload: { ...Instance, image: Schema.Uint8Array },
		error: Schema.Union([...access, InvalidIcon]),
	}).annotate(Remote, true),
	/** An icon made in the icon editor, kept with the settings it was made from. */
	Rpc.make('SetEditedInstanceIcon', {
		payload: { ...Instance, config: IconConfig, image: Schema.Uint8Array },
		error: Schema.Union([...access, InvalidIcon]),
	}).annotate(Remote, true),
	Rpc.make('RemoveInstanceIcon', {
		payload: Instance,
		error: Schema.Union([...access, NoIcon]),
	}).annotate(Remote, true),
)
