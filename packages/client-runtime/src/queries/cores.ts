import { ListedCore } from '@amberite/contracts/backend'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Session } from '../session.ts'

/** The backend could not list the account's Cores. */
export class CoresUnlisted extends Schema.TaggedError<CoresUnlisted>()('CoresUnlisted', {}) {}

const RETRY = ['cores/AccountCores/retry']

/** A backend that is down hears from each App every 5 minutes at most. */
const retryDelay = (failures: number) =>
	Duration.min(Duration.seconds(2 ** failures), Duration.minutes(5))

/**
 * The account's Cores, asked of the backend once per sign-in; null while signed out. While the
 * backend cannot list them, it is asked again after growing delays.
 */
export class AccountCores extends Query.StreamService<AccountCores>()('cores/AccountCores', {
	args: {},
	success: Schema.NullOr(Schema.Array(ListedCore)),
	error: CoresUnlisted,
	reactivityKeys: () => RETRY,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const { signedIn } = yield* Session
			const reactivity = yield* Reactivity.Reactivity
			const retry = yield* FiberHandle.make()
			let failures = 0
			// A failure closes the stream, so the retry opens it again. Another account does not wait.
			const retryLater = (userId: string) =>
				Effect.suspend(() => {
					failures += 1
					const switched = SubscriptionRef.changes(signedIn).pipe(
						Stream.filter((now) => now?.userId !== userId),
						Stream.take(1),
						Stream.runForEach(() =>
							Effect.sync(() => {
								failures = 0
							}),
						),
					)
					return FiberHandle.run(
						retry,
						Effect.raceFirst(Effect.sleep(retryDelay(failures)), switched).pipe(
							Effect.andThen(reactivity.invalidate(RETRY)),
						),
					)
				})
			return () =>
				SubscriptionRef.changes(signedIn).pipe(
					Stream.switchMap((account) =>
						account === null
							? Stream.succeed(null)
							: Stream.fromEffect(
									backend.ListCores().pipe(
										Effect.tap(() =>
											Effect.sync(() => {
												failures = 0
											}),
										),
										Effect.tapError(() => retryLater(account.userId)),
										Effect.mapError(() => new CoresUnlisted()),
									),
								),
					),
				)
		}),
	)
}
