import { D1Client } from '@effect/sql-d1/D1Client'
import { CurrentAccount, Forbidden } from '@amberite/contracts/backend'
import { idList } from '../common/json'
import * as Effect from 'effect/Effect'

import { onlineReaders, tellMembers } from '../common/notifications'
import { first, run } from '../common/services'
import type { Handlers } from '../served'
import { send } from '../social/socket'

// Staff tools: accounts barred from sharing (`sharing_blacklist`, checked with each caller's
// session in `sharer`) and quarantined shares, whose files nobody can read.

const requireModerator = Effect.gen(function* () {
	const user = yield* CurrentAccount
	if (user.role !== 'admin' && user.role !== 'moderator') return yield* Forbidden.of('notModerator')
})

/** Sharing was closed or opened to `users`, which empties or fills their lists of shares. */
const tellBarred = (users: readonly string[]) =>
	send(users.map((to) => ({ to, messages: [], parts: ['shares'] })))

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
		yield* tellBarred(userIds)
	}),
	UnblacklistUsers: Effect.fn('sharing.moderation.UnblacklistUsers')(function* ({ userIds }) {
		yield* requireModerator
		yield* run`DELETE FROM sharing_blacklist WHERE user_id IN (SELECT value FROM json_each(${idList(userIds)}))`
		yield* tellBarred(userIds)
	}),
	DeleteModeratedFile: Effect.fn('sharing.moderation.DeleteModeratedFile')(function* ({ id }) {
		yield* requireModerator
		// Files are opaque to the backend, so quarantining the instance is what it can do.
		const sql = yield* D1Client
		const [, people] = yield* Effect.orDie(
			sql.batch([
				sql`UPDATE shared_instances SET quarantine = 1 WHERE id = ${id}`,
				onlineReaders(sql, sql`i.id = ${id}`),
			]),
		)
		yield* tellMembers(people, { id, list: 'users', summary: null })
	}),
} satisfies Handlers
