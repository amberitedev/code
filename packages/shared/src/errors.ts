import type { ErrorCode } from '@amberite/contracts/protocol'
import { Schema } from 'effect'

export type { ErrorCode }

/**
 * A call to a server we own failed. Switch on `code`; `description` is ready to show. `status` is
 * 0 when no HTTP answer explains it, such as a call that was never answered.
 */
export class ApiCallError extends Schema.TaggedError<ApiCallError>()('ApiCallError', {
	status: Schema.Number,
	// An unknown code is passed on as is; Rust reads it as `unknown`.
	code: Schema.declare((input: unknown): input is ErrorCode => typeof input === 'string'),
	description: Schema.String,
}) {
	static of(status: number, code: ErrorCode, description: string): ApiCallError {
		return new ApiCallError({ status, code, description })
	}
}
