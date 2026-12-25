import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Session } from '@amberite/client-runtime/session'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, UiSchema } from 'effect/ui'

import { answer } from './servers.ts'

export const CoreRef = Schema.Struct({ id: Schema.String, name: Schema.String })

/** What removing a Core answers, for the Message of each component that removes one. */
export const CoreRemoval = { Removed: {}, Failed: { title: Schema.String, message: Schema.String } }
const Removal = UiSchema.TaggedEnum(CoreRemoval)

/**
 * Takes a Core off the account and forgets this device's session there. Its servers stay on it,
 * out of reach until it is added again.
 */
export class RemoveCore extends Command.Service<RemoveCore>()('servers/RemoveCore', {
	args: { core: CoreRef },
	success: Removal,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const desktop = yield* Desktop
			const { signedIn } = yield* Session
			return ({ core }) =>
				Effect.gen(function* () {
					// Already off the account: only this device's session is left to forget.
					yield* backend
						.RemoveCore({ id: core.id })
						.pipe(Effect.catchTags({ NotFound: () => Effect.void }))
					yield* desktop.RefreshAccount().pipe(Effect.ignore)
					const account = yield* SubscriptionRef.get(signedIn)
					if (account !== null)
						yield* desktop.SignOutOfCore({ coreId: core.id, account: account.userId })
				}).pipe(
					answer(
						() => Removal.Removed(),
						() =>
							Removal.Failed({
								title: `Could not remove ${core.name}`,
								message: 'Check your connection, then try again.',
							}),
					),
				)
		}),
	)
}
