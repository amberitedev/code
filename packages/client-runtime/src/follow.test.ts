import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { Query } from 'effect/ui'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { followEvents } from './follow.ts'

/** A socket's events: a listener only hears what is sent while it listens. */
function socket() {
	const listeners = new Set<(event: string) => void>()
	return {
		send: (event: string) => Effect.sync(() => listeners.forEach((listener) => listener(event))),
		events: Stream.callback<string>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const listener = (event: string) => void Queue.offerUnsafe(queue, event)
					listeners.add(listener)
					return listener
				}),
				(listener) => Effect.sync(() => listeners.delete(listener)),
			),
		),
	}
}

/** The list as a stream query: fetched from `server`, then each event appended, `reset` refetches. */
const setup = Effect.gen(function* () {
	const { send, events } = socket()
	const server = { list: ['fetched'], fetches: 0 }
	const fetching = yield* Deferred.make<void>()
	const answer = yield* Deferred.make<void>()
	const fetch = Effect.gen(function* () {
		server.fetches++
		yield* Deferred.succeed(fetching, undefined)
		yield* Deferred.await(answer)
		return server.list
	})

	class GetList extends Query.StreamService<GetList>()('test/GetList', {
		success: Schema.Array(Schema.String),
	}) {}
	const layer = GetList.toLayer(() =>
		followEvents(fetch, events, (list, event) =>
			event === 'reset' ? fetch : Effect.succeed([...list, event]),
		),
	).pipe(Layer.provideMerge(Query.layer()))

	/** Waits until the cache holds `expected`. */
	const holds = (expected: ReadonlyArray<string>) =>
		GetList.changes({}).pipe(
			Stream.filter(
				(result) =>
					AsyncResult.isSuccess(result) &&
					JSON.stringify(result.value) === JSON.stringify(expected),
			),
			Stream.runHead,
		)

	return { GetList, layer, send, server, fetching, answer, holds }
})

it.effect('keeps an event sent during the fetch, then follows later events', () =>
	Effect.gen(function* () {
		const { GetList, layer, send, fetching, answer, holds } = yield* setup
		yield* Effect.gen(function* () {
			const first = yield* Effect.forkChild(GetList.get({}))
			yield* Deferred.await(fetching)
			yield* send('during')
			yield* Deferred.succeed(answer, undefined)
			expect(yield* Fiber.join(first)).toEqual(['fetched'])
			yield* holds(['fetched', 'during'])

			yield* send('after')
			yield* holds(['fetched', 'during', 'after'])
		}).pipe(Effect.provide(layer))
	}),
)

it.effect('fetches again when a step asks for it', () =>
	Effect.gen(function* () {
		const { GetList, layer, send, server, answer, holds } = yield* setup
		yield* Deferred.succeed(answer, undefined)
		yield* Effect.gen(function* () {
			expect(yield* GetList.get({})).toEqual(['fetched'])
			yield* send('added')
			yield* holds(['fetched', 'added'])

			server.list = ['refetched']
			yield* send('reset')
			yield* holds(['refetched'])
			expect(server.fetches).toBe(2)
		}).pipe(Effect.provide(layer))
	}),
)
