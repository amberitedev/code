import { D1Client } from '@effect/sql-d1/D1Client'
import {
	AlreadySignedIn,
	CodeExpired,
	CurrentAccount,
	CurrentCore,
	Forbidden,
	InvalidInput,
	type ListedCore,
	NotFound,
	RateLimited,
	Unavailable,
	WrongCode,
} from '@amberite/contracts/backend'
import { Effect } from 'effect'

import { isPrivateHost } from '../common/address'
import { invalidCredentials, tokenOf } from '../common/auth'
import { digest, randomId } from '../common/crypto'
import { all, Bindings, CallerIp, first, run } from '../common/services'
import type { Handlers } from '../served'
import { forgetServer, sweepFiles } from '../sharing'
import { reportStorage } from './storage'
import { sessionTicket } from './tickets'

// Core sign-in. A signed-out Core asks for a code and the key it will use, shows the code to its
// owner, and waits on a WebSocket that approval closes (`sign-in.ts`), polling only to read the
// answer. The owner enters the code in the App, which approves it with their session; from then
// on the key works and the Core is listed under that account. The App never talks to the Core
// during sign-in and the account session never leaves the App. After that the backend only
// keeps the account's list of Cores and their addresses, and introduces the owner's devices to
// them (`link.ts`). A Core reports its state on start and on
// change, never on a timer, and a report that changes nothing writes nothing: D1 writes are the
// free tier's scarcest resource. Only a Core's owner is told where it is or gets tickets for it.

const CODE_TTL_MS = 15 * 60_000
const POLL_INTERVAL_S = 5
// Expired codes are kept this long so a late guess is told "expired" instead of "wrong".
const EXPIRED_GRACE_MS = 60 * 60_000
// Wrong or expired codes one account may try within `GUESS_WINDOW_MS`. Right codes do not count.
const MAX_WRONG_GUESSES = 5
const GUESS_WINDOW_MS = 10 * 60_000
// Code requests one Core, and one caller address, may make within `REQUEST_WINDOW_MS`.
const MAX_CORE_REQUESTS = 10
const MAX_ADDRESS_REQUESTS = 60
const REQUEST_WINDOW_MS = 10 * 60_000
// The code's alphabet: no i, o, 0 or 1, so it reads the same in any font.
const CODE_ALPHABET = 'abcdefghjklmnpqrstuvwxyz23456789'

interface PendingRow {
	code: string
	core_id: string
	name: string
	address: string
	cert_fingerprint: string | null
	key_hash: string
	expires: string
}

interface ListedRow {
	id: string
	owner_id: string
	name: string
	address: string
	cert_fingerprint: string | null
	public_address: string | null
	version: string | null
	created: string
	last_seen: string
}

const codeExpired = (message = 'That code has expired. Use the new one on your Core.') =>
	new CodeExpired({ message })
const invalidAddress = (message: string) => new InvalidInput({ message })

/** A Core address must be HTTPS unless it is loopback or on a private network. */
const coreAddress = (value: string) =>
	Effect.gen(function* () {
		const url = URL.parse(value)
		if (!url) return yield* invalidAddress('The Core address is not a valid URL')
		const allowed =
			url.protocol === 'https:' || (url.protocol === 'http:' && isPrivateHost(url.hostname))
		if (!allowed || url.username || url.password)
			return yield* invalidAddress(
				'A Core address must use HTTPS unless it is on this computer or a private network',
			)
		return url.origin + url.pathname.replace(/\/$/, '')
	})

/** An address the Core serves its API on. It has no plain HTTP listener. */
const httpsAddress = (value: string) =>
	Effect.flatMap(coreAddress(value), (address) =>
		address.startsWith('https:')
			? Effect.succeed(address)
			: Effect.fail(invalidAddress('A Core address must use HTTPS')),
	)

const publicCore = (row: ListedRow): ListedCore => ({
	id: row.id,
	name: row.name,
	address: row.address,
	certFingerprint: row.cert_fingerprint,
	publicAddress: row.public_address,
	version: row.version,
	created: row.created,
	lastSeen: row.last_seen,
})

/** The code as the user typed it: the dash and case do not matter. */
const authCode = ({ code }: { code: string }) => code.replace(/[^a-z0-9]/gi, '').toLowerCase()

