import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Persistence } from 'effect/persistence'
import { FetchHttpClient, HttpClient, UrlParams } from 'effect/http'
import { describe, it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { Modrinth } from './modrinth.ts'

// Calls the real Modrinth through the client setup, recording each request it sends.
const run = <A, E>(effect: Effect.Effect<A, E, Modrinth>) => {
	const sent: Array<string> = []
	const recorded = Layer.effect(
		HttpClient.HttpClient,
		Effect.map(HttpClient.HttpClient, (client) =>
			client.pipe(
				HttpClient.tapRequest((request) =>
					Effect.sync(() => sent.push(`${request.url}?${UrlParams.toString(request.urlParams)}`)),
				),
			),
		),
	).pipe(Layer.provide(FetchHttpClient.layer))
	const layer = Modrinth.layer({ userAgent: 'amberite/tests' }).pipe(
		Layer.provide(recorded),
		Layer.provide(Persistence.layerMemory),
	)
	return Effect.provide(effect, layer).pipe(Effect.map((value) => ({ value, sent })))
}

describe('Modrinth, live', () => {
	it.live('batches lookups made in the same moment into one projects call', () =>
		Effect.gen(function* () {
			const { value, sent } = yield* run(
				Effect.flatMap(Modrinth, (modrinth) =>
					Effect.forEach(['sodium', 'lithium', 'AANobbMI'], (id) => modrinth.getProject(id), {
						concurrency: 'unbounded',
					}),
				),
			)
			expect(value.map(({ slug }) => slug)).toEqual(['sodium', 'lithium', 'sodium'])
			expect(sent).toEqual([
				`/v2/projects?${UrlParams.toString(UrlParams.fromInput({ ids: '["sodium","lithium","AANobbMI"]' }))}`,
			])
		}),
	)

	it.live('a missing project fails as ProjectNotFound, batched or not', () =>
		Effect.gen(function* () {
			const missing = 'amberite-no-such-project'
			const { value } = yield* run(
				Effect.flatMap(Modrinth, (modrinth) =>
					Effect.all([
						Effect.flip(modrinth.getProject(missing)),
						Effect.flip(modrinth.api.projects.getProject({ params: { id: missing } })),
					]),
				),
			)
			expect(value.map((error) => error._tag)).toEqual(['ProjectNotFound', 'ProjectNotFound'])
		}),
	)
})
