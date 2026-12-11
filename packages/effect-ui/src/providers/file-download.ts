import { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

/**
 * A file of a server to save on this computer: `url` is the Core's download route, through the
 * App's Core proxy, which adds this device's session (`Cores.downloadUrl`).
 */
export const FileDownload = Schema.Struct({
	type: Schema.Literals(['server-file', 'server-backup', 'server-world', 'server-mrpack']),
	url: Schema.String,
	filename: Schema.String,
	serverId: Schema.String,
	serverName: Schema.optional(Schema.String),
})
export type FileDownload = typeof FileDownload.Type

export interface FileDownloadProvider {
	readonly download: (file: FileDownload) => Effect.Effect<boolean, ApiCallError>
}

export class FileDownloadService extends Context.Service<
	FileDownloadService,
	FileDownloadProvider
>()('ui/FileDownload') {}

/** Saves a Core file download to disk (`injectFileDownload().download`). */
export class DownloadFile extends Command.Service<DownloadFile>()('ui/file-download/DownloadFile', {
	args: FileDownload,
	success: Schema.Boolean,
	error: ApiCallError,
}) {}
