import { ListedCore } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Session } from '../session.ts'

/**
 * The account's Cores, asked of the backend once per sign-in, none while signed out. A list that
 * cannot be read is empty, so a screen still shows this machine's part.
 */
export class AccountCores extends Query.StreamService<AccountCores>()('cores/AccountCores', {
	args: {},
	success: Schema.Array(ListedCore),
	error: Schema.Never,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const session = yield* Session
			return () =>
				SubscriptionRef.changes(session.signedIn).pipe(
					Stream.switchMap((signedIn) =>
						signedIn === null
							? Stream.succeed([])
							: Stream.fromEffect(
									backend
										.ListCores()
										.pipe(
											Effect.catchCause((cause) =>
												Effect.as(Effect.logWarning('Could not list Cores', cause), []),
											),
										),
								),
					),
				)
		}),
	)
}
