// Port of apps/labrinth/src/routes/internal/{flows,session}.rs, AGPL-3.0-only.
import type { NewAccount } from '@amberite/contracts/schema/backend'
import { emailProblem } from '@amberite/shared/email'
import { passwordProblem } from '@amberite/shared/password'
import { usernameProblem } from '@amberite/shared/username'
import { Effect, Exit } from 'effect'
import type { Headers } from 'effect/http'
import zxcvbn from 'zxcvbn'

import {
	CurrentUser,
	accountFor,
	accountLock,
	findUser,
	issueAuthSessions,
	issueSession,
	publicUser,
	requireUnlocked,
	sessionDetails,
	tokenOf,
	type SessionRow,
} from '../common/auth'
import {
	checkPassword,
	digest,
	hashPassword,
	randomId,
	totpCounter,
	totpSecret,
} from '../common/crypto'
import { invalid, invalidCredentials, notFound, refuse } from '../common/failure'
import { addNotification } from '../common/notifications'
import { Bindings, Db } from '../common/services'
import type { UserRow } from '../common/types'
import type { Handlers } from '../served'
import { USER_ICON_BYTES } from '../social'

type Flow = { id: string; kind: string; user_id: string; payload: string | null; expires: string }

const requireStrongPassword = (password: string, username: string, email: string, signup = false) =>
	Effect.gen(function* () {
		if (passwordProblem(password) || zxcvbn(password, [username, email]).score < 3)
			return yield* refuse(
				signup ? 'weak_password' : 'invalid_input',
				'Specified password is too weak! Please improve its strength.',
			)
	})

const usernameTaken = () => refuse('username_taken', 'Username is already taken on Modrinth.')

const emailOwner = (email: string) =>
	Effect.flatMap(Db, (db) => db.first('SELECT id FROM users WHERE email = ? COLLATE NOCASE', email))

const requireNewAccount = ({ username, password, email }: NewAccount) =>
	Effect.gen(function* () {
		const problem = usernameProblem(username) ?? emailProblem(email)
		if (problem) return yield* invalid(problem)
		yield* requireStrongPassword(password, username, email, true)
		if (yield* findUser(username)) return yield* usernameTaken()
		if (yield* emailOwner(email))
			return yield* refuse(
				'duplicate_email',
				"Email is already registered on Modrinth. Try 'Forgot password' to access your account.",
			)
	})

const createFlow = (kind: string, userId: string, payload: string | null = null, minutes = 30) =>
	Effect.gen(function* () {
		const db = yield* Db
		const id = randomId(48)
		yield* db.run(
			'INSERT INTO auth_flows (id,kind,user_id,payload,expires) VALUES (?,?,?,?,?)',
			id,
			kind,
			userId,
			payload,
			new Date(Date.now() + minutes * 60000).toISOString(),
		)
		return id
	})

const getFlow = (id: string, kind: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const flow = yield* db.first<Flow>(
			'SELECT * FROM auth_flows WHERE id = ? AND kind = ? AND expires > ?',
			id,
			kind,
			new Date().toISOString(),
		)
		return flow ?? (yield* invalidCredentials())
	})

const consumeFlow = (flow: Flow) =>
	Effect.gen(function* () {
		const db = yield* Db
		if (!(yield* db.first('DELETE FROM auth_flows WHERE id = ? RETURNING id', flow.id)))
			return yield* invalidCredentials()
	})

const requireMail = Effect.gen(function* () {
	// The local outbox is durable and readable only with the dev-runner secret.
	if ((yield* Bindings).LOCAL_DEV !== 'true')
		return yield* refuse('mail_error', 'Email delivery is not configured')
})

const queueEmail = (user: UserRow, kind: 'verify_email' | 'reset_password') =>
	Effect.gen(function* () {
		yield* requireMail
		const db = yield* Db
		const flow = yield* createFlow(kind, user.id, user.email, 1440)
		yield* db.run(
			'INSERT INTO email_outbox (id,recipient,kind,flow,created) VALUES (?,?,?,?,?)',
			randomId(),
			user.email,
			kind,
			flow,
			new Date().toISOString(),
		)
	})

