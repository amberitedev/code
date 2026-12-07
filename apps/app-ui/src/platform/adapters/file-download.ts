import type { Local } from '@amberite/client-runtime/local'
import { ApiCallError, type ErrorCode } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { save } from '../dialog.ts'
import { cancelOp, type ExternalFileProgress, saveExternal } from '../ops.ts'

// PORT: packages/ui providers/file-download.ts `FileDownload`, from effect-ui once its batch lands.
/**
 * A file of a server to save on this computer: `url` is the Core's download route, through the
 * App's Core proxy, which adds this device's session (`Cores.downloadUrl`).
 */
export type FileDownload = {
	type: 'server-file' | 'server-backup' | 'server-world' | 'server-mrpack'
	url: string
	filename: string
	serverId: string
	serverName?: string
}

interface FileDownloadTask {
	update: (progress: ExternalFileProgress) => void
	succeed: (filename: string) => void
	fail: (error: string) => void
	canceled: () => void
}

/** Registers a running download so the app can display its progress and cancel it. */
export type TrackFileDownload = (
	saveId: string,
	filename: string,
	onCancel: Effect.Effect<void, never, Local>,
	server: { serverId?: string; serverName?: string },
) => FileDownloadTask

/**
 * Saves a Core's download to a file the user picks, with its progress. `download` succeeds with
 * whether the file was saved: `false` when the user picks no path or cancels the download.
 */
export function createFileDownload(trackDownload: TrackFileDownload) {
	return {
		download: (file: FileDownload) =>
			Effect.gen(function* () {
				const path = yield* save({
					defaultPath: file.filename.split(/[/\\]/).pop() || 'download',
					filters:
						file.type === 'server-mrpack'
							? [{ name: 'Modrinth Modpack', extensions: ['mrpack'] }]
							: file.type === 'server-backup' || file.type === 'server-world'
								? [{ name: 'ZIP archive', extensions: ['zip'] }]
								: [],
				})
				if (!path) return false

				const saveId = crypto.randomUUID()
				let cancelled = false
				let finished = false
				const savedFilename = path.split(/[/\\]/).pop() ?? path
				const task = trackDownload(
					saveId,
					file.filename,
					Effect.suspend(() => {
						cancelled = true
						return Effect.ignore(cancelOp(saveId))
					}),
					{ serverId: file.serverId, ...(file.serverName ? { serverName: file.serverName } : {}) },
				)

				// A Core download goes through the App's local proxy, which serves only the App:
				// the native download names the App's origin, as the WebView's own requests do.
				const failure = yield* saveExternal(
					{ op: saveId, path, url: file.url, headers: { Origin: window.location.origin } },
					(progress) => {
						if (!cancelled && !finished) task.update(progress)
					},
				).pipe(
					Effect.map(({ error, response }) =>
						error
							? ApiCallError.of(0, error.error, error.description)
							: response
								? answerError(response.status, response.body)
								: undefined,
					),
					Effect.catch((refused) => Effect.succeed(refused)),
				)
				finished = true
				if (cancelled) {
					task.canceled()
					return false
				}
				if (failure) {
					task.fail(failure.description)
					return yield* Effect.fail(failure)
				}
				task.succeed(savedFilename)
				return true
			}),
	}
}

/** A refused download, typed on its answer's error code when it is one of ours. */
function answerError(status: number, body: string) {
	const answer = parseBody(body)
	return isErrorAnswer(answer)
		? ApiCallError.of(status, answer.error, answer.description)
		: ApiCallError.of(status, 'unknown', `Download failed with status ${status}`)
}

// An unknown code is passed on as is, as `ApiCallError` does.
const isErrorAnswer = (body: unknown): body is { error: ErrorCode; description: string } =>
	typeof body === 'object' &&
	body !== null &&
	'error' in body &&
	typeof body.error === 'string' &&
	'description' in body &&
	typeof body.description === 'string'

/** A JSON error body as data, so a Core's `invalid_credentials` 401 can sign in again. */
function parseBody(body: string): unknown {
	try {
		return JSON.parse(body)
	} catch {
		return body
	}
}
