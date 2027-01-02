import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import {
	HttpClient,
	HttpClientError,
	type HttpClientRequest,
	HttpClientResponse,
	UrlParams,
} from 'effect/http'
import { Persistence } from 'effect/persistence'
import { TestClock } from 'effect/testing'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import cases from '../../shared/cases/modrinth-cache.json' with { type: 'json' }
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

/** A Modrinth that answers with `answer` and keeps each request's `authorization` header. */
function recording(
	answer: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<Response>,
) {
	const sessions: Array<string | undefined> = []
	const client = HttpClient.make((request) => {
		sessions.push(request.headers['authorization'])
		return Effect.map(answer(request), (response) => HttpClientResponse.fromWeb(request, response))
	})
	const layer = (session?: string) =>
		Modrinth.layer({ userAgent: 'amberite/tests', session: Effect.succeed(session) }).pipe(
			Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
			Layer.provideMerge(Persistence.layerMemory),
		)
	return { sessions, layer }
}

it.effect('sends the signed-in session, and none without one', () =>
	Effect.gen(function* () {
		const { sessions, layer } = recording(() => Effect.succeed(Response.json([])))
		yield* Effect.exit(lookup('a')).pipe(Effect.provide(layer('token')))
		yield* Effect.exit(lookup('b')).pipe(Effect.provide(layer()))
		expect(sessions).toEqual(['token', undefined])
	}),
)

it.effect('a request that never answers fails instead of waiting forever', () =>
	Effect.gen(function* () {
		const { sessions, layer } = recording(() => Effect.never)
		const failed = yield* Effect.gen(function* () {
			const attempt = yield* Effect.forkChild(Effect.flip(lookup('sodium')))
			yield* TestClock.adjust('5 minutes')
			return yield* Fiber.join(attempt)
		}).pipe(Effect.provide(layer()))
		expect(failed._tag).toBe('HttpClientError')
		// The first attempt and its three retries.
		expect(sessions).toHaveLength(4)
	}),
)

// Twin of the engine's `reads_and_writes_the_pages_project_entries`: the desktop host's Rust shares
// this store, so both run `cases/modrinth-cache.json`.
it.effect('stores what the engine reads, and reads what it stores', () =>
	Effect.gen(function* () {
		for (const { lookup: id, key, stored } of cases) {
			const requests: Array<string> = []
			const client = HttpClient.make((request) => {
				requests.push(request.url)
				const found = stored._tag === 'Success' ? [stored.value] : []
				return Effect.succeed(
					HttpClientResponse.fromWeb(request, Response.json(found, { status: 200 })),
				)
			})
			const layer = Modrinth.layer({ userAgent: 'amberite/tests' }).pipe(
				Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
				Layer.provide(Persistence.layer),
				Layer.provideMerge(Persistence.layerBackingMemory),
			)
			const entry = Effect.flatMap(Persistence.BackingPersistence, (backing) =>
				backing.make('modrinth'),
			)
			const [written, answered] = yield* Effect.gen(function* () {
				yield* Effect.exit(lookup(id))
				const store = yield* entry
				const written = yield* store.get(key)
				yield* store.set(key, stored, undefined)
				yield* TestClock.adjust('5 minutes')
				return [written, yield* Effect.exit(lookup(id))] as const
			}).pipe(Effect.scoped, Effect.provide(layer))
			expect(written).toEqual(stored)
			expect(answered._tag).toBe(stored._tag)
			expect(requests).toHaveLength(1)
		}
	}),
)

it.effect('says in a sentence that Modrinth was not reached, or broke', () =>
	Effect.gen(function* () {
		const said = (answer: Effect.Effect<Response>) =>
			Effect.gen(function* () {
				const attempt = yield* Effect.forkChild(Effect.flip(lookup('sodium')))
				yield* TestClock.adjust('5 minutes')
				return (yield* Fiber.join(attempt)).message
			}).pipe(Effect.provide(recording(() => answer).layer()))
		expect(yield* said(Effect.never)).toBe(
			'Could not reach Modrinth. Check your connection and try again.',
		)
		for (const answer of [() => new Response('', { status: 503 }), () => Response.json({})])
			expect(yield* said(Effect.sync(answer))).toBe(
				'Modrinth ran into a problem. Try again in a moment.',
			)
	}),
)
