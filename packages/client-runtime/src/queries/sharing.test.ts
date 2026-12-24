import type { SharedInstanceSummary } from '@amberite/contracts/backend'
import type { AccountState } from '@amberite/contracts/desktop'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Desktop } from '../desktop.ts'
import { knownAccount } from './account.testing.ts'
import { AccessibleShares } from './sharing.ts'

const share = (id: string, ownerId: string): SharedInstanceSummary => ({
	id,
	name: id,
	icon: null,
	iconConfig: null,
	ownerId,
	version: 1,
	gameVersion: '1.21.1',
	loader: 'fabric',
})

it.effect('lists the shares of whoever is signed in, live, and which they own', () =>
	Effect.gen(function* () {
		const account = yield* SubscriptionRef.make<AccountState>({ _tag: 'SignedOut' })
		const desktop = Layer.succeed(Desktop)({
			WatchAccount: () => SubscriptionRef.changes(account),
		} as Partial<Desktop['Service']> as Desktop['Service'])
		const layer = Layer.merge(AccessibleShares.layer, Query.layer()).pipe(
			Layer.provideMerge(desktop),
		)
		yield* Effect.gen(function* () {
			const lists = yield* Queue.unbounded<ReadonlyArray<readonly [string, boolean]>>()
			yield* AccessibleShares.changes({}).pipe(
				Stream.filter(AsyncResult.isSuccess),
				Stream.map(({ value }) => value.map(({ id, owned }) => [id, owned] as const)),
				Stream.runForEach((shares) => Queue.offer(lists, shares)),
				Effect.forkScoped,
			)
			expect(yield* Queue.take(lists)).toEqual([])
			const theirs = share('theirs', 'friend')
			yield* SubscriptionRef.set(account, knownAccount('me', [share('mine', 'me'), theirs]))
			expect(yield* Queue.take(lists)).toEqual([
				['mine', true],
				['theirs', false],
			])
			yield* SubscriptionRef.set(account, knownAccount('me', [theirs]))
			expect(yield* Queue.take(lists)).toEqual([['theirs', false]])
			yield* SubscriptionRef.set(account, { _tag: 'SignedOut' })
			expect(yield* Queue.take(lists)).toEqual([])
		}).pipe(Effect.provide(layer))
	}),
)
