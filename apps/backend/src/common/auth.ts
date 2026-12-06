import { ApiFailure } from '@amberite/contracts/schema/protocol'
import { Context, Effect, Layer } from 'effect'
import { Headers } from 'effect/http'
import { RpcMiddleware } from 'effect/rpc'

import { digest, randomId } from './crypto'
import { invalidCredentials, notFound, refuse } from './failure'
import { Bindings, CallerIp, Db } from './services'
import type { UserRow } from './types'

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

const accountLocked = () =>
	refuse('account_locked', 'Your account is locked and cannot perform this action')

/** The signed-in account: its user, its session, and whether sharing is closed to it. */
export interface Account extends UserRow {
	session_id: string
	session_created: string
	expires: string
	refresh_expires: string
	blacklisted: number
}

export class CurrentUser extends Context.Service<CurrentUser, Account>()('CurrentUser') {}

/**
 * The account a session token belongs to, read with its session and locks in one statement, since
 * every signed-in call pays for it. `refresh` accepts a session past its expiry but not its
 * refresh expiry.
 */
export const accountFor = (token: string, refresh = false) =>
	Effect.gen(function* () {
		if (!token.startsWith('mra_')) return yield* invalidCredentials()
		const db = yield* Db
		const row = yield* db.first<Account & { locked: number }>(
			'SELECT u.*, s.id AS session_id, s.created AS session_created, s.expires, s.refresh_expires, EXISTS(SELECT 1 FROM user_locks l WHERE l.user_id = u.id) AS locked, EXISTS(SELECT 1 FROM sharing_blacklist b WHERE b.user_id = u.id) AS blacklisted FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
			yield* Effect.promise(() => digest(token)),
		)
		if (!row || (refresh ? row.refresh_expires : row.expires) <= new Date().toISOString())
			return yield* invalidCredentials()
		if (row.locked) return yield* accountLocked()
		return row as Account
	})

/** Calls made with a session. */
export class AccountAuth extends RpcMiddleware.Service<
	AccountAuth,
	{ provides: CurrentUser; requires: Db }
>()('AccountAuth', { error: ApiFailure }) {}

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

export class CallingCore extends Context.Service<CallingCore, CoreRow>()('CallingCore') {}

/** The Core a key belongs to, or null for a key no Core has. */
const coreFor = (key: string) =>
	Effect.gen(function* () {
		if (!key.startsWith('amc_')) return yield* invalidCredentials()
		const db = yield* Db
		return yield* db.first<CoreRow>(
			'SELECT c.*, EXISTS(SELECT 1 FROM user_locks l WHERE l.user_id = c.owner_id) AS owner_locked, EXISTS(SELECT 1 FROM sharing_blacklist b WHERE b.user_id = c.owner_id) AS owner_blacklisted FROM cores c WHERE c.key_hash = ?',
			yield* Effect.promise(() => digest(key)),
		)
	})

/**
 * The listed Core a key belongs to. A key of a Core since removed from its account gets
 * `core_removed`, so the Core un-pairs on that answer and on no other.
 */
export const listedCoreFor = (key: string) =>
	Effect.flatMap(coreFor(key), (core) =>
		core
			? Effect.succeed(core)
			: refuse('core_removed', 'This Core was removed from its account. Pair it again.'),
	)

/** Calls a signed-in Core makes with its key. */
export class CoreAuth extends RpcMiddleware.Service<
	CoreAuth,
	{ provides: CallingCore; requires: Db }
>()('CoreAuth', { error: ApiFailure }) {}

/**
 * The dev runner's calls: only on a local dev backend, from this machine, with its secret.
 * Anything else gets `not_found`, as if the call did not exist.
 */
export const requireLocal = (headers: Headers.Headers) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		// A call's own headers come after the request's, so they can only spoil this match.
		const hostname = (headers.host ?? '').replace(/:\d+$/, '')
		if (
			env.LOCAL_DEV !== 'true' ||
			!['localhost', '127.0.0.1', '[::1]'].includes(hostname) ||
			!env.LOCAL_DEV_SECRET ||
			headers['x-local-dev-secret'] !== env.LOCAL_DEV_SECRET
		)
			return yield* notFound()
	})

export class DevAuth extends RpcMiddleware.Service<DevAuth, { requires: Bindings }>()('DevAuth', {
	error: ApiFailure,
}) {}

