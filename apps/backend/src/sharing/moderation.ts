import { CurrentAccount, Forbidden } from '@amberite/contracts/backend'
import { idList } from '../common/json'
import * as Effect from 'effect/Effect'

import { first, run } from '../common/services'
import type { Handlers } from '../served'

// Staff tools: accounts barred from sharing (`sharing_blacklist`, checked with each caller's
// session in `sharer`) and quarantined shares, whose files nobody can read.

const requireModerator = Effect.gen(function* () {
	const user = yield* CurrentAccount
	if (user.role !== 'admin' && user.role !== 'moderator') return yield* Forbidden.of('notModerator')
})

export const moderationHandlers = {
	GetBlacklistStatus: Effect.fn('sharing.moderation.GetBlacklistStatus')(function* ({ userId }) {
		if (userId !== (yield* CurrentAccount).id) yield* requireModerator
		return {
			blacklisted: !!(yield* first`SELECT 1 FROM sharing_blacklist WHERE user_id = ${userId}`),
		}
	}),
	BlacklistUsers: Effect.fn('sharing.moderation.BlacklistUsers')(function* ({ userIds }) {
		yield* requireModerator
		yield* run`INSERT OR IGNORE INTO sharing_blacklist (user_id) SELECT value FROM json_each(${idList(userIds)})`
	}),
	UnblacklistUsers: Effect.fn('sharing.moderation.UnblacklistUsers')(function* ({ userIds }) {
		yield* requireModerator
		yield* run`DELETE FROM sharing_blacklist WHERE user_id IN (SELECT value FROM json_each(${idList(userIds)}))`
	}),
	DeleteModeratedFile: Effect.fn('sharing.moderation.DeleteModeratedFile')(function* ({ id }) {
		yield* requireModerator
		// Files are opaque to the backend, so quarantining the instance is what it can do.
		yield* run`UPDATE shared_instances SET quarantine = 1 WHERE id = ${id}`
	}),
} satisfies Handlers
