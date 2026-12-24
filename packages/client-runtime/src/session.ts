import type { AuthSession } from '@amberite/contracts/backend'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

/** A session token the backend answered with, and the account it signs in to. */
export type SignedIn = { readonly token: string; readonly userId: string }

/**
 * Who is signed in to our backend on this device, from the `AuthSession` that `SignInWithMinecraft` and
 * `RefreshSession` answer with, or null. The backend client sends its token with each call.
 *
 * Keeping it across restarts is the host's job: the desktop keeps it in Rust, and the page
 * `follow`s it.
 */
export class Session extends Context.Service<
	Session,
	{ readonly signedIn: SubscriptionRef.SubscriptionRef<SignedIn | null> }
>()('@amberite/client-runtime/session') {
	static readonly layer = Layer.effect(
		Session,
		Effect.map(SubscriptionRef.make<SignedIn | null>(null), (signedIn) => Session.of({ signedIn })),
	)

	/**
	 * Follows a host that keeps the session itself: each value of `signedIn` replaces it, signed
	 * out until the first one. The stream ending or failing leaves the last value.
	 */
	static readonly follow = <E, R>(signedIn: Stream.Stream<SignedIn | null, E, R>) =>
		Layer.effect(
			Session,
			Effect.gen(function* () {
				const ref = yield* SubscriptionRef.make<SignedIn | null>(null)
				yield* signedIn.pipe(
					Stream.runForEach((value) => SubscriptionRef.set(ref, value)),
					Effect.catchCause((cause) => Effect.logWarning('Stopped following the session', cause)),
					Effect.forkScoped,
				)
				return Session.of({ signedIn: ref })
			}),
		)

	/** Signs in with an `AuthSession`, or out with null. */
	static readonly set = (session: Pick<AuthSession, 'session' | 'userId'> | null) =>
		Effect.flatMap(Session, ({ signedIn }) =>
			SubscriptionRef.set(signedIn, session && { token: session.session, userId: session.userId }),
		)
}
