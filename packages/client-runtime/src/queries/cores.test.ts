import type { AccountState } from '@amberite/contracts/desktop'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Reactivity from 'effect/reactivity/Reactivity'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Desktop } from '../desktop.ts'
import { knownAccount } from './account.testing.ts'
import { AccountCores } from './cores.ts'

it.effect('lists the Cores again once an unreachable backend answers', () =>
	Effect.gen(function* () {
		const account = yield* SubscriptionRef.make<AccountState>({
			_tag: 'Unreachable',
			userId: 'me',
		})
		const desktop = Layer.succeed(Desktop)({
			WatchAccount: () => SubscriptionRef.changes(account),
		} as Partial<Desktop['Service']> as Desktop['Service'])
		const layer = Layer.merge(AccountCores.layer, Query.layer()).pipe(
			Layer.provideMerge(desktop),
			Layer.provideMerge(Reactivity.layer),
		)
		yield* Effect.gen(function* () {
			const settled = yield* Queue.unbounded<string>()
			yield* AccountCores.changes({}).pipe(
				Stream.filter((result) => !AsyncResult.isInitial(result) && !result.waiting),
				Stream.runForEach((result) => Queue.offer(settled, result._tag)),
				Effect.forkScoped,
			)
			expect(yield* Queue.take(settled)).toBe('Failure')
			yield* SubscriptionRef.set(account, knownAccount('me'))
			yield* Queue.take(settled).pipe(Effect.repeat({ until: (tag) => tag === 'Success' }))
		}).pipe(Effect.provide(layer))
	}),
)
