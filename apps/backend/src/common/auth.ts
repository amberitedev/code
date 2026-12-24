import { D1Client } from '@effect/sql-d1/D1Client'
import {
	AccountAuth,
	AccountLocked,
	type AuthSession,
	CoreAuth,
	CoreRemoved,
	CurrentAccount,
	CurrentCore,
	DevAuth,
	InvalidCredentials,
	NotFound,
	type User,
	type UserLock,
	type UserSession,
} from '@amberite/contracts/backend'
import type * as Digest from 'effect/crypto/Digest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Headers } from 'effect/http'

import { digest, randomId } from './crypto'
import { Bindings, CallerIp, first, Origin, run } from './services'
import type { Env, UserRow } from './types'
import { inIso, nowIso } from '../common/time'

declare module '@amberite/contracts/backend' {
	interface SignedInAccount extends AccountRow {}
	interface SignedInCore extends CoreRow {}
}

export interface SessionRow {
	id: string
	token_hash: string
	user_id: string
	created: string
	last_login: string
	expires: string
	refresh_expires: string
	user_agent: string
	ip: string
}

/** The bearer token a request carries, or an empty string. */
export const tokenOf = (headers: Headers.Headers) =>
	(headers.authorization ?? '').replace(/^Bearer /i, '')

export const invalidCredentials = () =>
	new InvalidCredentials({ message: 'Invalid Authentication Credentials' })

const accountLocked = () =>
	new AccountLocked({ message: 'Your account is locked and cannot perform this action' })

/** The signed-in account: its user, its session, and whether sharing is closed to it. */
export interface AccountRow extends UserRow {
	session_id: string
	session_created: string
	expires: string
	refresh_expires: string
	blacklisted: number
}

/**
 * The account a session token belongs to, read with its session and locks in one statement, since
 * every signed-in call pays for it. `refresh` accepts a session past its expiry but not its
 * refresh expiry.
 */
export const accountFor = Effect.fn('common.auth.accountFor')(function* (
	token: string,
	refresh = false,
) {
	if (!token.startsWith('mra_')) return yield* invalidCredentials()
	const row = yield* first<
		AccountRow & { locked: number }
	>`SELECT u.*, s.id AS session_id, s.created AS session_created, s.expires, s.refresh_expires, EXISTS(SELECT 1 FROM user_locks l WHERE l.user_id = u.id) AS locked, EXISTS(SELECT 1 FROM sharing_blacklist b WHERE b.user_id = u.id) AS blacklisted FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ${yield* digest(token)}`
	if (!row || (refresh ? row.refresh_expires : row.expires) <= (yield* nowIso))
		return yield* invalidCredentials()
	if (row.locked) return yield* accountLocked()
	return row
})

/** The Core a Core key belongs to, with whether its owner is locked or may not use sharing. */
export interface CoreRow {
	id: string
	owner_id: string
	name: string
	address: string
	cert_fingerprint: string | null
	public_address: string | null
	version: string | null
	created: string
	last_seen: string
	key_hash: string
	owner_locked: number
	owner_blacklisted: number
}

/**
 * The listed Core a key belongs to. A key of a Core since removed from its account gets
 * `CoreRemoved`, so the Core un-pairs on that answer and on no other.
 */
export const listedCoreFor = Effect.fn('common.auth.listedCoreFor')(function* (key: string) {
	if (!key.startsWith('amc_')) return yield* invalidCredentials()
	const core =
		yield* first<CoreRow>`SELECT c.*, EXISTS(SELECT 1 FROM user_locks l WHERE l.user_id = c.owner_id) AS owner_locked, EXISTS(SELECT 1 FROM sharing_blacklist b WHERE b.user_id = c.owner_id) AS owner_blacklisted FROM cores c WHERE c.key_hash = ${yield* digest(key)}`
	if (!core)
		return yield* new CoreRemoved({
			message: 'This Core was removed from its account. Pair it again.',
		})
	return core
})

/**
 * The dev runner's calls: only on a local dev backend reached on this machine, with its secret.
 * The hostname is the one the request reached, never a header a call could set.
 */