/** The three credentials, checked from the call's headers. */
export const authLayer = Layer.mergeAll(
	Layer.succeed(AccountAuth)((effect, { headers }) =>
		Effect.flatMap(accountFor(tokenOf(headers)), (account) =>
			Effect.provideService(effect, CurrentUser, account),
		),
	),
	Layer.succeed(CoreAuth)((effect, { headers }) =>
		Effect.flatMap(listedCoreFor(tokenOf(headers)), (core) =>
			Effect.provideService(effect, CallingCore, core),
		),
	),
	Layer.succeed(DevAuth)((effect, { headers }) => Effect.andThen(requireLocal(headers), effect)),
)

export const accountLock = (userId: string) =>
	Effect.flatMap(Db, (db) =>
		db.first<{ locked_by: string; reason: string; created: string }>(
			'SELECT locked_by,reason,created FROM user_locks WHERE user_id = ?',
			userId,
		),
	)

export const requireUnlocked = (userId: string) =>
	Effect.flatMap(accountLock(userId), (lock) => (lock ? accountLocked() : Effect.void))

export function publicUser(user: UserRow, full = false) {
	return {
		id: user.id,
		username: user.username,
		avatar_url: user.avatar_url,
		raw_avatar_url: user.avatar_url,
		bio: user.bio,
		created: user.created,
		role: user.role,
		badges: 0,
		campaigns: { pride_26: null },
		auth_providers: full ? [] : null,
		email: full ? user.email : null,
		email_verified: full ? Boolean(user.email_verified) : null,
		has_password: full ? Boolean(user.password_hash) : null,
		has_totp: full ? Boolean(user.totp_secret) : null,
		payout_data: null,
		stripe_customer_id: null,
		github_id: null,
		allow_friend_requests: full ? Boolean(user.allow_friend_requests) : null,
		eligibility_verified_at: full ? user.created : null,
	}
}

export function sessionDetails(row: SessionRow, current = false) {
	return {
		id: row.id,
		user_id: row.user_id,
		created: row.created,
		last_login: row.last_login,
		expires: row.expires,
		refresh_expires: row.refresh_expires,
		user_agent: row.user_agent,
		ip: row.ip,
		os: null,
		platform: null,
		city: null,
		country: null,
		current,
	}
}

/**
 * A new session for `userId`, described by the call's headers. With `previous`, it replaces that
 * session and keeps its refresh expiry.
 */
export const issueSession = (
	headers: Headers.Headers,
	userId: string,
	previous?: { id: string; refresh_expires: string },
) =>
	Effect.gen(function* () {
		yield* requireUnlocked(userId)
		const db = yield* Db
		const token = `mra_${randomId(60)}`
		const now = new Date().toISOString()
		const row: SessionRow = {
			id: randomId(),
			token_hash: yield* Effect.promise(() => digest(token)),
			user_id: userId,
			created: now,
			last_login: now,
			expires: new Date(Date.now() + 14 * 86400000).toISOString(),
			refresh_expires:
				previous?.refresh_expires ?? new Date(Date.now() + 60 * 86400000).toISOString(),
			user_agent: headers['user-agent'] ?? 'Unknown',
			ip: (yield* CallerIp) ?? '127.0.0.1',
		}
		if (previous) {
			// Replacing the old row in one statement makes rotation atomic and rejects replays.
			const claimed = yield* db.first(
				'UPDATE sessions SET id = ?, token_hash = ?, created = ?, last_login = ?, expires = ?, user_agent = ?, ip = ? WHERE id = ? AND refresh_expires > ? RETURNING id',
				row.id,
				row.token_hash,
				row.created,
				row.last_login,
				row.expires,
				row.user_agent,
				row.ip,
				previous.id,
				now,
			)
			if (!claimed) return yield* invalidCredentials()
		} else
			yield* db.run(
				'INSERT INTO sessions (id,token_hash,user_id,created,last_login,expires,refresh_expires,user_agent,ip) VALUES (?,?,?,?,?,?,?,?,?)',
				row.id,
				row.token_hash,
				row.user_id,
				row.created,
				row.last_login,
				row.expires,
				row.refresh_expires,
				row.user_agent,
				row.ip,
			)
		return { ...sessionDetails(row), session: token }
	})

// Port of labrinth's issue_auth_sessions. The website asks for `app_session` when it signs the App
// in, so the App keeps a session of its own instead of sharing the browser's.
export const issueAuthSessions = (
	headers: Headers.Headers,
	userId: string,
	appSession: boolean | undefined,
) =>
	Effect.gen(function* () {
		const session = yield* issueSession(headers, userId)
		if (!appSession) return session
		return { ...session, app_session: (yield* issueSession(headers, userId)).session }
	})

export const findUser = (id: string) =>
	Effect.flatMap(Db, (db) =>
		db.first<UserRow>('SELECT * FROM users WHERE id = ? OR username = ? COLLATE NOCASE', id, id),
	)
