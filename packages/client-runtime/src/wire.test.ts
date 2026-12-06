import { boot } from '@amberite/contracts/app'
import { social } from '@amberite/contracts/backend'
import { Effect, Layer, Schema } from 'effect'
import { Command, Query, UiSchema } from 'effect/ui'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import { Backend, makeBackend } from './backend.ts'
import { Local, makeLocal } from './local.ts'
import { recorder } from './testing.ts'
import { callOn, endpoint } from './wire.ts'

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
