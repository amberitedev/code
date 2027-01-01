import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'

/** What went wrong in `cause`, as a sentence for the user: its error's message, not the dump. */
export const causeMessage = (cause: Cause.Cause<unknown>) => {
	const error = Option.getOrElse(Cause.findErrorOption(cause), () => Cause.squash(cause))
	return error instanceof Error ? error.message : String(error)
}
