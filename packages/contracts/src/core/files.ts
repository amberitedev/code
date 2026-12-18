/**
 * A Core's big files, over HTTP so a browser can fetch one with a plain link: a backup, a copy of
 * a server's world, its content as a Modrinth pack, and a pack to install. Each takes the
 * caller's session as its bearer, as the RPCs do, and answers the owner only.
 */
import * as Schema from 'effect/Schema'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { Forbidden, NotFound, Num, SessionEnded } from '../engine/shared'
import { ServerBusy, ServerNotFound } from './shared'

/** A download's `Range` starts past the file's end. */
export class RangeNotSatisfiable extends Schema.TaggedError<RangeNotSatisfiable>()(
	'RangeNotSatisfiable',
	{ size: Num.u64 },
) {
	override get message(): string {
		return `The file has only ${this.size} bytes.`
	}
}

/** The pack does not fit on the Core's disk. */
export class NoRoomForPack extends Schema.TaggedError<NoRoomForPack>()('NoRoomForPack', {}) {
	override get message(): string {
		return "The pack does not fit on the Core's disk."
	}
}

/** The upload is not a pack the Core can install. */
export class InvalidPack extends Schema.TaggedError<InvalidPack>()('InvalidPack', {
	detail: Schema.String,
}) {
	override get message(): string {
		return `That is not a pack this server can install: ${this.detail}`
	}
}

/** The file could not be made or read. The Core's log says why. */
export class FileFailed extends Schema.TaggedError<FileFailed>()('FileFailed', {}) {
	override get message(): string {
		return 'The Core could not make the file. Its log says why.'
	}
}

const sessionEnded = SessionEnded.pipe(HttpApiSchema.status(401))
const forbidden = Forbidden.pipe(HttpApiSchema.status(403))
const serverNotFound = ServerNotFound.pipe(HttpApiSchema.status(404))
const notFound = NotFound.pipe(HttpApiSchema.status(404))
const serverBusy = ServerBusy.pipe(HttpApiSchema.status(409))
const rangeNotSatisfiable = RangeNotSatisfiable.pipe(HttpApiSchema.status(416))
const noRoomForPack = NoRoomForPack.pipe(HttpApiSchema.status(507))
const invalidPack = InvalidPack.pipe(HttpApiSchema.status(400))
const fileFailed = FileFailed.pipe(HttpApiSchema.status(500))

/** `Bearer <session token>`. */
const Session = Schema.Struct({ authorization: Schema.optionalKey(Schema.String) })

const ServerParams = Schema.Struct({ serverId: Schema.String })

/** A file to save, named for the browser. */
const download = (status: 200 | 206, headers: Record<string, Schema.Top> = {}) =>
	HttpApiSchema.WithHeaders(HttpApiSchema.StreamUint8Array().pipe(HttpApiSchema.status(status)), {
		'content-disposition': Schema.String,
		...headers,
	})

const Files = HttpApiGroup.make('files', { topLevel: true })
	.add(
		/**
		 * A finished backup's zip. Effect declares one streamed success per endpoint, so every
		 * answer is a range: without `Range`, the whole file.
		 */
		HttpApiEndpoint.get('downloadBackup', '/files/servers/:serverId/backups/:backupId', {
			params: Schema.Struct({ serverId: Schema.String, backupId: Schema.String }),
			headers: Schema.Struct({
				...Session.fields,
				range: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^bytes=\d+-\d*$/))),
			}),
			success: download(206, { 'content-range': Schema.String }),
			error: [sessionEnded, forbidden, serverNotFound, notFound, rangeNotSatisfiable, fileFailed],
		}),
	)
	.add(
		/** The server's world and settings as they are now, copied as a backup is. */
		HttpApiEndpoint.get('downloadWorld', '/files/servers/:serverId/world', {
			params: ServerParams,
			headers: Session,
			success: download(200),
			error: [sessionEnded, forbidden, serverNotFound, fileFailed],
		}),
	)
	.add(
		/** The server's content as an `.mrpack`: its content folders and `config/`. */
		HttpApiEndpoint.get('exportModpack', '/files/servers/:serverId/modpack', {
			params: ServerParams,
			headers: Session,
			success: download(200),
			error: [sessionEnded, forbidden, serverNotFound, fileFailed],
		}),
	)
	.add(
		/**
		 * Installs the `.mrpack` sent over the stopped server, after a backup of one that had
		 * something installed. Answers once the install started; `WatchWorkflows` follows it.
		 */
		HttpApiEndpoint.post('installModpack', '/files/servers/:serverId/modpack', {
			params: ServerParams,
			headers: Session,
			payload: HttpApiSchema.StreamUint8Array(),
			error: [
				sessionEnded,
				forbidden,
				serverNotFound,
				serverBusy,
				noRoomForPack,
				invalidPack,
				fileFailed,
			],
		}),
	)

export class CoreFilesApi extends HttpApi.make('coreFiles').add(Files) {}
