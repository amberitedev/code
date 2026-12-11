import { CurrentAccount, Forbidden } from '@amberite/contracts/backend'
import { Effect } from 'effect'

import { first, run } from '../common/services'
import type { Handlers } from '../served'

// Staff tools: accounts barred from sharing (`sharing_blacklist`, checked with each caller's
// session in `sharer`) and quarantined shares, whose files nobody can read.

const requireModerator = Effect.gen(function* () {
	const user = yield* CurrentAccount
	if (user.role !== 'admin' && user.role !== 'moderator')
		return yield* new Forbidden({ message: 'Moderator access is required' })
})

export const moderationHandlers = {
	GetBlacklistStatus: ({ userId }) =>
		Effect.gen(function* () {
			return {
				blacklisted: !!(yield* first`SELECT 1 FROM sharing_blacklist WHERE user_id = ${userId}`),
			}
		}),
	BlacklistUsers: ({ userIds }) =>
		Effect.gen(function* () {
			yield* requireModerator
			yield* run`INSERT OR IGNORE INTO sharing_blacklist (user_id) SELECT value FROM json_each(${JSON.stringify(userIds)})`
		}),
	UnblacklistUsers: ({ userIds }) =>
		Effect.gen(function* () {
			yield* requireModerator
			yield* run`DELETE FROM sharing_blacklist WHERE user_id IN (SELECT value FROM json_each(${JSON.stringify(userIds)}))`
		}),
	DeleteModeratedFile: ({ id }) =>
		Effect.gen(function* () {
			yield* requireModerator
			// Files are opaque to the backend, so quarantining the instance is what it can do.
			yield* run`UPDATE shared_instances SET quarantine = 1 WHERE id = ${id}`
		}),
} satisfies Handlers
