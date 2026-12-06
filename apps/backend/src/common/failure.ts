import { ApiFailure, type ErrorCode } from '@amberite/contracts/schema/protocol'

/** A call refused with `code`. Yield it to fail. */
export const refuse = (code: ErrorCode, description: string) =>
	new ApiFailure({ code, description })

export const invalid = (description: string) => refuse('invalid_input', description)

export const invalidCredentials = () =>
	refuse('invalid_credentials', 'Invalid Authentication Credentials')

export const notFound = (description = 'Not found') => refuse('not_found', description)

export const internalError = () => refuse('internal_error', 'An internal error occurred')
