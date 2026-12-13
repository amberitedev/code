import type { AuthSession } from '@amberite/contracts/backend'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SubscriptionRef from 'effect/SubscriptionRef'

/** A session token the backend answered with, and the account it signs in to. */
export type SignedIn = { readonly token: string; readonly userId: string }

/**
 * Who is signed in to our backend on this device, from the `AuthSession` that `LogIn` and
 * `RefreshSession` answer with, or null. The backend client sends its token with each call.
 *
 * Keeping it across restarts is the host's job (the desktop keeps it outside the page), so this
 * only holds it while the page runs.
 */
export class Session extends Context.Service<
	Session,
	{ readonly signedIn: SubscriptionRef.SubscriptionRef<SignedIn | null> }
>()('@amberite/client-runtime/session') {
	static readonly layer = Layer.effect(
		Session,
		Effect.map(SubscriptionRef.make<SignedIn | null>(null), (signedIn) => Session.of({ signedIn })),
	)

	/** Signs in with an `AuthSession`, or out with null. */
	static readonly set = (session: Pick<AuthSession, 'session' | 'userId'> | null) =>
		Effect.flatMap(Session, ({ signedIn }) =>
			SubscriptionRef.set(signedIn, session && { token: session.session, userId: session.userId }),
		)
}
