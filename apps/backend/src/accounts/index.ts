// Port of apps/labrinth/src/routes/internal/session.rs, AGPL-3.0-only.
import { D1Client } from '@effect/sql-d1/D1Client'
import { CurrentAccount, Forbidden, InvalidInput, NotFound } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import {
	accountFor,
	findUser,
	publicUser,
	rotateSession,
	sessionDetails,
	tokenOf,
	type SessionRow,
} from '../common/auth'
import { digest } from '../common/crypto'
import { all, first, run } from '../common/services'
import { nowIso } from '../common/time'
import type { Handlers } from '../served'
import { minecraftHandlers, revalidateSessions } from './minecraft'

const invalid = (message: string) => new InvalidInput({ message })

/** `value` as `schema` takes it, or `InvalidInput` with the first check's message. */
export const valid = <T>(schema: Schema.Codec<T>, value: unknown) =>
	Effect.mapError(Schema.decodeUnknownEffect(schema)(value), (error) => invalid(error.message))

/** The account the caller, an admin, acts on, which may be staff only when `staff`. */
const adminTarget = Effect.fn('accounts.adminTarget')(function* (id: string, staff = false) {
	const actor = yield* CurrentAccount
	if (actor.role !== 'admin') return yield* Forbidden.of('notAdmin')
	const target = yield* findUser(id)
	if (!target) return yield* NotFound.of('user')
	if (!staff && (target.role === 'admin' || target.role === 'moderator'))
		return yield* Forbidden.of('staffAccount')
	return { actor, target }
})

export const accountHandlers = {
	...minecraftHandlers,
	RefreshSession: (_, { headers }) =>
		Effect.flatMap(accountFor(tokenOf(headers), true), (account) =>
			rotateSession(headers, account),
		),
	LogOut: Effect.fn('accounts.LogOut')(function* () {
		const user = yield* CurrentAccount
		yield* run`DELETE FROM sessions WHERE id = ${user.session_id}`
		yield* revalidateSessions(user.id)
	}),
	ListSessions: Effect.fn('accounts.ListSessions')(function* () {
		const current = yield* CurrentAccount
		const sessions =
			yield* all<SessionRow>`SELECT * FROM sessions WHERE user_id = ${current.id} AND expires > ${yield* nowIso} ORDER BY created DESC`
		return sessions.map((row) => sessionDetails(row, row.id === current.session_id))
	}),
	DeleteSession: Effect.fn('accounts.DeleteSession')(function* ({ id }) {
		const user = yield* CurrentAccount
		const deleted =
			yield* all`DELETE FROM sessions WHERE user_id = ${user.id} AND (id = ${id} OR token_hash = ${yield* digest(id)}) RETURNING 1`
		if (deleted.length) yield* revalidateSessions(user.id)
	}),
	GetCurrentUser: () => Effect.map(CurrentAccount, (user) => publicUser(user, true)),
	UnlockUser: Effect.fn('accounts.UnlockUser')(function* ({ id }) {
		const { target } = yield* adminTarget(id, true)
		const deleted = yield* first`DELETE FROM user_locks WHERE user_id = ${target.id} RETURNING 1`
		if (!deleted) return yield* NotFound.of('userLock')
	}),
	RevokeUserSessions: Effect.fn('accounts.RevokeUserSessions')(function* ({ id }) {
		const { target } = yield* adminTarget(id, true)
		// This backend only issues sessions; personal access tokens are not supported.
		yield* run`DELETE FROM sessions WHERE user_id = ${target.id}`
		yield* revalidateSessions(target.id)
	}),
	LockUser: Effect.fn('accounts.LockUser')(function* ({ id, reason: rawReason }) {
		const { actor, target } = yield* adminTarget(id)
		const reason = rawReason.trim()
		if (!reason) return yield* invalid('Lock reason must not be empty')
		const sql = yield* D1Client
		yield* Effect.orDie(
			sql.batch([
				sql`INSERT INTO user_locks (user_id,locked_by,reason,created) VALUES (${target.id},${actor.id},${reason},${yield* nowIso}) ON CONFLICT(user_id) DO UPDATE SET locked_by=excluded.locked_by,reason=excluded.reason,created=excluded.created`,
				sql`DELETE FROM sessions WHERE user_id = ${target.id}`,
			]),
		)
		yield* revalidateSessions(target.id)
	}),
} satisfies Handlers
