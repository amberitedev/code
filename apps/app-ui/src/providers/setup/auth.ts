import { localAccounts } from '@amberite/contracts/app'
import { cache } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { GetAuth } from '@amberite/effect-ui/providers/auth'
import { Effect } from 'effect'

/** Reads the active Modrinth account and its profile. Any failure reads as signed out. */
export const GetAuthLive = GetAuth.toLayer(
	Effect.map(
		Local,
		(local) => () =>
			Effect.gen(function* () {
				const credentials = yield* local.call(localAccounts.getActiveModrinthAccount)
				const user = credentials?.user_id
					? yield* local
							.call(cache.GetCachedUser, {
								params: { id: credentials.user_id },
								query: { cacheBehaviour: 'bypass' },
							})
							.pipe(Effect.orElseSucceed(() => null))
					: null
				return { session_token: credentials?.session ?? null, user }
			}).pipe(Effect.orElseSucceed(() => ({ session_token: null, user: null }))),
	),
)

// PORT: the auth provider's `requestSignIn(redirectPath, flow, options)`, a Command.Service in
// packages/effect-ui auth (UB04) that the App provides from ROOT's sign-in flow. A component that
// changes the user invalidates `GetAuth` in place of the old write-back `watch`.
