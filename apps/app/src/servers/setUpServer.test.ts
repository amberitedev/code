import { type CoreClient, Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session, type SignedIn } from '@amberite/client-runtime/session'
import { NotShareMember } from '@amberite/contracts/engine'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import { Persistence } from 'effect/persistence'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { HttpClient } from 'effect/http'

import { ActionFailed } from '../playing/commands.ts'
import { makeSetUp, SetupPlan } from './setUpServer.ts'
import { initialWorld } from './world.ts'

/** A Core whose server has one mod on both sides, and the calls it got, in order. */
const makeCore = (
	calls: Partial<Record<keyof CoreClient, Effect.Effect<void, NotShareMember | ActionFailed>>> = {},
) => {
	const got: Array<string> = []
	const call = (name: keyof CoreClient) => () =>
		Effect.andThen(
			Effect.sync(() => got.push(name)),
			calls[name] ?? Effect.void,
		)
	const client = {
		SetProperties: call('SetProperties'),
		UnlinkSharedInstance: call('UnlinkSharedInstance'),
		SetSide: call('SetSide'),
		InstallLoader: call('InstallLoader'),
		WatchContent: () =>
			Stream.make([
				{
					path: 'mods/a.jar',
					version_id: null,
					server: { disabled_server: false, disabled_player: false },
				},
			]),
	} as unknown as CoreClient
	const layer = Layer.mergeAll(
		Layer.mock(Cores)({ client: () => Effect.succeed(client) }),
		Layer.mock(Desktop)({}),
		Layer.mock(Engine)({}),
		Layer.effect(
			Session,
			Effect.map(SubscriptionRef.make<SignedIn | null>(null), (signedIn) => ({ signedIn })),
		),
		Layer.provideMerge(
			Modrinth.layer({ userAgent: 'amberite/tests' }).pipe(Layer.provide(Persistence.layerMemory)),
			Layer.succeed(
				HttpClient.HttpClient,
				HttpClient.make(() => Effect.never),
			),
		),
		FileSystem.layerNoop({}),
	)
	return { got, layer }
}

const quilt = SetupPlan.cases.Loader.make({
	installation: { loader: 'quilt', gameVersion: '1.21.1', loaderVersion: '1' },
})

const reset = (over: { readonly loader: 'fabric' | 'quilt'; readonly linked: boolean }) =>
	Effect.flatMap(makeSetUp, (setUp) =>
		setUp({
			coreId: 'core',
			coreName: 'Home',
			serverId: 'survival',
			plan: quilt,
			world: initialWorld,
			...over,
		}),
	)

it.effect('a reset lets go of the instance and turns the old mods off before it installs', () =>
	Effect.gen(function* () {
		const { got, layer } = makeCore()
		yield* reset({ loader: 'fabric', linked: true }).pipe(Effect.provide(layer))
		expect(got).toEqual([
			'SetProperties',
			'UnlinkSharedInstance',
			'SetSide',
			'SetSide',
			'InstallLoader',
		])
	}),
)

it.effect('a reset on the same loader keeps content on', () =>
	Effect.gen(function* () {
		const { got, layer } = makeCore()
		yield* reset({ loader: 'quilt', linked: false }).pipe(Effect.provide(layer))
		expect(got).toEqual(['SetProperties', 'InstallLoader'])
	}),
)

it.effect('a reset goes on when the instance never reached the server', () =>
	Effect.gen(function* () {
		const { got, layer } = makeCore({
			UnlinkSharedInstance: Effect.fail(new NotShareMember({ instanceId: 'survival' })),
		})
		yield* reset({ loader: 'quilt', linked: true }).pipe(Effect.provide(layer))
		expect(got.at(-1)).toBe('InstallLoader')
	}),
)

it.effect('an install that fails says the content it turned off stays off', () =>
	Effect.gen(function* () {
		const { layer } = makeCore({
			InstallLoader: Effect.fail(new ActionFailed({ reason: 'No internet.' })),
		})
		const error = yield* Effect.flip(
			reset({ loader: 'fabric', linked: false }).pipe(Effect.provide(layer)),
		)
		expect(error).toMatchObject({
			_tag: 'ActionFailed',
			reason: expect.stringMatching(/^No internet\. .*stays off/),
		})
	}),
)
