import { Forbidden, type SharedInstanceSummary } from '@amberite/contracts/backend'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Backend } from '../backend.ts'
import { Session } from '../session.ts'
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

const signIn = (userId: string) => Session.set({ session: `token-${userId}`, userId })

it.effect('follows who is signed in, also after the backend refused one account', () => {
	const backend = Layer.effect(
		Backend,
		Effect.map(Session, ({ signedIn }) =>
			Backend.of({
				ListSharedInstances: () =>
					Effect.flatMap(SubscriptionRef.get(signedIn), (account) =>
						account?.userId === 'barred'
							? Effect.fail(Forbidden.of('sharingBlocked'))
							: Effect.succeed([share('mine', 'me'), share('theirs', 'friend')]),
					),
			} as Partial<Backend['Service']> as Backend['Service']),
		),
	)
	const layer = Layer.merge(AccessibleShares.layer, Query.layer()).pipe(
		Layer.provideMerge(backend),
		Layer.provideMerge(Session.layer),
	)
	return Effect.gen(function* () {
		const lists = yield* Queue.unbounded<ReadonlyArray<readonly [string, boolean]>>()
		yield* AccessibleShares.changes({}).pipe(
			Stream.filter(AsyncResult.isSuccess),
			Stream.map(({ value }) => value),
			Stream.runForEach((shares) =>
				Queue.offer(
					lists,
					shares.map(({ id, owned }) => [id, owned] as const),
				),
			),
			Effect.forkScoped,
		)
		const mine = [
			['mine', true],
			['theirs', false],
		]
		expect(yield* Queue.take(lists)).toEqual([])
		yield* signIn('me')
		expect(yield* Queue.take(lists)).toEqual(mine)
		yield* signIn('barred')
		expect(yield* Queue.take(lists)).toEqual([])
		yield* signIn('me')
		expect(yield* Queue.take(lists)).toEqual(mine)
	}).pipe(Effect.provide(layer))
})
