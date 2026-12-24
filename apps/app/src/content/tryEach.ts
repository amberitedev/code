import type * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'

/** Runs `change` on each of `items` in turn, also after one fails, and answers the ones that failed. */
export const tryEach = <A, E, R>(
	items: ReadonlyArray<A>,
	change: (item: A) => Effect.Effect<unknown, E, R>,
): Effect.Effect<ReadonlyArray<{ readonly item: A; readonly cause: Cause.Cause<E> }>, never, R> =>
	Effect.partition(items, (item) =>
		Effect.sandbox(change(item)).pipe(Effect.mapError((cause) => ({ item, cause }))),
	).pipe(Effect.map(([, failures]) => failures))
