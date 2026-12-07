import { boot } from '@amberite/contracts/app'
import { social } from '@amberite/contracts/backend'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Fiber, Layer, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { Command, Query, UiSchema } from 'effect/ui'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import { Backend, makeBackend } from './backend.ts'
import { Local, makeLocal } from './local.ts'
import { recorder } from './testing.ts'
import { callOn, endpoint, retryQuery, withServices } from './wire.ts'

class GetBoot extends Query.Service<GetBoot>()('app/GetBoot', {
	...endpoint(boot.getBoot),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(callOn(Local, boot.getBoot))
}

class RemoveFriend extends Command.Service<RemoveFriend>()('social/RemoveFriend', {
	...endpoint(social.RemoveFriend),
}) {
	static readonly layer = this.toLayer(callOn(Backend, social.RemoveFriend))
}

const Message = UiSchema.TaggedEnum({
	RemovedFriend: {},
	FailedRemoveFriend: { reason: Schema.String },
})

// What a component's `update` runs.
export const removeFriend = (id: string) =>
	RemoveFriend.make({ input: { params: { id } } }).pipe(
		Command.match({
			onSuccess: () => Message.RemovedFriend(),
			onFailure: (error) => Message.FailedRemoveFriend({ reason: error.description }),
		}),
	)

afterEach(() => {
	vi.unstubAllGlobals()
})

it('declares a query and a command for an endpoint, each sending its one request', async () => {
	const BOOT = {
		version: '1.0.0',
		platform: 'windows',
		os_version: '11',
		dev: false,
		updates_enabled: true,
		disable_mouseover: false,
		backend_url: null,
	}
	const page = recorder(() => Response.json(BOOT))
	vi.stubGlobal('fetch', (url: string, init: RequestInit) => page.fetch(url, init))
	const backend = recorder(() => new Response(null, { status: 204 }))

	const backendLayer = Layer.succeed(
		Backend,
		makeBackend({
			base: 'https://backend.example',
			userAgent: 'amberite/1.0.0',
			session: Effect.succeed('mra_session'),
			fetch: backend.fetch,
		}),
	)
	const layer = Layer.mergeAll(GetBoot.layer, RemoveFriend.layer, Query.layer()).pipe(
		Layer.provide(Layer.effect(Local, makeLocal('http://127.0.0.1:5000/secret'))),
		Layer.provideMerge(backendLayer),
	)
	const [first, second] = await Effect.runPromise(
		Effect.gen(function* () {
			const answers = yield* Effect.all([GetBoot.get({ input: {} }), GetBoot.get({ input: {} })], {
				concurrency: 'unbounded',
			})
			// The body `RemoveFriend.layer` runs.
			const remove = yield* callOn(Backend, social.RemoveFriend)
			yield* remove({ input: { params: { id: 'friend' } } })
			return answers
		}).pipe(Effect.provide(layer)),
	)

	expect(first).toEqual(BOOT)
	expect(second).toBe(first)
	expect(page.sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
		'GET http://127.0.0.1:5000/secret/app/boot',
	])
	expect(backend.sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
		'DELETE https://backend.example/friend/friend',
	])
})

it('retries a query as vue-query did: 3 more tries, 1, 2 and 4 seconds apart', async () => {
	const tries = await Effect.runPromise(
		Effect.gen(function* () {
			let count = 0
			const fetch = Effect.suspend(() => {
				count++
				return Effect.fail('down')
			})
			const fiber = yield* Effect.forkChild(retryQuery()(fetch))
			yield* Effect.yieldNow
			const seen = [count]
			for (const wait of [
				'999 millis',
				'1 millis',
				'1999 millis',
				'1 millis',
				'4 seconds',
			] as const) {
				yield* TestClock.adjust(wait)
				seen.push(count)
			}
			yield* Fiber.await(fiber)
			return seen
		}).pipe(Effect.provide(TestClock.layer())),
	)
	expect(tries).toEqual([1, 1, 2, 2, 3, 4])
})

const removeFriendById = (id: string) =>
	Backend.use((backend) => backend.call(social.RemoveFriend, { params: { id } }))

class RemoveFriendById extends Command.Service<RemoveFriendById>()('social/RemoveFriendById', {
	args: { id: Schema.String },
	error: ApiCallError,
}) {
	static readonly layer = this.toLayer(withServices(({ id }) => removeFriendById(id)))
}

it('builds a command body from a function that needs services, taking them once', async () => {
	const backend = recorder(() => new Response(null, { status: 204 }))
	const backendLayer = Layer.succeed(
		Backend,
		makeBackend({
			base: 'https://backend.example',
			userAgent: 'amberite/1.0.0',
			session: Effect.succeed(undefined),
			fetch: backend.fetch,
		}),
	)
	// The layer needs only `Backend`, which the root provides.
	const layer: Layer.Layer<RemoveFriendById, never, Backend> = RemoveFriendById.layer
	await Effect.runPromise(
		Effect.gen(function* () {
			// The body `RemoveFriendById.layer` runs.
			const body = yield* withServices(({ id }: { id: string }) => removeFriendById(id))
			yield* body({ id: 'friend' })
		}).pipe(Effect.provide(Layer.provideMerge(layer, backendLayer))),
	)
	expect(backend.sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
		'DELETE https://backend.example/friend/friend',
	])
})