const generateCode = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => CODE_ALPHABET[byte & 31]).join('')

/**
 * Count one event under `scope` and return the count in the current window, in one statement so
 * concurrent requests cannot slip past a limit. A window starts with the first event after the
 * previous window ended.
 */
const countInWindow = (scope: string, windowMs: number, now: number) =>
	Effect.gen(function* () {
		const row = yield* first<{
			count: number
			window_start: string
		}>`INSERT INTO core_auth_limits (scope,count,window_start) VALUES (${scope},1,${new Date(now).toISOString()}) ON CONFLICT(scope) DO UPDATE SET count = CASE WHEN window_start <= ${new Date(now - windowMs).toISOString()} THEN 1 ELSE count + 1 END, window_start = CASE WHEN window_start <= ${new Date(now - windowMs).toISOString()} THEN ${new Date(now).toISOString()} ELSE window_start END RETURNING count, window_start`
		if (!row) return yield* Effect.die(new Error('Could not count the request'))
		return { count: row.count, windowEnds: Date.parse(row.window_start) + windowMs }
	})

/**
 * The pending Core behind a code the signed-in account typed. Only wrong and expired codes count
 * towards the account's limit, so a right code never clears it.
 */
const pendingCore = (userId: string, code: string) =>
	Effect.gen(function* () {
		const now = Date.now()
		const scope = `approve:${userId}`
		const tries = yield* first<{
			count: number
			window_start: string
		}>`SELECT count, window_start FROM core_auth_limits WHERE scope = ${scope}`
		const windowEnds = tries ? Date.parse(tries.window_start) + GUESS_WINDOW_MS : 0
		if (tries && windowEnds > now && tries.count >= MAX_WRONG_GUESSES)
			return yield* new RateLimited({
				message: `Too many wrong codes. Try again in ${Math.ceil((windowEnds - now) / 60_000)} minutes.`,
			})
		const row = yield* first<PendingRow>`SELECT * FROM core_auth_codes WHERE code = ${code}`
		const expired = row && row.expires <= new Date(now).toISOString()
		if (!row || expired) yield* countInWindow(scope, GUESS_WINDOW_MS, now)
		if (!row) return yield* new WrongCode({ message: 'That code does not match any Core' })
		if (expired) return yield* codeExpired()
		return row
	})

const coreNotFound = () => new NotFound({ message: 'Core not found' })

/** What a state report may change on a Core's row. */
const STATE_FIELDS = ['address', 'public_address', 'cert_fingerprint', 'version'] as const

/**
 * Deletes a Core's row, and its server-first shares with it: only that Core could write them.
 * False when the account has no such Core.
 */
const deleteCore = (id: string, ownerId: string, keyHash: string | null = null) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		// With a key: only the pairing that key belongs to, not one made again since under another.
		const deleted =
			yield* first`DELETE FROM cores WHERE id = ${id} AND owner_id = ${ownerId} AND (${keyHash} IS NULL OR key_hash = ${keyHash}) RETURNING 1`
		if (!deleted) return false
		yield* Effect.gen(function* () {
			const shares = yield* all<{
				id: string
			}>`DELETE FROM shared_instances WHERE core_id = ${id} AND owner_id = ${ownerId} RETURNING id`
			for (const share of shares) yield* sweepFiles(share.id)
		}).pipe(
			// Without it the Core learns on its next call to the backend.
			Effect.ensuring(
				Effect.promise(() =>
					env.CORE_LINK.getByName(id)
						.unlink()
						.catch((error: unknown) =>
							console.warn('could not drop the link of a removed Core', error),
						),
				),
			),
		)
		return true
	})

/** The account's Core `id`, or `NotFound` for anyone else's, as for one that does not exist. */
const ownCore = (id: string) =>
	Effect.gen(function* () {
		const user = yield* CurrentAccount
		const owned = yield* first`SELECT 1 FROM cores WHERE id = ${id} AND owner_id = ${user.id}`
		if (!owned) return yield* coreNotFound()
		return user
	})