const requireLocal = (env: Env, origin: string, headers: Headers.Headers) =>
	env.LOCAL_DEV === 'true' &&
	['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname) &&
	!!env.LOCAL_DEV_SECRET &&
	headers['x-local-dev-secret'] === env.LOCAL_DEV_SECRET
		? Effect.void
		: Effect.fail(NotFound.of('hidden'))

/** The three credentials, checked from each call's headers. */
export const authLayer = Layer.mergeAll(
	Layer.effect(AccountAuth)(
		Effect.map(
			Effect.context<D1Client | Digest.Digest>(),
			(services) =>
				(effect, { headers }) =>
					accountFor(tokenOf(headers)).pipe(
						Effect.provide(services),
						Effect.flatMap((account) => Effect.provideService(effect, CurrentAccount, account)),
					),
		),
	),
	Layer.effect(CoreAuth)(
		Effect.map(
			Effect.context<D1Client | Digest.Digest>(),
			(services) =>
				(effect, { headers }) =>
					listedCoreFor(tokenOf(headers)).pipe(
						Effect.provide(services),
						Effect.flatMap((core) => Effect.provideService(effect, CurrentCore, core)),
					),
		),
	),
	Layer.effect(DevAuth)(
		Effect.gen(function* () {
			const env = yield* Bindings
			return (effect, { headers }) =>
				Effect.gen(function* () {
					yield* requireLocal(env, yield* Origin, headers)
					return yield* effect
				})
		}),
	),
)

export const accountLock = (userId: string) =>
	first<UserLock>`SELECT locked_by AS lockedBy,reason,created FROM user_locks WHERE user_id = ${userId}`

export const requireUnlocked = (userId: string) =>
	Effect.flatMap(accountLock(userId), (lock) => (lock ? Effect.fail(accountLocked()) : Effect.void))

/** A profile. The account's own fields only with `full`. */
export function publicUser(user: UserRow, full = false): User {
	return {
		id: user.id,
		username: user.username,
		avatarUrl: user.avatar_url,
		bio: user.bio,
		created: user.created,
		role: user.role,
		email: full ? user.email : null,
		emailVerified: full ? Boolean(user.email_verified) : null,
		hasPassword: full ? Boolean(user.password_hash) : null,
		hasTotp: full ? Boolean(user.totp_secret) : null,
		allowFriendRequests: full ? Boolean(user.allow_friend_requests) : null,
	}
}

export function sessionDetails(row: SessionRow, current = false): UserSession {
	return {
		id: row.id,
		userId: row.user_id,
		created: row.created,
		lastLogin: row.last_login,
		expires: row.expires,
		refreshExpires: row.refresh_expires,
		userAgent: row.user_agent,
		ip: row.ip,
		current,
	}
}

/** A new session row for `userId`, described by the call's headers, and its token. */
const newSession = Effect.fn('common.auth.newSession')(function* (
	headers: Headers.Headers,
	userId: string,
	refreshExpires?: string,
) {
	const token = `mra_${yield* randomId(60)}`
	const now = yield* nowIso
	const row: SessionRow = {
		id: yield* randomId(),
		token_hash: yield* digest(token),
		user_id: userId,
		created: now,
		last_login: now,
		expires: yield* inIso(14 * 86400000),
		refresh_expires: refreshExpires ?? (yield* inIso(60 * 86400000)),
		user_agent: headers['user-agent'] ?? 'Unknown',
		ip: (yield* CallerIp) ?? '127.0.0.1',
	}
	return { row, token }
})

/** A new session for `userId`, described by the call's headers. */
export const issueSession = Effect.fn('common.auth.issueSession')(function* (
	headers: Headers.Headers,
	userId: string,
) {
	yield* requireUnlocked(userId)
	const { row, token } = yield* newSession(headers, userId)
	yield* run`INSERT INTO sessions (id,token_hash,user_id,created,last_login,expires,refresh_expires,user_agent,ip) VALUES (${row.id},${row.token_hash},${row.user_id},${row.created},${row.last_login},${row.expires},${row.refresh_expires},${row.user_agent},${row.ip})`
	return { ...sessionDetails(row), session: token } satisfies AuthSession
})

/** A session that replaces `account`'s, keeping its refresh expiry. */
export const rotateSession = Effect.fn('common.auth.rotateSession')(function* (
	headers: Headers.Headers,
	account: AccountRow,
) {
	const { row, token } = yield* newSession(headers, account.id, account.refresh_expires)
	// Replacing the old row in one statement makes rotation atomic and rejects replays.
	const claimed =
		yield* first`UPDATE sessions SET id = ${row.id}, token_hash = ${row.token_hash}, created = ${row.created}, last_login = ${row.last_login}, expires = ${row.expires}, user_agent = ${row.user_agent}, ip = ${row.ip} WHERE id = ${account.session_id} AND refresh_expires > ${row.created} RETURNING id`
	if (!claimed) return yield* invalidCredentials()
	return { ...sessionDetails(row), session: token } satisfies AuthSession
})

// Port of labrinth's issue_auth_sessions. The website asks for `appSession` when it signs the App
// in, so the App keeps a session of its own instead of sharing the browser's.
export const issueAuthSessions = Effect.fn('common.auth.issueAuthSessions')(function* (
	headers: Headers.Headers,
	userId: string,
	appSession: boolean | undefined,
) {
	const session = yield* issueSession(headers, userId)
	if (!appSession) return session
	return {
		...session,
		appSession: (yield* issueSession(headers, userId)).session,
	} satisfies AuthSession
})

// `username` and `email` ignore case by their column. Saying so again in a query makes D1 skip
// their index and read every account.
export const findUser = (id: string) =>
	first<UserRow>`SELECT * FROM users WHERE id = ${id} OR username = ${id}`
