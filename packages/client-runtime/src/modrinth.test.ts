import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import { HttpClient, HttpClientError, HttpClientResponse, UrlParams } from 'effect/http'
import { Persistence } from 'effect/persistence'
import { TestClock } from 'effect/testing'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { Modrinth } from './modrinth.ts'

/** A project as Modrinth sends it, with only what the contract requires. */
const wireProject = (id: string, slug: string) => ({
	id,
	slug,
	project_type: 'mod',
	team: 'team',
	title: slug,
	description: '',
	body: '',
	status: 'approved',
	client_side: 'required',
	server_side: 'required',
	categories: [],
	additional_categories: [],
	loaders: [],
	game_versions: [],
	versions: [],
	downloads: 0,
	followers: 0,
	license: { id: 'MIT', name: 'MIT' },
	gallery: [],
	published: '2020-01-01T00:00:00Z',
	updated: '2020-01-01T00:00:00Z',
})

/** A fake Modrinth: knows `sodium` and counts the calls it gets. `online.value = false` drops the network. */
function fakeModrinth() {
	const requests: Array<string> = []
	const online = { value: true }
	const client = HttpClient.make((request) => {
		requests.push(request.url)
		if (!online.value) {
			return Effect.fail(
				new HttpClientError.HttpClientError({
					reason: new HttpClientError.TransportError({ request }),
				}),
			)
		}
		const ids: Array<string> = JSON.parse(UrlParams.getAll(request.urlParams, 'ids')[0] ?? '[]')
		const found = ids.includes('sodium') ? [wireProject('AANobbMI', 'sodium')] : []
		return Effect.succeed(
			HttpClientResponse.fromWeb(request, Response.json(found, { status: 200 })),
		)
	})
	const layer = Modrinth.layer({ userAgent: 'amberite/tests' }).pipe(
		Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
		Layer.provideMerge(Persistence.layerMemory),
	)
	return { requests, online, layer }
}

const lookup = (id: string) => Effect.flatMap(Modrinth, (modrinth) => modrinth.getProject(id))

it.effect('a second lookup within 5 minutes makes no request', () =>
	Effect.gen(function* () {
		const { requests, layer } = fakeModrinth()
		yield* Effect.gen(function* () {
			yield* lookup('sodium')
			yield* TestClock.adjust('4 minutes')
			const again = yield* lookup('sodium')
			expect(again.id).toBe('AANobbMI')
		}).pipe(Effect.provide(layer))
		expect(requests).toHaveLength(1)
	}),
)

it.effect('after 5 minutes it fetches again', () =>
	Effect.gen(function* () {
		const { requests, layer } = fakeModrinth()
		yield* Effect.gen(function* () {
			yield* lookup('sodium')
			yield* TestClock.adjust('5 minutes')
			yield* lookup('sodium')
		}).pipe(Effect.provide(layer))
		expect(requests).toHaveLength(2)
	}),
)

it.effect('a project that is not found is cached', () =>
	Effect.gen(function* () {
		const { requests, layer } = fakeModrinth()
		const errors = yield* Effect.gen(function* () {
			const first = yield* Effect.flip(lookup('nope'))
			const second = yield* Effect.flip(lookup('nope'))
			return [first._tag, second._tag]
		}).pipe(Effect.provide(layer))
		expect(errors).toEqual(['ProjectNotFound', 'ProjectNotFound'])
		expect(requests).toHaveLength(1)
	}),
)

it.effect('a network failure is not cached', () =>
	Effect.gen(function* () {
		const { requests, online, layer } = fakeModrinth()
		const result = yield* Effect.gen(function* () {
			online.value = false
			// The client retries transient failures with a backoff, which the test clock has to skip.
			const attempt = yield* Effect.forkChild(Effect.flip(lookup('sodium')))
			yield* TestClock.adjust('10 seconds')
			const failed = yield* Fiber.join(attempt)
			online.value = true
			const project = yield* lookup('sodium')
			return { failed: failed._tag, project: project.id }
		}).pipe(Effect.provide(layer))
		expect(result).toEqual({ failed: 'HttpClientError', project: 'AANobbMI' })
		expect(requests.length).toBeGreaterThan(1)
	}),
)
