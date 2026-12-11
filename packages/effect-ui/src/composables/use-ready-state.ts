import { AsyncResult } from 'effect/reactivity'

/**
 * True while a query is loading for the FIRST time (no cached data yet).
 *
 * Excludes background refetches and refetch-on-window-focus by design, so `ReadyTransition`
 * stays open and the loading bar stays silent: `useReadyState(h.queries.x)`.
 */
export const useReadyState = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
	AsyncResult.isInitial(result) && result.waiting
