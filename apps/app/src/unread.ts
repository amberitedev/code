import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type { Html } from 'effect/ui/html'

import { causeMessage } from './causeMessage.ts'

/** A query's `refetchInterval`: one that failed is read again while a page shows it. */
export const readAgain = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
	AsyncResult.isFailure(result) ? ('15 seconds' as const) : undefined

/** What `result` holds, also when reading it again failed. `undefined` until it was read once. */
export const held = <A>(result: AsyncResult.AsyncResult<A, unknown>) =>
	AsyncResult.getOrElse(result, () => undefined)

/** Why there is nothing to show, when one of `results` was never read. */
export const unreadReason = <M>(
	h: Html.H<M>,
	...results: ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>
) => {
	const failed = results.filter(AsyncResult.isFailure).find((result) => held(result) === undefined)
	return (
		failed !== undefined &&
		h.p.attr('role', 'alert').class('m-0 text-sm text-red').children(causeMessage(failed.cause))
	)
}
