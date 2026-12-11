import { cache, type ModrinthUser } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

/**
 * A Modrinth user, read past the App's cache, or `null` when it can't be read: `useUserQuery(id)`.
 * Disable it with `undefined` args where the old `userId` was empty.
 */
export class GetUser extends Query.Service<GetUser>()('users/GetUser', {
	args: { userId: Schema.String },
	success: wire<ModrinthUser | null>(),
	staleTime: '30 seconds',
}) {
	// PORT: helpers/cache.js (A1) `get_user` makes this call.
	static readonly layer = this.toLayer(({ userId }) =>
		Local.use((local) =>
			local.call(cache.GetCachedUser, {
				params: { id: userId },
				query: { cacheBehaviour: 'bypass' },
			}),
		).pipe(Effect.orElseSucceed(() => null)),
	)
}
