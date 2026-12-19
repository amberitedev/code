import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'
import { Socket } from 'effect/socket'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { CoreNotOnAccount, CoreSocket, Cores, renewing } from './core.ts'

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

/** How often a held Core client tries a socket that fails with `cause` in an hour, and its reach. */
const triesInAnHour = (cause: unknown) =>
	Effect.gen(function* () {
		let tries = 0
		const failing = CoreSocket.of({
			open: () =>
				Effect.succeed(
					Socket.make({
						reader: Effect.suspend(() => {
							tries += 1
							return Effect.fail(
								new Socket.SocketError({
									reason: new Socket.SocketOpenError({ kind: 'Unknown', cause }),
								}),
							)
						}),
						writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
					}),
				),
			ended: () => Effect.void,
		})
		const reach = yield* Effect.scoped(
			Effect.gen(function* () {
				const cores = yield* Cores
				yield* cores.client('core-1')
				yield* TestClock.adjust('1 hour')
				return yield* Stream.runHead(cores.reachable('core-1'))
			}),
		).pipe(
			Effect.provide(
				Cores.layer.pipe(
					Layer.provide(Reactivity.layer),
					Layer.provide(Layer.succeed(CoreSocket)(failing)),
				),
			),
		)
		return { tries, reach: Option.getOrUndefined(reach) }
	})

it.effect('a Core not on the account is tried once, not forever', () =>
	Effect.gen(function* () {
		const gone = yield* triesInAnHour(new CoreNotOnAccount({ coreId: 'core-1' }))
		expect(gone).toEqual({ tries: 1, reach: 'notOnAccount' })
		const offline = yield* triesInAnHour(new Error('offline'))
		expect(offline.tries).toBeGreaterThan(100)
		expect(offline.reach).toBe('offline')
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
