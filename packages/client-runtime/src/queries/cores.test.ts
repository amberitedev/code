import { InvalidCredentials } from '@amberite/contracts/backend'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as TestClock from 'effect/testing/TestClock'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Backend } from '../backend.ts'
import { Session } from '../session.ts'
import { AccountCores } from './cores.ts'

it.effect('asks for the Cores again while the backend is down, seldom, until it answers', () => {
	let down = true
	let asked = 0
	const backend = Layer.succeed(Backend)({
		ListCores: () =>
			Effect.suspend(() => {
				asked += 1
				return down ? Effect.fail(new InvalidCredentials({ message: 'down' })) : Effect.succeed([])
			}),
	} as Partial<Backend['Service']> as Backend['Service'])
	const layer = Layer.merge(AccountCores.layer, Query.layer()).pipe(
		Layer.provideMerge(backend),
		Layer.provideMerge(Reactivity.layer),
		Layer.provideMerge(Session.layer),
	)
	return Effect.gen(function* () {
		yield* Session.set({ session: 'token', userId: 'me' })
		const settled = yield* Queue.unbounded<string>()
		yield* AccountCores.changes({}).pipe(
			Stream.filter((result) => !AsyncResult.isInitial(result) && !result.waiting),
			Stream.runForEach((result) => Queue.offer(settled, result._tag)),
			Effect.forkScoped,
		)
		expect(yield* Queue.take(settled)).toBe('Failure')
		yield* TestClock.adjust('1 hour')
		expect(asked).toBeGreaterThan(5)
		expect(asked).toBeLessThan(25)
		// Another account is asked for at once, with no time passing.
		down = false
		yield* Session.set({ session: 'another token', userId: 'another' })
		yield* Queue.take(settled).pipe(Effect.repeat({ until: (tag) => tag === 'Success' }))
	}).pipe(Effect.provide(layer))
})
