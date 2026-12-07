import {
	type ExternalSave,
	type InstanceFileSave,
	type LocalEvent,
	type LocalUpload,
	ops,
} from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { Deferred, Effect, Option, Stream } from 'effect'

export type OpProgress = Extract<LocalEvent, { type: 'progress' }>['payload']
export type OpEnd = Extract<LocalEvent, { type: 'op_ended' }>['payload']

/**
 * Runs a long App operation: `start` sends its route with `op`, and this succeeds with how the op
 * ended. Fails only when the start is refused, or with `network_error` when the App's socket does
 * not open: it listens there before it starts, so no event of the op is missed.
 */
export const runOp = <E, R>(
	op: string,
	start: Effect.Effect<unknown, E, R>,
	progress?: (progress: OpProgress) => void,
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const local = yield* Local
			const ended = yield* Deferred.make<OpEnd>()
			let started = false
			// A resync may have dropped the op's end: a started op the App no longer runs ends as lost.
			const endIfLost = local.call(ops.listOps).pipe(
				Effect.option,
				Effect.flatMap((listed) =>
					Option.isSome(listed) && !listed.value.includes(op)
						? Deferred.succeed(ended, {
								op,
								error: { error: 'unknown', description: 'Lost track of the operation' },
								response: null,
							})
						: Effect.void,
				),
			)
			yield* Stream.runForEach(local.events.all, (event) => {
				if (event.type === 'progress' && event.payload.op === op)
					return Effect.sync(() => progress?.(event.payload))
				if (event.type === 'op_ended' && event.payload.op === op)
					return Deferred.succeed(ended, event.payload)
				if (event.type === 'resync' && started) return endIfLost
				return Effect.void
			}).pipe(Effect.forkScoped({ startImmediately: true }))
			yield* local.events.ready()
			yield* start
			started = true
			return yield* Deferred.await(ended)
		}),
	)

/** The op ends with `cancelled`. */
export const cancelOp = (op: string) =>
	Local.use((local) => local.call(ops.cancelOp, { params: { id: op } }))

export interface ExternalFileProgress {
	stage: 'waiting' | 'downloading' | 'saving'
	downloadedBytes: number
	totalBytes: number | null
}

export interface LocalUploadProgress {
	loaded: number
	total: number
}

/** Downloads `save.url` to a file on this computer. */
export const saveExternal = (
	save: ExternalSave,
	onProgress: (progress: ExternalFileProgress) => void,
) =>
	runOp(
		save.op,
		Local.use((local) => local.call(ops.saveExternalFile, { body: save })),
		({ stage, done, total }) =>
			onProgress({
				stage: stage === 'downloading' || stage === 'saving' ? stage : 'waiting',
				downloadedBytes: done,
				totalBytes: total,
			}),
	)

/** Uploads a file on this computer straight from disk. */
export const uploadLocal = (
	upload: LocalUpload,
	onProgress: (progress: LocalUploadProgress) => void,
) =>
	runOp(
		upload.op,
		Local.use((local) => local.call(ops.uploadLocalFile, { body: upload })),
		({ done, total }) => onProgress({ loaded: done, total: total ?? done }),
	)

/** Copies a file of an instance to a path on this computer. */
export const saveInstanceFileAs = (save: InstanceFileSave) =>
	runOp(
		save.op,
		Local.use((local) => local.call(ops.saveInstanceFileAs, { body: save })),
	)
