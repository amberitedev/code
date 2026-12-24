import { ListedCore } from '@amberite/contracts/backend'
import { AccountState } from '@amberite/contracts/desktop'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Desktop } from '../desktop.ts'

/** The backend could not list the account's Cores. */
export class CoresUnlisted extends Schema.TaggedError<CoresUnlisted>()('CoresUnlisted', {}) {}

const RETRY = ['cores/AccountCores/retry']

/**
 * The account's Cores, live; null while signed out. It fails while the backend was not reached
 * since the sign-in, and opens again once it is.
 */
export class AccountCores extends Query.StreamService<AccountCores>()('cores/AccountCores', {
	args: {},
	success: Schema.NullOr(Schema.Array(ListedCore)),
	error: CoresUnlisted,
	reactivityKeys: () => RETRY,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const reactivity = yield* Reactivity.Reactivity
			const retry = yield* FiberHandle.make()
			// A failure closes the stream, so whatever comes after it opens another.
			const reopen = desktop.WatchAccount().pipe(
				Stream.filter((account) => account._tag !== 'Unreachable'),
				Stream.take(1),
				Stream.runDrain,
				Effect.andThen(reactivity.invalidate(RETRY)),
			)
			return () =>
				desktop.WatchAccount().pipe(
					Stream.orDie,
					Stream.mapEffect(
						AccountState.match({
							SignedOut: () => Effect.succeed(null),
							Known: ({ cores }) => Effect.succeed(cores),
							Unreachable: () =>
								Effect.andThen(FiberHandle.run(retry, reopen), Effect.fail(new CoresUnlisted())),
						}),
					),
					Stream.changes,
				)
		}),
	)
}