export const coreHandlers = {
	/**
	 * Core, signed out: ask for a code to show its owner, and the key it will use once the owner
	 * approves. Only the key's hash is stored, and the key does nothing until approval. A Core has
	 * one pending code at a time; asking again replaces it.
	 */
	RequestSignInCode: (body) =>
		Effect.gen(function* () {
			const sql = yield* D1Client
			const env = yield* Bindings
			const { coreId, name, certFingerprint: fingerprint } = body
			const address = yield* coreAddress(body.address)
			const now = Date.now()

			// Checked before counting: a listed Core keeps asking until it is removed in the App, and
			// must not use up the requests it needs right after.
			if (yield* first`SELECT 1 FROM cores WHERE id = ${coreId}`)
				return yield* new AlreadySignedIn({
					message:
						'This Core is still listed under an account. Remove it in the App under Settings, Cores.',
				})

			const caller = env.LOCAL_DEV === 'true' ? '127.0.0.1' : ((yield* CallerIp) ?? '')
			const byCore = yield* countInWindow(`code:${coreId}`, REQUEST_WINDOW_MS, now)
			const byAddress = yield* countInWindow(`ip:${caller}`, REQUEST_WINDOW_MS, now)
			if (byCore.count > MAX_CORE_REQUESTS || byAddress.count > MAX_ADDRESS_REQUESTS)
				return yield* new RateLimited({
					message: 'Too many sign-in codes were asked for. Try again later.',
				})

			yield* Effect.orDie(
				sql.batch([
					sql`DELETE FROM core_auth_codes WHERE expires < ${new Date(now - EXPIRED_GRACE_MS).toISOString()}`,
					sql`DELETE FROM core_auth_limits WHERE window_start < ${new Date(now - Math.max(GUESS_WINDOW_MS, REQUEST_WINDOW_MS)).toISOString()}`,
				]),
			)

			const key = `amc_${randomId(48)}`
			const keyHash = yield* Effect.promise(() => digest(key))
			const expires = new Date(now + CODE_TTL_MS).toISOString()
			// A code still held by another Core is not reused; a new one is drawn instead.
			const code = yield* Effect.suspend(() => {
				const code = generateCode()
				return Effect.as(
					sql.batch([
						sql`DELETE FROM core_auth_codes WHERE core_id = ${coreId}`,
						sql`INSERT INTO core_auth_codes (code,core_id,name,address,cert_fingerprint,key_hash,expires) VALUES (${code},${coreId},${name},${address},${fingerprint},${keyHash},${expires})`,
					]),
					code,
				)
			}).pipe(Effect.retry({ times: 3 }), Effect.orDie)
			return { code, key, expiresIn: CODE_TTL_MS / 1000, pollInterval: POLL_INTERVAL_S }
		}),

	/**
	 * Core, signed out: has the owner approved yet? Sent with the key from `RequestSignInCode`.
	 * Approval is what makes that key a Core's key, so an approved key is recognised here like on
	 * every other Core call. `CodeExpired` tells the Core to ask for a new code.
	 */
	PollSignIn: (_, { headers }) =>
		Effect.gen(function* () {
			const key = tokenOf(headers)
			if (!key.startsWith('amc_')) return yield* invalidCredentials()
			const keyHash = yield* Effect.promise(() => digest(key))
			const account = yield* first<{
				id: string
				username: string
			}>`SELECT u.id, u.username FROM cores c JOIN users u ON u.id = c.owner_id WHERE c.key_hash = ${keyHash}`
			if (account) return { _tag: 'Approved' as const, account }
			const pending = yield* first<{
				expires: string
			}>`SELECT expires FROM core_auth_codes WHERE key_hash = ${keyHash}`
			if (pending && pending.expires > new Date().toISOString()) return { _tag: 'Pending' as const }
			return yield* codeExpired('That code has expired')
		}),

	/** App: which machine is behind this code, so the user can check before approving. */
	LookUpSignInCode: (entered) =>
		Effect.gen(function* () {
			const user = yield* CurrentAccount
			const row = yield* pendingCore(user.id, authCode(entered))
			return { name: row.name }
		}),

	/**
	 * App: approve the Core showing this code. It joins the account's list and the key it holds
	 * starts working. The insert reads the pending row itself, so a code replaced or expired since
	 * the lookup cannot store a key the Core no longer holds. A Core that belongs to someone else is
	 * never taken over.
	 */
	ApproveSignInCode: (entered) =>
		Effect.gen(function* () {
			const user = yield* CurrentAccount
			const env = yield* Bindings
			const row = yield* pendingCore(user.id, authCode(entered))
			const now = new Date().toISOString()
			const stored = yield* first<{
				id: string
				name: string
			}>`INSERT INTO cores (id,owner_id,name,address,cert_fingerprint,key_hash,created,last_seen) SELECT core_id, ${user.id}, name, address, cert_fingerprint, key_hash, ${now}, ${now} FROM core_auth_codes WHERE code = ${row.code} AND expires > ${now} ON CONFLICT(id) DO UPDATE SET key_hash = excluded.key_hash, name = excluded.name, address = excluded.address, cert_fingerprint = excluded.cert_fingerprint, public_address = NULL, last_seen = excluded.last_seen WHERE owner_id = excluded.owner_id RETURNING id, name`
			if (!stored) {
				const pending =
					yield* first`SELECT 1 FROM core_auth_codes WHERE code = ${row.code} AND expires > ${now}`
				if (!pending) return yield* codeExpired()
				return yield* new Forbidden({ message: 'That Core belongs to another account' })
			}
			yield* run`DELETE FROM core_auth_codes WHERE code = ${row.code}`
			// A Core that cannot be woken still learns of the approval when its code would expire.
			yield* Effect.promise(() =>
				env.CORE_SIGN_IN.getByName(stored.id)
					.approved()
					.catch((error: unknown) => console.error('Could not wake the Core', error)),
			)
			return stored
		}),

	/** App: the account's Cores. Nobody else is told where a Core is. */
	ListCores: () =>
		Effect.gen(function* () {
			const user = yield* CurrentAccount
			const rows =
				yield* all<ListedRow>`SELECT * FROM cores WHERE owner_id = ${user.id} ORDER BY created`
			return rows.map(publicCore)
		}),

	/** App: a session ticket for one of the account's Cores. */
	IssueTicket: ({ id }) => Effect.flatMap(ownCore(id), (user) => sessionTicket(user, id)),

	/** App: introduce this device to one of the account's Cores. Nothing is written. */
	Introduce: ({ id, dialer }) =>
		Effect.gen(function* () {
			yield* ownCore(id)
			const env = yield* Bindings
			const listener = yield* Effect.promise(() => env.CORE_LINK.getByName(id).introduce(dialer))
			if (!listener)
				return yield* new Unavailable({
					message: 'This Core is not connected to Amberite right now.',
				})
			return listener
		}),

	/**
	 * App: the owner takes a Core off the account. Its key stops working at once; the Core notices
	 * on its next call and signs out on its own.
	 */
	RemoveCore: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* CurrentAccount
			if (!(yield* deleteCore(id, user.id))) return yield* coreNotFound()
		}),

	/**
	 * Core, signed in: its whole state, sent once on start and again when any of it changes: where
	 * the App reaches it, the certificate the App pins, and its version. A report that changes
	 * nothing writes nothing.
	 */
	ReportState: (report) =>
		Effect.gen(function* () {
			const core = yield* CurrentCore
			const next = {
				address: yield* httpsAddress(report.address),
				public_address:
					report.publicAddress === null ? null : yield* httpsAddress(report.publicAddress),
				cert_fingerprint: report.certFingerprint,
				version: report.version,
			}
			if (STATE_FIELDS.every((field) => core[field] === next[field])) return
			yield* run`UPDATE cores SET address = ${next.address}, public_address = ${next.public_address}, cert_fingerprint = ${next.cert_fingerprint}, version = ${next.version}, last_seen = ${new Date().toISOString()} WHERE id = ${core.id}`
		}),

	/** Core, signed in: its storage now. */
	ReportStorage: (report) => Effect.flatMap(CurrentCore, (core) => reportStorage(core, report)),

	/**
	 * A server was deleted or stopped following an instance: its players and links go. With
	 * `shareId`, only while it still follows that share.
	 */
	ForgetPlayers: ({ serverId, shareId }) =>
		Effect.flatMap(CurrentCore, (core) => forgetServer(core.id, serverId, shareId)),

	/** The Core's own CLI unpairs it. */
	LeaveAccount: () =>
		Effect.flatMap(CurrentCore, (core) =>
			Effect.asVoid(deleteCore(core.id, core.owner_id, core.key_hash)),
		),
} satisfies Handlers
