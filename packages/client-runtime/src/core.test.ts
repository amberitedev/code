import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Socket } from 'effect/socket'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { CoreSocket, Cores } from './core.ts'

/** A `CoreSocket` that records each open under `name` and carries nothing. */
const recording = (name: string, opened: Array<string>) =>
	CoreSocket.of((coreId) =>
		Effect.sync(() => {
			opened.push(`${name} ${coreId}`)
			return Socket.make({
				reader: Effect.never,
				writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
			})
		}),
	)

it.effect('a Core client opens the socket its layer was given, not its caller', () =>
	Effect.gen(function* () {
		const opened: Array<string> = []
		yield* Effect.scoped(Effect.flatMap(Cores, (cores) => cores.client('core-1'))).pipe(
			Effect.provide(
				Cores.layer.pipe(Layer.provide(Layer.succeed(CoreSocket)(recording('given', opened)))),
			),
			// The App's root holds the host's own socket, as the desktop host provides it.
			Effect.provideService(CoreSocket, recording('host', opened)),
		)
		expect(opened).toEqual(['given core-1'])
	}),
)