const throttle = (headers: Headers.Headers) =>
	Effect.gen(function* () {
		const db = yield* Db
		const key = `auth:${headers['cf-connecting-ip'] ?? 'local'}`
		const now = Date.now()
		const nowIso = new Date(now).toISOString()
		yield* db.batch([
			db.prepare('DELETE FROM auth_attempts WHERE expires < ?', now),
			db.prepare('DELETE FROM auth_flows WHERE expires <= ?', nowIso),
			// An expired access token may still be refreshable, so keep it until refresh expires.
			db.prepare('DELETE FROM sessions WHERE refresh_expires <= ?', nowIso),
		])
		const result = yield* db.first<{ count: number }>(
			'INSERT INTO auth_attempts (key,count,expires) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN expires < ? THEN 1 ELSE count + 1 END, expires = CASE WHEN expires < ? THEN excluded.expires ELSE expires END RETURNING count',
			key,
			now + 60000,
			now,
			now,
		)
		if (result && result.count > 30)
			return yield* refuse(
				'rate_limited',
				'Too many authentication attempts. Try again in a minute.',
			)
	})

const challenge = (headers: Headers.Headers) =>
	Effect.gen(function* () {
		yield* throttle(headers)
		const hostname = (headers.host ?? '').replace(/:\d+$/, '')
		if (
			(yield* Bindings).LOCAL_DEV === 'true' &&
			['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
		)
			return
		return yield* refuse('configuration_error', 'Captcha verification is not configured')
	})

const validateCode = (user: UserRow, code: string, secret = user.totp_secret, backups = true) =>
	Effect.gen(function* () {
		if (!secret) return yield* invalidCredentials()
		const db = yield* Db
		const counter = yield* Effect.promise(() => totpCounter(secret, code))
		if (counter !== null) {
			const result = yield* db.run(
				'INSERT OR IGNORE INTO used_totp (user_id,counter) VALUES (?,?)',
				user.id,
				counter,
			)
			if (result.changes !== 1) return yield* invalidCredentials()
			yield* db.run('DELETE FROM used_totp WHERE user_id = ? AND counter < ?', user.id, counter - 2)
			return
		}
		if (
			backups &&
			(yield* db.first(
				'DELETE FROM backup_codes WHERE user_id = ? AND code_hash = ? RETURNING code_hash',
				user.id,
				yield* Effect.promise(() => digest(code)),
			))
		)
			return
		return yield* invalidCredentials()
	})

const revalidateSessions = (userId: string) =>
	Effect.flatMap(Bindings, (env) =>
		Effect.promise(() => env.FRIENDS.getByName(userId).revalidateSessions()),
	)

/** The account the caller, an admin, acts on, which may be staff only when `staff`. */
const adminTarget = (id: string, staff = false) =>
	Effect.gen(function* () {
		const actor = yield* CurrentUser
		if (actor.role !== 'admin')
			return yield* refuse('invalid_credentials', 'You must be an admin to manage user access')
		const target = yield* findUser(id)
		if (!target) return yield* notFound('User not found')
		if (!staff && (target.role === 'admin' || target.role === 'moderator'))
			return yield* refuse(
				'invalid_credentials',
				'Cannot lock or reset credentials of a staff account',
			)
		return { actor, target }
	})

const MiB = 1024 * 1024

/** `GET /globals`, a labrinth stub. */
export const globals = Effect.map(Bindings, (env) => ({
	captcha_enabled: env.LOCAL_DEV !== 'true',
	tax_compliance_thresholds: { 2025: 600, 2026: 2000 },
	// Avatars are ours (`social/index.ts`); the rest are Modrinth's limits, for uploads that go
	// to Modrinth.
	max_user_icon_size: USER_ICON_BYTES,
	max_project_icon_size: 2 * MiB,
	max_organization_icon_size: MiB / 2,
	max_collection_icon_size: MiB / 2,
	max_oauth_client_icon_size: MiB / 2,
	max_gallery_image_size: 5 * MiB,
}))

/** `GET /auth/passkey`, a labrinth stub for a signed-in account. */
export const passkeys = Effect.succeed([])

export const accountHandlers = {
	ValidateNewAccount: requireNewAccount,
	CreateAccount: (account, { headers }) =>
		Effect.gen(function* () {
			yield* requireNewAccount(account)
			yield* challenge(headers)
			if (!account.account_consent)
				return yield* invalid('You must accept the terms and privacy policy to create an account')
			yield* requireMail
			const db = yield* Db
			const id = randomId()
			const inserted = yield* Effect.exit(
				db.run(
					'INSERT INTO users (id,username,email,password_hash,created) VALUES (?,?,?,?,?)',
					id,
					account.username,
					account.email,
					yield* Effect.promise(() => hashPassword(account.password)),
					new Date().toISOString(),
				),
			)
			if (Exit.isFailure(inserted)) {
				if (yield* findUser(account.username)) return yield* usernameTaken()
				if (yield* emailOwner(account.email))
					return yield* refuse('duplicate_email', 'Email is already registered on Modrinth.')
				return yield* Effect.failCause(inserted.cause)
			}
			const user = yield* findUser(id)
			if (!user) return yield* invalidCredentials()
			yield* queueEmail(user, 'verify_email')
			return yield* issueAuthSessions(headers, id, account.app_session)
		}),
	LogIn: ({ username, password, app_session }, { headers }) =>
		Effect.gen(function* () {
			yield* challenge(headers)
			const db = yield* Db
			const user = yield* db.first<UserRow>(
				'SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE',
				username,
				username,
			)
			if (
				!(yield* Effect.promise(() => checkPassword(password, user?.password_hash ?? null))) ||
				!user
			)
				return yield* invalidCredentials()
			yield* requireUnlocked(user.id)
			if (user.totp_secret)
				return {
					error: '2fa_required' as const,
					description: '2FA is required to complete this operation.',
					flow: yield* createFlow('login_2fa', user.id),
				}
			return yield* issueAuthSessions(headers, user.id, app_session)
		}),
	LogInTwoFactor: (login, { headers }) =>
		Effect.gen(function* () {
			yield* throttle(headers)
			const flow = yield* getFlow(login.flow, 'login_2fa')
			const user = yield* findUser(flow.user_id)
			if (!user) return yield* invalidCredentials()
			yield* validateCode(user, login.code)
			yield* consumeFlow(flow)
			return yield* issueAuthSessions(headers, user.id, login.app_session)
		}),
	RefreshSession: (_, { headers }) =>
		Effect.gen(function* () {
			const user = yield* accountFor(tokenOf(headers), true)
			return yield* issueSession(headers, user.id, {
				id: user.session_id,
				refresh_expires: user.refresh_expires,
			})
		}),
	ListSessions: () =>
		Effect.gen(function* () {
			const current = yield* CurrentUser
			const db = yield* Db
			const sessions = yield* db.all<SessionRow>(
				'SELECT * FROM sessions WHERE user_id = ? AND expires > ? ORDER BY created DESC',
				current.id,
				new Date().toISOString(),
			)
			return sessions.map((row) => ({
				...sessionDetails(row, row.id === current.session_id),
				session: null,
			}))
		}),
	DeleteSession: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			const db = yield* Db
			const deleted = yield* db.run(
				'DELETE FROM sessions WHERE user_id = ? AND (id = ? OR token_hash = ?)',
				user.id,
				id,
				yield* Effect.promise(() => digest(id)),
			)
			if (deleted.changes) yield* revalidateSessions(user.id)
		}),
	RequestPasswordReset: ({ username }, { headers }) =>
		Effect.gen(function* () {
			yield* challenge(headers)
			const db = yield* Db
			const user = yield* db.first<UserRow>(
				'SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE',
				username,
				username,
			)
			if (user && !(yield* accountLock(user.id))) yield* queueEmail(user, 'reset_password')
		}),
	// A reset email's flow stands in for the session, so this authenticates itself.
	ChangePassword: (update, { headers }) =>
		Effect.gen(function* () {
			yield* throttle(headers)
			const db = yield* Db
			const flow =
				update.flow === undefined
					? null
					: yield* db.first<Flow>(
							"SELECT * FROM auth_flows WHERE id = ? AND kind IN ('reset_password','forced_password_reset') AND expires > ?",
							update.flow,
							new Date().toISOString(),
						)
			if (update.flow !== undefined && !flow) return yield* invalidCredentials()
			const user = flow ? yield* findUser(flow.user_id) : yield* accountFor(tokenOf(headers))
			if (!user) return yield* invalidCredentials()
			if (flow && flow.payload !== user.email) return yield* invalidCredentials()
			if (flow?.kind !== 'forced_password_reset') yield* requireUnlocked(user.id)
			if (!flow) {
				if (update.old_password === undefined) return yield* invalid('Invalid old_password')
				const oldPassword = update.old_password
				if (!(yield* Effect.promise(() => checkPassword(oldPassword, user.password_hash))))
					return yield* invalidCredentials()
			}
			const newPassword = update.new_password
			if (newPassword === undefined)
				return yield* invalid(
					'You must have another authentication method added to remove password authentication!',
				)
			yield* requireStrongPassword(newPassword, user.username, user.email)
			if (flow) yield* consumeFlow(flow)
			yield* db.run(
				'UPDATE users SET password_hash = ? WHERE id = ?',
				yield* Effect.promise(() => hashPassword(newPassword)),
				user.id,
			)
			yield* addNotification(user.id, { type: 'password_changed' })
		}),
	StartTwoFactorSetup: () =>
		Effect.gen(function* () {
			const user = yield* CurrentUser
			if (user.totp_secret) return yield* invalid('User already has 2FA enabled on their account!')
			const secret = totpSecret()
			return { secret, flow: yield* createFlow('initialize_2fa', user.id, secret) }
		}),
	EnableTwoFactor: (setup, { headers }) =>
		Effect.gen(function* () {
			yield* throttle(headers)
			const user = yield* CurrentUser
			const flow = yield* getFlow(setup.flow, 'initialize_2fa')
			if (flow.user_id !== user.id || user.totp_secret || !flow.payload)
				return yield* invalidCredentials()
			yield* validateCode(user, setup.code, flow.payload, false)
			yield* consumeFlow(flow)
			const db = yield* Db
			const codes = Array.from({ length: 6 }, () => randomId(11))
			const hashes = yield* Effect.forEach(codes, (code) => Effect.promise(() => digest(code)))
			yield* db.batch([
				db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?', flow.payload, user.id),
				db.prepare('DELETE FROM backup_codes WHERE user_id = ?', user.id),
				...hashes.map((hash) =>
					db.prepare('INSERT INTO backup_codes (user_id,code_hash) VALUES (?,?)', user.id, hash),
				),
			])
			yield* addNotification(user.id, { type: 'two_factor_enabled' })
			return { backup_codes: codes }
		}),
	DisableTwoFactor: ({ code }, { headers }) =>
		Effect.gen(function* () {
			yield* throttle(headers)
			const user = yield* CurrentUser
			yield* validateCode(user, code)
			const db = yield* Db
			yield* db.batch([
				db.prepare('UPDATE users SET totp_secret = NULL WHERE id = ?', user.id),
				db.prepare('DELETE FROM backup_codes WHERE user_id = ?', user.id),
			])
			yield* addNotification(user.id, { type: 'two_factor_removed' })
		}),
	VerifyEmail: ({ flow: id }) =>
		Effect.gen(function* () {
			const flow = yield* getFlow(id, 'verify_email')
			yield* consumeFlow(flow)
			const db = yield* Db
			yield* db.run(
				'UPDATE users SET email_verified = 1 WHERE id = ? AND email = ? COLLATE NOCASE',
				flow.user_id,
				flow.payload,
			)
		}),
	ResendVerifyEmail: (_, { headers }) =>
		Effect.gen(function* () {
			yield* throttle(headers)
			const user = yield* CurrentUser
			if (!user.email_verified) yield* queueEmail(user, 'verify_email')
		}),
	ChangeEmail: ({ email }) =>
		Effect.gen(function* () {
			const problem = emailProblem(email)
			if (problem) return yield* invalid(problem)
			const user = yield* CurrentUser
			const db = yield* Db
			if (
				yield* db.first(
					'SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?',
					email,
					user.id,
				)
			)
				return yield* refuse('duplicate_email', 'Email is already registered on Modrinth.')
			yield* db.run('UPDATE users SET email = ?, email_verified = 0 WHERE id = ?', email, user.id)
			yield* queueEmail({ ...user, email }, 'verify_email')
		}),
	GetCurrentUser: () => Effect.map(CurrentUser, (user) => publicUser(user, true)),
	UnlockUser: ({ id }) =>
		Effect.gen(function* () {
			const { target } = yield* adminTarget(id, true)
			const db = yield* Db
			const deleted = yield* db.run('DELETE FROM user_locks WHERE user_id = ?', target.id)
			if (!deleted.changes) return yield* notFound('User is not locked')
		}),
	RevokeUserSessions: ({ id }) =>
		Effect.gen(function* () {
			const { target } = yield* adminTarget(id, true)
			const db = yield* Db
			// This backend only issues sessions; personal access tokens are not supported.
			yield* db.run('DELETE FROM sessions WHERE user_id = ?', target.id)
			yield* revalidateSessions(target.id)
		}),
	LockUser: ({ id, reason: rawReason }) =>
		Effect.gen(function* () {
			const { actor, target } = yield* adminTarget(id)
			const reason = rawReason.trim()
			if (!reason) return yield* invalid('Lock reason must not be empty')
			const db = yield* Db
			yield* db.batch([
				db.prepare(
					'INSERT INTO user_locks (user_id,locked_by,reason,created) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET locked_by=excluded.locked_by,reason=excluded.reason,created=excluded.created',
					target.id,
					actor.id,
					reason,
					new Date().toISOString(),
				),
				db.prepare('DELETE FROM sessions WHERE user_id = ?', target.id),
			])
			yield* revalidateSessions(target.id)
		}),
	ForcePasswordReset: (reset) =>
		Effect.gen(function* () {
			const { target } = yield* adminTarget(reset.id)
			const email = reset.email?.trim() || target.email
			const problem = emailProblem(email)
			if (problem) return yield* invalid(problem)
			const db = yield* Db
			if (
				yield* db.first(
					'SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?',
					email,
					target.id,
				)
			)
				return yield* invalid('Email address is already registered to another account')
			yield* requireMail
			const flow = randomId(48)
			// Commit the credential reset and recovery email together so delivery failures cannot strand an account.
			yield* db.batch([
				db.prepare(
					'UPDATE users SET password_hash = NULL, email_verified = email_verified AND LOWER(email) = LOWER(?), email = ? WHERE id = ?',
					email,
					email,
					target.id,
				),
				db.prepare('DELETE FROM sessions WHERE user_id = ?', target.id),
				db.prepare(
					'INSERT INTO auth_flows (id,kind,user_id,payload,expires) VALUES (?,?,?,?,?)',
					flow,
					'forced_password_reset',
					target.id,
					email,
					new Date(Date.now() + 86400000).toISOString(),
				),
				db.prepare(
					'INSERT INTO email_outbox (id,recipient,kind,flow,created) VALUES (?,?,?,?,?)',
					randomId(),
					email,
					'reset_password',
					flow,
					new Date().toISOString(),
				),
			])
			yield* revalidateSessions(target.id)
		}),
	ResetUserTwoFactor: ({ id }) =>
		Effect.gen(function* () {
			const { target } = yield* adminTarget(id)
			if (!target.totp_secret) return yield* invalid('User does not have 2FA enabled')
			const db = yield* Db
			yield* db.batch([
				db.prepare('UPDATE users SET totp_secret = NULL WHERE id = ?', target.id),
				db.prepare('DELETE FROM backup_codes WHERE user_id = ?', target.id),
				db.prepare('DELETE FROM used_totp WHERE user_id = ?', target.id),
				db.prepare(
					'INSERT INTO notifications (id,user_id,body,created) VALUES (?,?,?,?)',
					randomId(),
					target.id,
					JSON.stringify({ type: 'two_factor_removed' }),
					new Date().toISOString(),
				),
			])
		}),
} satisfies Handlers
