import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'
import { Socket } from 'effect/socket'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { CoreSocket, Cores, renewing } from './core.ts'

/** A `CoreSocket` that records each open under `name` and carries nothing. */
const recording = (name: string, opened: Array<string>) =>
	CoreSocket.of({
		open: (coreId) =>
			Effect.sync(() => {
				opened.push(`${name} ${coreId}`)
				return Socket.make({
					reader: Effect.never,
					writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
				})
			}),
		ended: () => Effect.void,
	})

it.effect('a Core client opens the socket its layer was given, not its caller', () =>
	Effect.gen(function* () {
		const opened: Array<string> = []
		yield* Effect.scoped(Effect.flatMap(Cores, (cores) => cores.client('core-1'))).pipe(
			Effect.provide(
				Cores.layer.pipe(
					Layer.provide(Reactivity.layer),
					Layer.provide(Layer.succeed(CoreSocket)(recording('given', opened))),
				),
			),
			Effect.provideService(CoreSocket, recording('caller', opened)),
		)
		expect(opened).toEqual(['given core-1'])
	}),
)

interface Fake {
	readonly Look: () => Effect.Effect<string, { readonly _tag: 'SessionEnded' }>
	readonly Watch: () => Stream.Stream<string, { readonly _tag: 'SessionEnded' }>
}

const ended = { _tag: 'SessionEnded' } as const

/** A Core that ended the session: each call fails, after a stream's first item. */
const endedCore: Fake = {
	Look: () => Effect.fail(ended),
	Watch: () => Stream.concat(Stream.make('before'), Stream.fail(ended)),
}

const signedInAgain: Fake = {
	Look: () => Effect.succeed('again'),
	Watch: () => Stream.make('again'),
}

it.effect('a call refused because the session ended is made once more, signed in again', () =>
	Effect.gen(function* () {
		let renewals = 0
		const core = renewing(
			endedCore,
			Effect.sync(() => {
				renewals += 1
				return signedInAgain
			}),
		)
		expect(yield* core.Look()).toBe('again')
		expect(yield* Stream.runCollect(core.Watch())).toEqual(['before', 'again'])
		expect(renewals).toBe(2)
	}),
)

it.effect('a call refused again after signing in again fails', () =>
	Effect.gen(function* () {
		const core = renewing(endedCore, Effect.succeed(endedCore))
		expect(yield* Effect.flip(core.Look())).toEqual(ended)
	}),
)
