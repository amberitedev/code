import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SubscriptionRef from 'effect/SubscriptionRef'

/**
 * Who is signed in to our backend on this device: the session token the backend's `LogIn` and
 * `RefreshSession` answer with, or null. The backend client sends it with each call.
 *
 * Keeping it across restarts is the host's job (the desktop keeps it outside the page), so this
 * only holds it while the page runs.
 */
export class Session extends Context.Service<
	Session,
	{ readonly token: SubscriptionRef.SubscriptionRef<string | null> }
>()('@amberite/client-runtime/session') {
	static readonly layer = Layer.effect(
		Session,
		Effect.map(SubscriptionRef.make<string | null>(null), (token) => Session.of({ token })),
	)

	/** Signs in with a token from `LogIn`, or out with null. */
	static readonly set = (token: string | null) =>
		Effect.flatMap(Session, (session) => SubscriptionRef.set(session.token, token))
}
