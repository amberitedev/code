import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { cancelOp, uploadLocal } from '../ops.ts'

/** A file on this computer to send, as upstream's client describes one. */
export interface LocalFileUploadRequest {
	url: string
	headers: Record<string, string>
	file: { path: string; name: string }
	/** Sends the file as this multipart form field rather than as the raw body. */
	multipartField?: string
	onProgress: (progress: { loaded: number; total: number; progress: number }) => void
}

/**
 * Uploads local files from the Rust side, streaming them from disk. Interrupting an upload
 * cancels it in the App.
 */
export function createLocalFileUploader() {
	return ({ url, headers, file, multipartField, onProgress }: LocalFileUploadRequest) =>
		Effect.gen(function* () {
			const uploadId = crypto.randomUUID()
			const { error, response } = yield* uploadLocal(
				{
					op: uploadId,
					url,
					headers,
					path: file.path,
					file_name: file.name,
					multipart_field: multipartField ?? null,
				},
				({ loaded, total }) =>
					onProgress({ loaded, total, progress: total > 0 ? loaded / total : 1 }),
			).pipe(Effect.onInterrupt(() => Effect.ignore(cancelOp(uploadId))))
			if (error) return yield* Effect.fail(ApiCallError.of(0, error.error, error.description))
			if (!response) return yield* Effect.fail(ApiCallError.of(0, 'unknown', 'Upload failed'))
			return response
		})
}
