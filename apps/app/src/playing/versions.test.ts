import { Engine } from '@amberite/client-runtime/engine'
import { EngineFailure } from '@amberite/contracts/engine'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HttpClient, HttpClientError } from 'effect/http'
import * as Layer from 'effect/Layer'
import { Query } from 'effect/ui'

import { LoaderGameVersions } from './versions.ts'

const offline = HttpClient.make((request) =>
	Effect.fail(
		new HttpClientError.HttpClientError({
			reason: new HttpClientError.TransportError({ request }),
		}),
	),
)

it.effect.each([
	['paper', 'Paper'],
	['fabric', 'Fabric'],
] as const)(
	'a list of versions that did not load fails, and does not crash its page: %s',
	([loader, name]) =>
		Effect.gen(function* () {
			expect(yield* Effect.flip(LoaderGameVersions.get({ loader }))).toBe(
				`Could not load the ${name} versions. Amberite keeps trying. If this stays, check your connection.`,
			)
		}).pipe(
			Effect.provide(
				Layer.merge(LoaderGameVersions.layer, Query.layer()).pipe(
					Layer.provideMerge(
						Layer.merge(
							Layer.succeed(HttpClient.HttpClient, offline),
							Layer.succeed(Engine, {
								GetLoaderManifest: () =>
									Effect.fail(new EngineFailure({ kind: 'network', message: 'dns error' })),
							} as Partial<Engine['Service']> as Engine['Service']),
						),
					),
				),
			),
		),
)
