import { localAccounts } from '@amberite/contracts/app'
import { cache } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import {
	type AuthFlow,
	type AuthRequestOptions,
	GetAuth,
	RequestSignIn,
} from '@amberite/effect-ui/providers/auth'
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

export const makeRequestSignInLive = (
	run: (args: {
		readonly redirectPath: string
		readonly flow?: AuthFlow | undefined
		readonly options?: AuthRequestOptions | undefined
	}) => Effect.Effect<void>,
) => RequestSignIn.toLayer(run)

// PORT: ROOT provides `makeRequestSignInLive` with App's sign-in flow; a component that changes
// the user invalidates `GetAuth` in place of the old write-back `watch`.
export const RequestSignInNoop = RequestSignIn.toLayer(() => Effect.void)
