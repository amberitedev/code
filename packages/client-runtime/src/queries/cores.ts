import { ListedCore } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Session } from '../session.ts'

/** The backend could not list the account's Cores. */
export class CoresUnlisted extends Schema.TaggedError<CoresUnlisted>()('CoresUnlisted', {}) {}

/** The account's Cores, asked of the backend once per sign-in; null while signed out. */
export class AccountCores extends Query.StreamService<AccountCores>()('cores/AccountCores', {
	args: {},
	success: Schema.NullOr(Schema.Array(ListedCore)),
	error: CoresUnlisted,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const { signedIn } = yield* Session
			return () =>
				SubscriptionRef.changes(signedIn).pipe(
					Stream.switchMap((account) =>
						account === null
							? Stream.succeed(null)
							: Stream.fromEffect(
									backend.ListCores().pipe(Effect.mapError(() => new CoresUnlisted())),
								),
					),
				)
		}),
	)
}
