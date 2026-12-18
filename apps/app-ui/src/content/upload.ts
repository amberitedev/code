import type { UploadScope } from '@amberite/contracts/engine'
import type { EngineClient } from '@amberite/client-runtime/instances'
import * as Effect from 'effect/Effect'

// Engine calls cross a socket that buffers 1 MiB per message, so chunks stay well under it.
const CHUNK = 512 * 1024

/**
 * Sends files to an instance through one upload: `path` is the file name for `content`, where it
 * goes for `files`. Nothing lands until every file is sent; a failure cancels the upload.
 */
export const upload = Effect.fn('upload')(function* (
	engine: EngineClient,
	instanceId: string,
	scope: UploadScope,
	files: ReadonlyArray<{ readonly path: string; readonly file: File }>,
) {
	const { upload_id: uploadId } = yield* engine.OpenInstanceUpload({ instanceId, scope })
	const session = { instanceId, uploadId }
	yield* Effect.forEach(
		files,
		({ path, file }) =>
			Effect.forEach(
				// An empty file still sends its one, empty chunk.
				Array.from({ length: Math.max(1, Math.ceil(file.size / CHUNK)) }, (_, i) => i * CHUNK),
				(offset) =>
					Effect.promise(() => file.slice(offset, offset + CHUNK).arrayBuffer()).pipe(
						Effect.flatMap((buffer) =>
							engine.AddInstanceUploadChunk({
								...session,
								path,
								offset,
								bytes: new Uint8Array(buffer),
							}),
						),
					),
				{ discard: true },
			),
		{ discard: true },
	).pipe(Effect.onError(() => Effect.ignore(engine.CancelInstanceUpload(session))))
	yield* engine.FinalizeInstanceUpload(session)
})
