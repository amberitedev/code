import { Effect } from 'effect'

import { CurrentUser } from '../common/auth'
import { refuse } from '../common/failure'
import { Db } from '../common/services'
import type { Handlers } from '../served'

// Staff tools: accounts barred from sharing (`sharing_blacklist`, checked with each caller's
// session in `sharer`) and quarantined shares, whose files nobody can read.

const requireModerator = Effect.gen(function* () {
	const user = yield* CurrentUser
	if (user.role !== 'admin' && user.role !== 'moderator')
		return yield* refuse('not_moderator', 'Moderator access is required')
})

export const moderationHandlers = {
	GetBlacklistStatus: ({ user_id }) =>
		Effect.gen(function* () {
			const db = yield* Db
			return {
				blacklisted: !!(yield* db.first(
					'SELECT 1 FROM sharing_blacklist WHERE user_id = ?',
					user_id,
				)),
			}
		}),
	BlacklistUsers: ({ user_ids }) =>
		Effect.gen(function* () {
			yield* requireModerator
			const db = yield* Db
			yield* db.run(
				'INSERT OR IGNORE INTO sharing_blacklist (user_id) SELECT value FROM json_each(?)',
				JSON.stringify(user_ids),
			)
		}),
	UnblacklistUsers: ({ user_ids }) =>
		Effect.gen(function* () {
			yield* requireModerator
			const db = yield* Db
			yield* db.run(
				'DELETE FROM sharing_blacklist WHERE user_id IN (SELECT value FROM json_each(?))',
				JSON.stringify(user_ids),
			)
		}),
	DeleteModeratedFile: ({ id }) =>
		Effect.gen(function* () {
			yield* requireModerator
			const db = yield* Db
			// Files are opaque to the backend, so quarantining the instance is what it can do.
			yield* db.run('UPDATE shared_instances SET quarantine = 1 WHERE id = ?', id)
		}),
} satisfies Handlers
