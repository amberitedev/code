import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import * as Reactivity from 'effect/reactivity/Reactivity'
import { Socket } from 'effect/socket'
import * as TestClock from 'effect/testing/TestClock'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { CoreSocket, Cores } from '../core.ts'
import { Engine } from '../engine.ts'
import { Workflows } from './workflows.ts'

/** The title bar watches a Core's installs all day, and nothing it does reaches the Core again. */
it.effect(
	"a Core's installs show again once anything reaches the Core, long after it was off",
	() => {
		let off = true
		const socket = Layer.succeed(CoreSocket)({
			open: () =>
				Effect.succeed(
					Socket.make({
						reader: Effect.suspend(() =>
							off
								? Effect.fail(
										new Socket.SocketError({
											reason: new Socket.SocketOpenError({ kind: 'Unknown', cause: 'off' }),
										}),
									)
								: Effect.succeed({ pull: Effect.never, upgrade: () => Effect.void }),
						),
						writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
					}),
				),
			ended: () => Effect.void,
		})
		const layer = Layer.merge(Workflows.layer, Query.layer()).pipe(
			Layer.provideMerge(Cores.layer),
			Layer.provideMerge(Layer.succeed(Engine)({} as Engine['Service'])),
			Layer.provideMerge(socket),
			Layer.provideMerge(Reactivity.layer),
		)
		return Effect.gen(function* () {
			const states: Array<string> = []
			yield* Workflows.changes({
				where: { _tag: 'Core', coreId: 'core-1', name: 'Core' },
			}).pipe(
				Stream.runForEach(({ _tag, waiting }) =>
					Effect.sync(() => states.push(waiting ? `${_tag}, asking` : _tag)),
				),
				Effect.forkScoped,
			)
			yield* TestClock.adjust('1 minute').pipe(Effect.repeat({ times: 60 }))
			expect(states.at(-1)).toBe('Failure')

			off = false
			yield* Effect.scoped(
				Effect.gen(function* () {
					yield* (yield* Cores).client('core-1')
					yield* TestClock.adjust('1 second').pipe(Effect.repeat({ times: 5 }))
					expect(states.at(-1)).toBe('Failure, asking')
				}),
			)
		}).pipe(Effect.provide(layer))
	},
)
