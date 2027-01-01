import { CoreOffline } from '@amberite/client-runtime/instances'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import { RpcClientError } from 'effect/rpc'
import * as Schema from 'effect/Schema'

const errorOf = (cause: Cause.Cause<unknown>) =>
	Option.getOrElse(Cause.findErrorOption(cause), () => Cause.squash(cause))

/** What went wrong in `cause`, as a sentence for the user: its error's message, not the dump. */
export const causeMessage = (cause: Cause.Cause<unknown>) => {
	const error = errorOf(cause)
	return error instanceof Error ? error.message : String(error)
}

const isUnreached = Schema.is(Schema.Union([RpcClientError.RpcClientError, CoreOffline]))

/** `causeMessage` for a call to a Core, which can be off. */
export const coreCauseMessage = (cause: Cause.Cause<unknown>) =>
	isUnreached(errorOf(cause))
		? "Can't reach your Core. Check that it is running and that you're online, then try again."
		: causeMessage(cause)
