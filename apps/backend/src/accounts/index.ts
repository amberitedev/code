// Port of apps/labrinth/src/routes/internal/{flows,session}.rs, AGPL-3.0-only.
import { D1Client } from '@effect/sql-d1/D1Client'
import { notificationBodyJson } from '../common/json'
import {
	Conflict,
	CurrentAccount,
	Forbidden,
	InvalidInput,
	type NewAccount,
	NotFound,
	RateLimited,
	Unavailable,
	UsernameTaken,
} from '@amberite/contracts/backend'
import { emailProblem } from '@amberite/shared/email'
import { passwordProblem } from '@amberite/shared/password'
import { usernameProblem } from '@amberite/shared/username'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import zxcvbn from 'zxcvbn'

import {
	accountFor,
	accountLock,
	findUser,
	invalidCredentials,
	issueAuthSessions,
	publicUser,
	requireUnlocked,
	rotateSession,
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
import { addNotification } from '../common/notifications'
import { all, Bindings, CallerIp, first, Origin, run } from '../common/services'
import type { UserRow } from '../common/types'
import type { Handlers } from '../served'
import { inIso, nowIso, iso } from '../common/time'

type Flow = { id: string; kind: string; user_id: string; payload: string | null; expires: string }

const invalid = (message: string) => new InvalidInput({ message })

const requireStrongPassword = (password: string, username: string, email: string) =>
	passwordProblem(password) || zxcvbn(password, [username, email]).score < 3
		? Effect.fail(invalid('Specified password is too weak! Please improve its strength.'))
		: Effect.void

const usernameTaken = () => new UsernameTaken({ message: 'Username is already taken on Modrinth.' })
const emailTaken = (message = 'Email is already registered on Modrinth.') =>
	new Conflict({ message })

const emailOwner = (email: string) =>
	first`SELECT id FROM users WHERE email = ${email} COLLATE NOCASE`

const requireNewAccount = Effect.fn('accounts.requireNewAccount')(function* ({
	username,
	password,
	email,
}: NewAccount) {
	const problem = usernameProblem(username) ?? emailProblem(email)
	if (problem) return yield* invalid(problem)
	yield* requireStrongPassword(password, username, email)
	if (yield* findUser(username)) return yield* usernameTaken()
	if (yield* emailOwner(email))
		return yield* emailTaken(
			"Email is already registered on Modrinth. Try 'Forgot password' to access your account.",
		)
})

const createFlow = Effect.fn('accounts.createFlow')(function* (
	kind: string,
	userId: string,
	payload: string | null = null,
	minutes = 30,
) {
	const id = randomId(48)
	yield* run`INSERT INTO auth_flows (id,kind,user_id,payload,expires) VALUES (${id},${kind},${userId},${payload},${yield* inIso(minutes * 60000)})`
	return id
})

const getFlow = Effect.fn('accounts.getFlow')(function* (id: string, kind: string) {
	const flow =
		yield* first<Flow>`SELECT * FROM auth_flows WHERE id = ${id} AND kind = ${kind} AND expires > ${yield* nowIso}`
	return flow ?? (yield* invalidCredentials())
})

const consumeFlow = Effect.fn('accounts.consumeFlow')(function* (flow: Flow) {
	if (!(yield* first`DELETE FROM auth_flows WHERE id = ${flow.id} RETURNING id`))
		return yield* invalidCredentials()
})

const requireMail = Effect.gen(function* () {
	// The local outbox is durable and readable only with the dev-runner secret.
	if ((yield* Bindings).LOCAL_DEV !== 'true')
		return yield* new Unavailable({ message: 'Email delivery is not configured' })
})

const queueEmail = Effect.fn('accounts.queueEmail')(function* (
	user: UserRow,
	kind: 'verify_email' | 'reset_password',
) {
	yield* requireMail
	const flow = yield* createFlow(kind, user.id, user.email, 1440)
	yield* run`INSERT INTO email_outbox (id,recipient,kind,flow,created) VALUES (${randomId()},${user.email},${kind},${flow},${yield* nowIso})`
})

const throttle = Effect.gen(function* () {
	const sql = yield* D1Client
	const key = `auth:${(yield* CallerIp) ?? 'local'}`
	const now = yield* Clock.currentTimeMillis
	const nowIso = iso(now)
	yield* Effect.orDie(
		sql.batch([
			sql`DELETE FROM auth_attempts WHERE expires < ${now}`,
			sql`DELETE FROM auth_flows WHERE expires <= ${nowIso}`,
			// An expired access token may still be refreshable, so keep it until refresh expires.
			sql`DELETE FROM sessions WHERE refresh_expires <= ${nowIso}`,
		]),
	)
	const result = yield* first<{
		count: number
	}>`INSERT INTO auth_attempts (key,count,expires) VALUES (${key},1,${now + 60000}) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN expires < ${now} THEN 1 ELSE count + 1 END, expires = CASE WHEN expires < ${now} THEN excluded.expires ELSE expires END RETURNING count`
	if (result && result.count > 30)
		return yield* new RateLimited({
			message: 'Too many authentication attempts. Try again in a minute.',
		})
})

const challenge = Effect.gen(function* () {
	yield* throttle
	const hostname = new URL(yield* Origin).hostname
	if (
		(yield* Bindings).LOCAL_DEV === 'true' &&
		['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
	)
		return
	return yield* new Unavailable({ message: 'Captcha verification is not configured' })
})

const validateCode = Effect.fn('accounts.validateCode')(function* (
	user: UserRow,
	code: string,
	secret = user.totp_secret,
	backups = true,
) {
	if (!secret) return yield* invalidCredentials()
	const counter = yield* Effect.promise(() => totpCounter(secret, code))
	if (counter !== null) {
		const inserted =
			yield* first`INSERT OR IGNORE INTO used_totp (user_id,counter) VALUES (${user.id},${counter}) RETURNING 1`
		if (!inserted) return yield* invalidCredentials()
		yield* run`DELETE FROM used_totp WHERE user_id = ${user.id} AND counter < ${counter - 2}`
		return
	}
	if (
		backups &&
		(yield* first`DELETE FROM backup_codes WHERE user_id = ${user.id} AND code_hash = ${yield* Effect.promise(() => digest(code))} RETURNING code_hash`)
	)
		return
	return yield* invalidCredentials()
})

const revalidateSessions = (userId: string) =>
	Effect.flatMap(Bindings, (env) =>
		Effect.promise(() => env.FRIENDS.getByName(userId).revalidateSessions()),
	)

/** The account the caller, an admin, acts on, which may be staff only when `staff`. */
const adminTarget = Effect.fn('accounts.adminTarget')(function* (id: string, staff = false) {
	const actor = yield* CurrentAccount
	if (actor.role !== 'admin')
		return yield* new Forbidden({ message: 'You must be an admin to manage user access' })
	const target = yield* findUser(id)
	if (!target) return yield* new NotFound({ message: 'User not found' })
	if (!staff && (target.role === 'admin' || target.role === 'moderator'))
		return yield* new Forbidden({
			message: 'Cannot lock or reset credentials of a staff account',
		})
	return { actor, target }
})

export const accountHandlers = {
	ValidateNewAccount: requireNewAccount,
	CreateAccount: Effect.fn('accounts.CreateAccount')(function* (account, { headers }) {
		yield* requireNewAccount(account)
		yield* challenge
		if (!account.accountConsent)
			return yield* invalid('You must accept the terms and privacy policy to create an account')
		yield* requireMail
		const id = randomId()
		const sql = yield* D1Client
		const passwordHash = yield* Effect.promise(() => hashPassword(account.password))
		// A unique column refused it: someone took the name or email since the check above.
		yield* sql`INSERT INTO users (id,username,email,password_hash,created) VALUES (${id},${account.username},${account.email},${passwordHash},${yield* nowIso})`.pipe(
			Effect.catchTags({
				SqlError: Effect.fn('accounts.createAccount.taken')(function* (error) {
					if (yield* findUser(account.username)) return yield* usernameTaken()
					if (yield* emailOwner(account.email)) return yield* emailTaken()
					return yield* Effect.die(error)
				}),
			}),
		)
		const user = yield* findUser(id)
		if (!user) return yield* Effect.die(new Error('The new account is gone'))
		yield* queueEmail(user, 'verify_email')
		// A new account has no lock.
		return yield* Effect.orDie(issueAuthSessions(headers, id, account.appSession))
	}),
	LogIn: Effect.fn('accounts.LogIn')(function* ({ username, password, appSession }, { headers }) {
		yield* challenge
		const user =
			yield* first<UserRow>`SELECT * FROM users WHERE username = ${username} COLLATE NOCASE OR email = ${username} COLLATE NOCASE`
		if (
			!(yield* Effect.promise(() => checkPassword(password, user?.password_hash ?? null))) ||
			!user
		)
			return yield* invalidCredentials()
		yield* requireUnlocked(user.id)
		if (user.totp_secret)
			return {
				_tag: 'TwoFactorChallenge' as const,
				flow: yield* createFlow('login_2fa', user.id),
			}
		return {
			_tag: 'SignedIn' as const,
			session: yield* issueAuthSessions(headers, user.id, appSession),
		}
	}),
	LogInTwoFactor: Effect.fn('accounts.LogInTwoFactor')(function* (login, { headers }) {
		yield* throttle
		const flow = yield* getFlow(login.flow, 'login_2fa')
		const user = yield* findUser(flow.user_id)
		if (!user) return yield* invalidCredentials()
		yield* validateCode(user, login.code)
		yield* consumeFlow(flow)
		return yield* issueAuthSessions(headers, user.id, login.appSession)
	}),
	RefreshSession: (_, { headers }) =>
		Effect.flatMap(accountFor(tokenOf(headers), true), (account) =>
			rotateSession(headers, account),
		),
	ListSessions: Effect.fn('accounts.ListSessions')(function* () {
		const current = yield* CurrentAccount
		const sessions =
			yield* all<SessionRow>`SELECT * FROM sessions WHERE user_id = ${current.id} AND expires > ${yield* nowIso} ORDER BY created DESC`
		return sessions.map((row) => sessionDetails(row, row.id === current.session_id))
	}),
	DeleteSession: Effect.fn('accounts.DeleteSession')(function* ({ id }) {
		const user = yield* CurrentAccount
		const deleted =
			yield* all`DELETE FROM sessions WHERE user_id = ${user.id} AND (id = ${id} OR token_hash = ${yield* Effect.promise(() => digest(id))}) RETURNING 1`
		if (deleted.length) yield* revalidateSessions(user.id)
	}),
	RequestPasswordReset: Effect.fn('accounts.RequestPasswordReset')(function* ({ username }) {
		yield* challenge
		const user =
			yield* first<UserRow>`SELECT * FROM users WHERE username = ${username} COLLATE NOCASE OR email = ${username} COLLATE NOCASE`
		if (user && !(yield* accountLock(user.id))) yield* queueEmail(user, 'reset_password')
	}),
	// A reset email's flow stands in for the session, so this authenticates itself.
	ChangePassword: Effect.fn('accounts.ChangePassword')(function* (update, { headers }) {
		yield* throttle
		const flow =
			update.flow === undefined
				? null
				: yield* first<Flow>`SELECT * FROM auth_flows WHERE id = ${update.flow} AND kind IN ('reset_password','forced_password_reset') AND expires > ${yield* nowIso}`
		if (update.flow !== undefined && !flow) return yield* invalidCredentials()
		const user = flow ? yield* findUser(flow.user_id) : yield* accountFor(tokenOf(headers))
		if (!user) return yield* invalidCredentials()
		if (flow && flow.payload !== user.email) return yield* invalidCredentials()
		if (flow?.kind !== 'forced_password_reset') yield* requireUnlocked(user.id)
		if (!flow) {
			if (update.oldPassword === undefined) return yield* invalid('Invalid oldPassword')
			const oldPassword = update.oldPassword
			if (!(yield* Effect.promise(() => checkPassword(oldPassword, user.password_hash))))
				return yield* invalidCredentials()
		}
		const newPassword = update.newPassword
		if (newPassword === undefined)
			return yield* invalid(
				'You must have another authentication method added to remove password authentication!',
			)
		yield* requireStrongPassword(newPassword, user.username, user.email)
		if (flow) yield* consumeFlow(flow)
		yield* run`UPDATE users SET password_hash = ${yield* Effect.promise(() => hashPassword(newPassword))} WHERE id = ${user.id}`
		yield* addNotification(user.id, { type: 'password_changed' })
	}),
	StartTwoFactorSetup: Effect.fn('accounts.StartTwoFactorSetup')(function* () {
		const user = yield* CurrentAccount
		if (user.totp_secret)
			return yield* new Conflict({ message: 'User already has 2FA enabled on their account!' })
		const secret = totpSecret()
		return { secret, flow: yield* createFlow('initialize_2fa', user.id, secret) }
	}),
	EnableTwoFactor: Effect.fn('accounts.EnableTwoFactor')(function* (setup) {
		yield* throttle
		const user = yield* CurrentAccount
		const flow = yield* getFlow(setup.flow, 'initialize_2fa')
		if (flow.user_id !== user.id || user.totp_secret || !flow.payload)
			return yield* invalidCredentials()
		yield* validateCode(user, setup.code, flow.payload, false)
		yield* consumeFlow(flow)
		const sql = yield* D1Client
		const codes = Array.from({ length: 6 }, () => randomId(11))
		const hashes = yield* Effect.forEach(codes, (code) => Effect.promise(() => digest(code)))
		yield* Effect.orDie(
			sql.batch([
				sql`UPDATE users SET totp_secret = ${flow.payload} WHERE id = ${user.id}`,
				sql`DELETE FROM backup_codes WHERE user_id = ${user.id}`,
				...hashes.map(
					(hash) => sql`INSERT INTO backup_codes (user_id,code_hash) VALUES (${user.id},${hash})`,
				),
			]),
		)
		yield* addNotification(user.id, { type: 'two_factor_enabled' })
		return { backupCodes: codes }
	}),
	DisableTwoFactor: Effect.fn('accounts.DisableTwoFactor')(function* ({ code }) {
		yield* throttle
		const user = yield* CurrentAccount
		yield* validateCode(user, code)
		const sql = yield* D1Client
		yield* Effect.orDie(
			sql.batch([
				sql`UPDATE users SET totp_secret = NULL WHERE id = ${user.id}`,
				sql`DELETE FROM backup_codes WHERE user_id = ${user.id}`,
			]),
		)
		yield* addNotification(user.id, { type: 'two_factor_removed' })
	}),
	VerifyEmail: Effect.fn('accounts.VerifyEmail')(
		function* ({ flow: id }) {
			const flow = yield* getFlow(id, 'verify_email')
			yield* consumeFlow(flow)
			yield* run`UPDATE users SET email_verified = 1 WHERE id = ${flow.user_id} AND email = ${flow.payload} COLLATE NOCASE`
		},
		Effect.catchTags({
			InvalidCredentials: () => Effect.fail(invalid('This link is invalid or has expired')),
		}),
	),
	ResendVerifyEmail: Effect.fn('accounts.ResendVerifyEmail')(function* () {
		yield* throttle
		const user = yield* CurrentAccount
		if (!user.email_verified) yield* queueEmail(user, 'verify_email')
	}),
	ChangeEmail: Effect.fn('accounts.ChangeEmail')(function* ({ email }) {
		const problem = emailProblem(email)
		if (problem) return yield* invalid(problem)
		const user = yield* CurrentAccount
		if (
			yield* first`SELECT id FROM users WHERE email = ${email} COLLATE NOCASE AND id != ${user.id}`
		)
			return yield* emailTaken()
		yield* run`UPDATE users SET email = ${email}, email_verified = 0 WHERE id = ${user.id}`
		yield* queueEmail({ ...user, email }, 'verify_email')
	}),
	GetCurrentUser: () => Effect.map(CurrentAccount, (user) => publicUser(user, true)),
	UnlockUser: Effect.fn('accounts.UnlockUser')(function* ({ id }) {
		const { target } = yield* adminTarget(id, true)
		const deleted = yield* first`DELETE FROM user_locks WHERE user_id = ${target.id} RETURNING 1`
		if (!deleted) return yield* new NotFound({ message: 'User is not locked' })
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
	ForcePasswordReset: Effect.fn('accounts.ForcePasswordReset')(function* (reset) {
		const { target } = yield* adminTarget(reset.id)
		const email = reset.email?.trim() || target.email
		const problem = emailProblem(email)
		if (problem) return yield* invalid(problem)
		const sql = yield* D1Client
		if (
			yield* first`SELECT id FROM users WHERE email = ${email} COLLATE NOCASE AND id != ${target.id}`
		)
			return yield* invalid('Email address is already registered to another account')
		yield* requireMail
		const flow = randomId(48)
		// Commit the credential reset and recovery email together so delivery failures cannot strand an account.
		yield* Effect.orDie(
			sql.batch([
				sql`UPDATE users SET password_hash = NULL, email_verified = email_verified AND LOWER(email) = LOWER(${email}), email = ${email} WHERE id = ${target.id}`,
				sql`DELETE FROM sessions WHERE user_id = ${target.id}`,
				sql`INSERT INTO auth_flows (id,kind,user_id,payload,expires) VALUES (${flow},${'forced_password_reset'},${target.id},${email},${yield* inIso(86400000)})`,
				sql`INSERT INTO email_outbox (id,recipient,kind,flow,created) VALUES (${randomId()},${email},${'reset_password'},${flow},${yield* nowIso})`,
			]),
		)
		yield* revalidateSessions(target.id)
	}),
	ResetUserTwoFactor: Effect.fn('accounts.ResetUserTwoFactor')(function* ({ id }) {
		const { target } = yield* adminTarget(id)
		if (!target.totp_secret)
			return yield* new NotFound({ message: 'User does not have 2FA enabled' })
		const sql = yield* D1Client
		yield* Effect.orDie(
			sql.batch([
				sql`UPDATE users SET totp_secret = NULL WHERE id = ${target.id}`,
				sql`DELETE FROM backup_codes WHERE user_id = ${target.id}`,
				sql`DELETE FROM used_totp WHERE user_id = ${target.id}`,
				sql`INSERT INTO notifications (id,user_id,body,created) VALUES (${randomId()},${target.id},${notificationBodyJson({ type: 'two_factor_removed' })},${yield* nowIso})`,
			]),
		)
	}),
} satisfies Handlers
