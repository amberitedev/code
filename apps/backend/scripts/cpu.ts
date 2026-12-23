// The CPU check (`vp run backend:cpu`): deploys the dev stage and calls each RPC in a window of its
// own. Fails if the CPU Cloudflare recorded for one is over budget at p50 or p90. The first call on
// a new isolate may be over, which Cloudflare tolerates, so those are only reported. Takes about 35
// minutes and writes to dev's data, which it removes after.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeModule from 'node:module'
import * as NodePath from 'node:path'
import * as NodeTimersPromises from 'node:timers/promises'
import * as Password from 'effect/crypto/Password'

import { PASSWORD } from '../src/common/crypto'
import { client } from '../tests/client.mjs'

const RUNS = Array.from({ length: 10 }, (_, i) => i)
const BUDGET_US = { p50: 8_000, p90: 10_000 }
/** Quiet time each side of a window. Its query reaches a second past it: a short range reads nothing. */
const GAP_MS = 2500
const WORKER = 'amberite-backend-dev'
const DATABASE = 'amberite-accounts-dev'
const backend = NodePath.dirname(import.meta.dirname)

// Run by this Node: under `vp run`, `npx wrangler` resolves Wrangler's shim from the wrong folder.
const wranglerJs = NodePath.join(
	NodePath.dirname(NodeModule.createRequire(import.meta.url).resolve('wrangler/package.json')),
	'bin/wrangler.js',
)
const wrangler = (args: string[], input?: string) =>
	NodeChildProcess.execFileSync(process.execPath, [wranglerJs, ...args], {
		cwd: backend,
		encoding: 'utf8',
		input,
	})
/** Wrangler's sign-in token. It lapses within the hour, and Wrangler renews it when asked again. */
const signIn = () => wrangler(['auth', 'token']).trim().split('\n').at(-1) ?? ''
const fixedToken = process.env.CLOUDFLARE_API_TOKEN
let token = fixedToken ?? signIn()
const account: string =
	process.env.CLOUDFLARE_ACCOUNT_ID ?? JSON.parse(wrangler(['whoami', '--json'])).accounts[0].id

/**
 * How far this machine's clock is ahead of Cloudflare's, in ms. The analytics go by Cloudflare's,
 * and a few seconds are enough for a window to read the calls of the one before it.
 */
let ahead = 0

type Answer = { errors?: { code: number }[]; data?: unknown; result?: unknown }

/** Cloudflare's API at `path`, POSTing `body` when given. */
async function cloudflare<T>(path: string, body?: object, renewed = false): Promise<T> {
	const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: body && JSON.stringify(body),
	})
	// The header has whole seconds, so on average it is half a second behind.
	ahead = Date.now() - Date.parse(response.headers.get('date') ?? '') - 500
	const answer: Answer = await response.json()
	const lapsed =
		[401, 403].includes(response.status) ||
		answer.errors?.some((error) => [7403, 9109, 10000].includes(error.code))
	if (lapsed && !renewed && !fixedToken) {
		token = signIn()
		return cloudflare(path, body, true)
	}
	if (answer.errors?.length) throw new Error(`${path}: ${JSON.stringify(answer.errors)}`)
	return (answer.data ?? answer.result) as T
}

const [{ uuid: databaseId }] = await cloudflare<{ uuid: string }[]>(
	`/accounts/${account}/d1/database?name=${DATABASE}`,
)
/** Runs SQL on dev's D1, outside any window. Several statements may share one call. */
const sql = <Row = unknown>(text: string) =>
	cloudflare<{ results: Row[] }[]>(`/accounts/${account}/d1/database/${databaseId}/query`, {
		sql: text,
	})
const { subdomain } = await cloudflare<{ subdomain: string }>(
	`/accounts/${account}/workers/subdomain`,
)
const url = `https://${WORKER}.${subdomain}.workers.dev/rpc`

/** Requests sent so far. A call the contract refuses before sending makes none. */
let requests = 0
const call = client.caller((...request) => {
	requests++
	return fetch(...request)
}, url)
type Tag = Parameters<typeof call>[0]

const errorTag = (error: unknown) =>
	typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string'
		? error._tag
		: 'defect'
/** Calls `tag`, answering its error's tag instead of throwing, so a window counts refusals too. */
const attempt = <T extends Tag>(
	tag: T,
	payload: Parameters<typeof call<T>>[1],
	credential?: string,
) =>
	call(tag, payload, { token: credential }).then(
		(value) => ({ ok: true as const, outcome: 'ok', value }),
		(error: unknown) => ({ ok: false as const, outcome: errorTag(error) }),
	)
/** Calls `tag` outside any window, and throws if it fails. */
async function must<T extends Tag>(
	tag: T,
	payload: Parameters<typeof call<T>>[1],
	credential?: string,
) {
	const result = await attempt(tag, payload, credential)
	if (!result.ok) throw new Error(`${tag} failed while preparing: ${result.outcome}`)
	return result.value
}

interface Window {
	name: string
	start: number
	end: number
	sent: number
	outcomes: Map<string, number>
}
const windows: Window[] = []
/** The window of calls that each meet a new isolate, which is reported and never fails. */
const COLD = 'first calls after deploy (cold)'

/** One window: `run` for each of `args`, one call after another, alone in it. */
async function measure<A>(
	name: string,
	args: readonly A[],
	run: (arg: A) => Promise<{ outcome: string }>,
) {
	await NodeTimersPromises.setTimeout(GAP_MS)
	const start = Date.now()
	const sentBefore = requests
	const outcomes = new Map<string, number>()
	for (const arg of args) {
		const { outcome } = await run(arg)
		outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)
	}
	const end = Date.now()
	await NodeTimersPromises.setTimeout(GAP_MS)
	windows.push({ name, start, end, sent: requests - sentBefore, outcomes })
	process.stdout.write(`${name} `)
}

interface Seen {
	sum: { requests: number }
	quantiles: { cpuTimeP50: number; cpuTimeP90: number }
	max: { cpuTime: number }
}

/** Each window's CPU, once the analytics hold every request it sent. */
async function readWindows() {
	const fields = 'sum { requests } quantiles { cpuTimeP50 cpuTimeP90 } max { cpuTime }'
	const second = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
	const range = (window: Window) =>
		`datetime_geq: "${second(window.start - ahead - 1000)}", datetime_leq: "${second(window.end - ahead + 1000)}"`
	const read = async (batch: Window[]) => {
		const queries = batch.map(
			(window, index) =>
				`w${index}: workersInvocationsAdaptive(limit: 1, filter: { scriptName: "${WORKER}", ${range(window)} }) { ${fields} }`,
		)
		const query = `query($account: String!) { viewer { accounts(filter: { accountTag: $account }) { ${queries.join(' ')} } } }`
		const data = await cloudflare<{ viewer: { accounts: Record<string, Seen[]>[] } }>('/graphql', {
			query,
			variables: { account },
		})
		return batch.map((_, index) => data.viewer.accounts[0]?.[`w${index}`]?.[0])
	}
	// The analytics take minutes to hold an invocation, and short ranges longer.
	for (let tries = 0; ; tries++) {
		const seen: (Seen | undefined)[] = []
		for (let i = 0; i < windows.length; i += 25)
			seen.push(...(await read(windows.slice(i, i + 25))))
		const missing = windows.filter(
			(window, index) => (seen[index]?.sum.requests ?? 0) < window.sent,
		)
		if (!missing.length || tries === 60)
			return windows.map((window, index) => ({ ...window, seen: seen[index] }))
		process.stdout.write(`\r${missing.length} windows still missing calls `)
		await NodeTimersPromises.setTimeout(15_000)
	}
}

const run = NodeCrypto.randomBytes(3).toString('hex')
const prefix = `cpucheck-${run}`
const named = (name: string) => `${prefix}-${name}`
const sha256 = (value: string | Buffer) =>
	NodeCrypto.createHash('sha256').update(value).digest('hex')
const quote = (value: string | number | null) =>
	value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`
const insert = (table: string, row: Record<string, string | number | null>) =>
	`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.values(row).map(quote).join(',')});`
const now = new Date().toISOString()
const FRIENDS = 100

/** A session `sessionId` of `userId`'s: its token, and the statement that makes it. */
function session(sessionId: string, userId: string) {
	const token = `mra_${NodeCrypto.randomBytes(24).toString('hex')}`
	const statement = insert('sessions', {
		id: sessionId,
		token_hash: sha256(token),
		user_id: userId,
		created: now,
		last_login: now,
		expires: '2099-01-01',
		refresh_expires: '2099-01-01',
		user_agent: 'cpu check',
		ip: '127.0.0.1',
	})
	return { token, statement }
}
const statements: string[] = []
/** A user with a session; answers its token. */
function user(name: string, extra: Record<string, string> = {}) {
	const { token, statement } = session(named(`session-${name}`), named(name))
	statements.push(
		insert('users', {
			id: named(name),
			username: named(name),
			email: `${named(name)}@cpucheck.invalid`,
			created: now,
			...extra,
		}),
		statement,
	)
	return token
}
/** A Core of `owner`'s, storing for others when `storage`; answers its key. */
function core(name: string, owner: string, storage = false) {
	const key = `amc_${NodeCrypto.randomBytes(24).toString('hex')}`
	const address = 'https://203.0.113.9:16662'
	statements.push(
		insert('cores', {
			id: named(name),
			owner_id: named(owner),
			name: named(name),
			address,
			public_address: address,
			cert_fingerprint: 'f'.repeat(64),
			key_hash: sha256(key),
			created: now,
			last_seen: now,
		}),
	)
	if (storage)
		statements.push(
			insert('core_storage', {
				core_id: named(name),
				enabled: 1,
				service: 1,
				cap: 1024 ** 4,
				used: 0,
				free: 1024 ** 4,
				egress_cap: 1024 ** 4,
				egress_today: 0,
				reported: now,
			}),
		)
	return key
}
const password = (i: number) => `Cpu-check-${run}-${i}-correct-horse-battery`
const hashed = (plain: string) => {
	const salt = NodeCrypto.randomBytes(16)
	const hash = NodeCrypto.pbkdf2Sync(plain, salt, PASSWORD.iterations, 32, 'sha256')
	return Password.encode({ algorithm: PASSWORD, salt, hash })
}

const owner = user('owner')
const admin = user('admin', { role: 'admin' })
const member = user('member')
user('pool')
const poolKey = core('pool', 'pool', true)
const ownKey = core('own', 'owner')
const friends = Array.from({ length: FRIENDS }, (_, i) => {
	const token = user(`f${i}`)
	statements.push(
		insert('friends', {
			user_id: named('owner'),
			friend_id: named(`f${i}`),
			accepted: 1,
			created: now,
		}),
	)
	return token
})
const many = (name: string, extra?: Record<string, string>) =>
	RUNS.map((i) => user(`${name}${i}`, extra))
const strangers = many('stranger')
const doomed = many('doomed')
many('target')
const twoFactor = many('two-factor')
const changing = many('password', { password_hash: hashed(password(0)) })
const leaving = RUNS.map((i) => core(`leaving${i}`, 'owner'))
for (const i of RUNS) core(`removed${i}`, 'owner')
const notifications = Array.from({ length: 6 * RUNS.length }, (_, i) => {
	statements.push(
		insert('notifications', {
			id: named(`n${i}`),
			user_id: named('owner'),
			body: JSON.stringify({ type: 'two_factor_removed' }),
			created: now,
		}),
	)
	return named(`n${i}`)
})
const sessions = Array.from({ length: 2 * RUNS.length }, (_, i) => {
	const { token, statement } = session(named(`extra${i}`), named('owner'))
	statements.push(statement)
	return { id: named(`extra${i}`), token }
})

/**
 * Removes what this run made, and what an interrupted one left. Shares and avatars go through the
 * backend, which deletes their files, signed in with a session made for it.
 */
async function clean() {
	const [found] = await sql<{ id: string; avatar: number; shares: string }>(
		`SELECT id, avatar_url IS NOT NULL AS avatar, (SELECT json_group_array(s.id) FROM shared_instances s WHERE s.owner_id = u.id) AS shares FROM users u WHERE id LIKE 'cpucheck-%' AND (avatar_url IS NOT NULL OR EXISTS (SELECT 1 FROM shared_instances s WHERE s.owner_id = u.id))`,
	)
	for (const { id: userId, avatar, shares } of found?.results ?? []) {
		const { token, statement } = session(
			`cpucheck-clean-${NodeCrypto.randomBytes(8).toString('hex')}`,
			userId,
		)
		await sql(statement)
		for (const share of JSON.parse(shares) as string[])
			await attempt('DeleteSharedInstance', { id: share }, token)
		if (avatar) await attempt('RemoveAvatar', { id: userId }, token)
	}
	await sql(
		[
			`DELETE FROM users WHERE id LIKE 'cpucheck-%' OR email LIKE '%@cpucheck.invalid'`,
			`DELETE FROM email_outbox WHERE recipient LIKE '%@cpucheck.invalid'`,
			`DELETE FROM core_auth_codes WHERE name LIKE 'cpucheck-%'`,
			`DELETE FROM core_auth_limits WHERE scope LIKE 'code:cpucheck-%'`,
		].join('; '),
	)
}

/** A 1x1 PNG. */
const png = Uint8Array.from(
	Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		'base64',
	),
)
const icon = { background: { type: 'color', value: '#336699' }, symbol: 'cube' } as const
const content: Parameters<typeof call<'CreateVersion'>>[1]['content'] = {
	modrinthIds: [],
	modpackId: null,
	removedFiles: [],
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.9',
}
const FILES = 4096
const SIZE = 20_000
const BATCH = client.PUSH_BATCH_FILES
/** A version's files, `count` of them, each its own object, sorted as a push sends them. */
const files = (count = FILES) =>
	Array.from({ length: count }, () => {
		const object = sha256(NodeCrypto.randomBytes(32))
		return {
			fileName: `mods/${object.slice(0, 16)}.jar`,
			fileType: 'mod',
			fileSize: SIZE,
			sha1: NodeCrypto.createHash('sha1').update(NodeCrypto.randomBytes(16)).digest('hex'),
			sha256: sha256(NodeCrypto.randomBytes(16)),
			object,
			objectSize: SIZE + 16,
		}
	}).sort((a, b) => (a.object < b.object ? -1 : 1))
type File = ReturnType<typeof files>[number]
const rootOf = (external: File[]) =>
	sha256(Buffer.concat(external.map((file) => Buffer.from(file.object, 'hex'))))
/** A push of `external` to share `share` as the App sends it: its batches, then the version. */
function pushOf(share: string, external: File[]) {
	const versionHash = rootOf(external)
	const batches: File[][] = []
	for (let i = 0; i < external.length; i += BATCH) batches.push(external.slice(i, i + BATCH))
	return {
		versionHash,
		batches: batches.map((list, batch) => ({ id: share, versionHash, batch, files: list })),
		version: { id: share, content, versionHash, batches: batches.length },
	}
}
type Push = ReturnType<typeof pushOf>
const storage = (versions: { root: string; bytes: number }[]) => ({
	enabled: true,
	service: true,
	cap: 1024 ** 4,
	used: 0,
	free: 1024 ** 4,
	egressCap: 1024 ** 4,
	egressToday: 0,
	versions,
})
/** A TOTP code for a base32 `secret`, as an authenticator shows it now. */
function totp(secret: string) {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
	let bits = ''
	for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
	const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
	const counter = Buffer.alloc(8)
	counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
	const hash = NodeCrypto.createHmac('sha1', key).update(counter).digest()
	const offset = hash[hash.length - 1]! & 15
	return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
/** Sign-in attempts are throttled per caller; the counters on dev go before each such window. */
const unthrottle = () => sql(`DELETE FROM auth_attempts WHERE key LIKE 'auth:%'`)
const coreState = {
	version: '0.1.0',
	address: 'https://203.0.113.9:16662',
	publicAddress: null,
	certFingerprint: 'f'.repeat(64),
}

async function calls() {
	// First calls on fresh isolates, before anything warmed them.
	const first = [
		() => attempt('CheckHealth', undefined),
		() => attempt('GetCurrentUser', undefined, owner),
		() => attempt('ListFriends', undefined, owner),
		() => attempt('ListSharedInstances', undefined, owner),
		() => attempt('GetShareStorage', undefined, owner),
		() => attempt('ListCores', undefined, owner),
		() => attempt('ListUserNotifications', { id: named('owner') }, owner),
		() => attempt('GetUsers', { ids: [named('f0')] }, owner),
		() => attempt('GetPreferences', { id: named('owner') }, owner),
		() => attempt('ReportState', coreState, ownKey),
		() => attempt('ReportStorage', storage([]), poolKey),
	]
	await measure(COLD, first, (send) => send())

	await measure('CheckHealth', RUNS, () => attempt('CheckHealth', undefined))
	await measure('GetCurrentUser', RUNS, () => attempt('GetCurrentUser', undefined, owner))
	await measure(`GetUsers (${FRIENDS})`, RUNS, () =>
		attempt('GetUsers', { ids: friends.map((_, i) => named(`f${i}`)) }, owner),
	)
	await measure('GetUser', RUNS, () => attempt('GetUser', { id: named('f0') }, owner))
	await measure('SearchUsers', RUNS, () => attempt('SearchUsers', { query: prefix }, owner))
	await measure(`ListFriends (${FRIENDS})`, RUNS, () => attempt('ListFriends', undefined, owner))
	await measure('AddFriend', RUNS, (i) =>
		attempt('AddFriend', { id: named(`stranger${i}`) }, owner),
	)
	await measure('RemoveFriend', RUNS, (i) =>
		attempt('RemoveFriend', { id: named(`stranger${i}`) }, owner),
	)
	await measure('BlockUser', RUNS, (i) =>
		attempt('BlockUser', { id: named(`stranger${i}`) }, owner),
	)
	await measure('ListBlocks', RUNS, () => attempt('ListBlocks', undefined, owner))
	await measure('UnblockUser', RUNS, (i) =>
		attempt('UnblockUser', { id: named(`stranger${i}`) }, owner),
	)
	await measure('EditUser', RUNS, (i) =>
		attempt('EditUser', { id: named('owner'), bio: `cpu ${i}` }, owner),
	)
	await measure('GetPreferences', RUNS, () =>
		attempt('GetPreferences', { id: named('owner') }, owner),
	)
	const preferences = {
		appearance: {},
		behavior: {},
		localization: {},
		layouts: {},
		sidebars: {},
		social: {},
	}
	await measure('EditPreferences', RUNS, () =>
		attempt('EditPreferences', { id: named('owner'), ...preferences }, owner),
	)
	await measure('ChangeAvatar', RUNS, () =>
		attempt('ChangeAvatar', { id: named('owner'), ext: 'png', image: png }, owner),
	)
	await measure('RemoveAvatar', RUNS, () => attempt('RemoveAvatar', { id: named('owner') }, owner))

	await measure('ListUserNotifications', RUNS, () =>
		attempt('ListUserNotifications', { id: named('owner') }, owner),
	)
	await measure('GetNotification', RUNS, (i) =>
		attempt('GetNotification', { id: notifications[i]! }, owner),
	)
	await measure('ReadNotification', RUNS, (i) =>
		attempt('ReadNotification', { id: notifications[i]! }, owner),
	)
	await measure('DeleteNotification', RUNS, (i) =>
		attempt('DeleteNotification', { id: notifications[i]! }, owner),
	)
	const some = (n: number) => notifications.slice(n * RUNS.length, (n + 1) * RUNS.length)
	await measure('GetNotifications', RUNS, () =>
		attempt('GetNotifications', { ids: some(1) }, owner),
	)
	await measure('ReadNotifications', RUNS, () =>
		attempt('ReadNotifications', { ids: some(2) }, owner),
	)
	await measure('DeleteNotifications', RUNS, () =>
		attempt('DeleteNotifications', { ids: some(3) }, owner),
	)

	await measure('ListSessions', RUNS, () => attempt('ListSessions', undefined, owner))
	await measure('DeleteSession', RUNS, (i) =>
		attempt('DeleteSession', { id: sessions[i]!.id }, owner),
	)
	await measure('RefreshSession', RUNS, (i) =>
		attempt('RefreshSession', undefined, sessions[RUNS.length + i]!.token),
	)
	await measure('StartTwoFactorSetup', RUNS, (i) =>
		attempt('StartTwoFactorSetup', undefined, twoFactor[i]),
	)
	const starts = []
	for (const token of twoFactor)
		starts.push({ token, ...(await must('StartTwoFactorSetup', undefined, token)) })
	const backups: { token: string; code: string }[] = []
	await measure('EnableTwoFactor', starts, async ({ token, secret, flow }) => {
		const result = await attempt('EnableTwoFactor', { code: totp(secret), flow }, token)
		backups.push({ token, code: (result.ok && result.value.backupCodes[0]) || '000000' })
		return result
	})
	await measure('DisableTwoFactor', backups, ({ token, code }) =>
		attempt('DisableTwoFactor', { code }, token),
	)
	await measure('ResendVerifyEmail', RUNS, () => attempt('ResendVerifyEmail', undefined, owner))
	await measure('ChangeEmail', RUNS, (i) =>
		attempt('ChangeEmail', { email: `${named(`changed${i}`)}@cpucheck.invalid` }, strangers[i]),
	)
	await measure('VerifyEmail', RUNS, () =>
		attempt('VerifyEmail', { flow: 'not-a-flow-0000000000' }),
	)
	await unthrottle()
	await measure('ChangePassword (PBKDF2 twice)', RUNS, (i) =>
		attempt(
			'ChangePassword',
			{ oldPassword: password(0), newPassword: password(i + 1) },
			changing[i],
		),
	)
	await unthrottle()
	const newAccount = (i: number) => ({
		username: named(`new${i}`),
		password: password(i),
		email: `${named(`new${i}`)}@cpucheck.invalid`,
		accountConsent: true,
	})
	await measure('ValidateNewAccount', RUNS, (i) => attempt('ValidateNewAccount', newAccount(i)))
	await unthrottle()
	await measure('CreateAccount', RUNS, (i) => attempt('CreateAccount', newAccount(i)))
	await unthrottle()
	await measure('LogIn', RUNS, (i) =>
		attempt('LogIn', { username: named(`password${i}`), password: password(i + 1) }),
	)
	await unthrottle()
	await measure('LogInTwoFactor', RUNS, () =>
		attempt('LogInTwoFactor', { code: '000000', flow: 'not-a-flow-0000000000' }),
	)
	await unthrottle()
	await measure('RequestPasswordReset', RUNS, (i) =>
		attempt('RequestPasswordReset', { username: named(`target${i}`) }),
	)
	await unthrottle()

	// Cores.
	await measure('ListCores', RUNS, () => attempt('ListCores', undefined, owner))
	await measure('IssueTicket', RUNS, () => attempt('IssueTicket', { id: named('own') }, owner))
	const dialer = { id: 'a'.repeat(64), candidates: ['203.0.113.10:4000'] }
	await measure('Introduce', RUNS, () => attempt('Introduce', { id: named('own'), dialer }, owner))
	await measure('ReportState', RUNS, () => attempt('ReportState', coreState, ownKey))
	const signingIn = (i: number) => ({
		key: `amc_${NodeCrypto.randomBytes(24).toString('hex')}`,
		payload: {
			coreId: named(`sign-in${i}`),
			name: named(`sign-in${i}`),
			address: 'https://203.0.113.11:16662',
			certFingerprint: null,
		},
	})
	await measure('RequestSignInCode', RUNS.map(signingIn), ({ key, payload }) =>
		attempt('RequestSignInCode', payload, key),
	)
	const polling = RUNS.map((i) => signingIn(i + RUNS.length))
	const codes: string[] = []
	for (const { key, payload } of polling)
		codes.push((await must('RequestSignInCode', payload, key)).code)
	await measure('PollSignIn', polling, ({ key }) => attempt('PollSignIn', undefined, key))
	await measure('LookUpSignInCode', codes, (code) => attempt('LookUpSignInCode', { code }, owner))
	await measure('ApproveSignInCode', codes, (code) => attempt('ApproveSignInCode', { code }, owner))
	await measure('RemoveCore', RUNS, (i) =>
		attempt('RemoveCore', { id: named(`removed${i}`) }, owner),
	)
	await measure('LeaveAccount', leaving, (key) => attempt('LeaveAccount', undefined, key))

	// Shares, each of the owner's with a 4,096-file version, and a second one pushed in the windows.
	const shares: string[] = []
	await measure('CreateSharedInstance', RUNS, async (i) => {
		const result = await attempt('CreateSharedInstance', { name: `cpu ${i}` }, owner)
		if (result.ok) shares.push(result.value.id)
		return result
	})
	const share = shares[0]!
	await measure('GetSharedInstance', RUNS, () => attempt('GetSharedInstance', { id: share }, owner))
	await measure('UpdateSharedInstance', shares, (id) =>
		attempt('UpdateSharedInstance', { id, name: 'cpu check' }, owner),
	)
	await measure('SetIcon', shares, (id) => attempt('SetIcon', { id, image: png }, owner))
	await measure('SetGeneratedIcon', shares, (id) =>
		attempt('SetGeneratedIcon', { id, icon }, owner),
	)
	await measure('RemoveIcon', shares, (id) => attempt('RemoveIcon', { id }, owner))
	await measure('InviteInstanceUsers', RUNS, (i) =>
		attempt(
			'InviteInstanceUsers',
			{ id: shares[i]!, userIds: [named('member'), named(`f${i}`)] },
			owner,
		),
	)
	await measure('AcceptPendingInvite', shares, (id) =>
		attempt('AcceptPendingInvite', { id }, member),
	)
	await measure('DeclinePendingInvite', RUNS, (i) =>
		attempt('DeclinePendingInvite', { id: shares[i]! }, friends[i]),
	)
	await measure('ListInstanceUsers', RUNS, () => attempt('ListInstanceUsers', { id: share }, owner))
	await measure('ListSharedInstances', RUNS, () => attempt('ListSharedInstances', undefined, owner))
	const links: string[] = []
	await measure('CreateInvite', RUNS, async () => {
		const result = await attempt('CreateInvite', { id: share, maxUses: 5 }, owner)
		if (result.ok) links.push(result.value.id)
		return result
	})
	await measure('ListInvites', RUNS, () => attempt('ListInvites', { id: share }, owner))

	const held = (pushes: Push[]) =>
		pushes.map((push) => ({ root: push.versionHash, bytes: FILES * (SIZE + 16) }))
	const firsts = shares.map((share) => pushOf(share, files()))
	for (const push of firsts) {
		for (const batch of push.batches) await must('AddVersionFiles', batch, owner)
		await must('CreateVersion', push.version, owner)
	}
	await must('ReportStorage', storage(held(firsts)), poolKey)
	// Each share's second version: its first and last batches in a window, the others outside any.
	const seconds = shares.map((share) => pushOf(share, files()))
	await measure(`AddVersionFiles (${BATCH} files)`, seconds, (push) =>
		attempt('AddVersionFiles', push.batches[0]!, owner),
	)
	for (const push of seconds)
		for (const batch of push.batches.slice(1, -1)) await must('AddVersionFiles', batch, owner)
	await measure(`AddVersionFiles (last ${BATCH} of ${FILES} files)`, seconds, (push) =>
		attempt('AddVersionFiles', push.batches.at(-1)!, owner),
	)
	await measure(`CreateVersion (${FILES} files)`, seconds, (push) =>
		attempt('CreateVersion', push.version, owner),
	)
	const versions = held([...firsts, ...seconds])
	await must('ReportStorage', storage(versions), poolKey)
	await measure(`ReportStorage (${versions.length} versions)`, RUNS, () =>
		attempt('ReportStorage', storage(versions), poolKey),
	)
	await measure(`GetLatestVersion (${FILES} files)`, shares, (id) =>
		attempt('GetLatestVersion', { id }, owner),
	)
	await measure(`GetVersion (${FILES} files, member)`, shares, (id) =>
		attempt('GetVersion', { id, version: 2 }, member),
	)
	await measure(`GetInvite (${FILES} files)`, links, (id) =>
		attempt('GetInvite', { id, version: true }),
	)
	await measure('AcceptInvite', RUNS, (i) =>
		attempt('AcceptInvite', { id: share, inviteId: links[i % links.length]! }, strangers[i]),
	)
	await measure('DeleteInvite', links, (inviteId) =>
		attempt('DeleteInvite', { id: share, inviteId }, owner),
	)
	await measure('ReportVersion', shares, (shareId) =>
		attempt(
			'ReportVersion',
			{ id: shareId, version: 2, coreId: named('pool'), kind: 'content' },
			member,
		),
	)
	const smalls = shares.map((share) => pushOf(share, files(BATCH)))
	for (const push of smalls)
		for (const batch of push.batches) await must('AddVersionFiles', batch, owner)
	await measure(`CreateVersion (${BATCH} files)`, smalls, (push) =>
		attempt('CreateVersion', push.version, owner),
	)
	await measure('DeleteVersion', shares, (id) =>
		attempt('DeleteVersion', { id, version: 1 }, owner),
	)
	await measure('GetShareStorage', RUNS, () => attempt('GetShareStorage', undefined, owner))
	await measure('RemoveInstanceUsers', shares, (shareId) =>
		attempt('RemoveInstanceUsers', { id: shareId, userIds: [named('member')] }, owner),
	)

	// Moderation.
	const targets = RUNS.map((i) => named(`target${i}`))
	await measure('GetBlacklistStatus', targets, (userId) =>
		attempt('GetBlacklistStatus', { userId }, admin),
	)
	await measure('BlacklistUsers', targets, (userId) =>
		attempt('BlacklistUsers', { userIds: [userId] }, admin),
	)
	await measure('UnblacklistUsers', targets, (userId) =>
		attempt('UnblacklistUsers', { userIds: [userId] }, admin),
	)
	await measure('DeleteModeratedFile', shares, (id) =>
		attempt('DeleteModeratedFile', { id, version: 2, file: 'mods/none.jar' }, admin),
	)
	await measure('LockUser', targets, (id) =>
		attempt('LockUser', { id, reason: 'cpu check' }, admin),
	)
	await measure('UnlockUser', targets, (id) => attempt('UnlockUser', { id }, admin))
	await measure('RevokeUserSessions', targets, (id) => attempt('RevokeUserSessions', { id }, admin))
	await measure('ForcePasswordReset', targets, (id) => attempt('ForcePasswordReset', { id }, admin))
	await measure('ResetUserTwoFactor', targets, (id) => attempt('ResetUserTwoFactor', { id }, admin))

	// A Core's servers and their shares.
	const servers: string[] = []
	await measure('CreateServerShare', RUNS, async (i) => {
		const result = await attempt(
			'CreateServerShare',
			{ name: `server ${i}`, serverId: `srv${i}` },
			ownKey,
		)
		if (result.ok) servers.push(result.value.id)
		return result
	})
	await measure('RenameServerShare', servers, (id) =>
		attempt('RenameServerShare', { id, name: 'renamed' }, ownKey),
	)
	await measure('SetServerShareIcon', servers, (id) =>
		attempt('SetServerShareIcon', { id, image: png }, ownKey),
	)
	await measure('SetServerShareGeneratedIcon', servers, (id) =>
		attempt('SetServerShareGeneratedIcon', { id, icon }, ownKey),
	)
	await measure('RemoveServerShareIcon', servers, (id) =>
		attempt('RemoveServerShareIcon', { id }, ownKey),
	)
	const serverPushes = servers.map((server) => pushOf(server, files()))
	await measure(`AddServerShareVersionFiles (${BATCH} files)`, serverPushes, (push) =>
		attempt('AddServerShareVersionFiles', push.batches[0]!, ownKey),
	)
	for (const push of serverPushes)
		for (const batch of push.batches.slice(1))
			await must('AddServerShareVersionFiles', batch, ownKey)
	await measure(`CreateServerShareVersion (${FILES} files)`, serverPushes, (push) =>
		attempt('CreateServerShareVersion', push.version, ownKey),
	)
	await measure(`GetLatestShareVersion (${FILES} files)`, servers, (id) =>
		attempt('GetLatestShareVersion', { id }, ownKey),
	)
	await measure(`GetShareVersion (${FILES} files)`, servers, (id) =>
		attempt('GetShareVersion', { id, version: 1 }, ownKey),
	)
	const ref = (i: number) => ({ coreId: named('own'), serverId: `srv${i}` })
	const followed = (i: number) => ({
		instanceId: servers[i]!,
		name: `server ${i}`,
		port: 25565,
		outside: null,
	})
	await measure('InvitePlayers', RUNS, (i) =>
		attempt('InvitePlayers', { ...ref(i), ...followed(i), userIds: [named(`f${i}`)] }, owner),
	)
	await measure('ListPlayers', RUNS, (i) => attempt('ListPlayers', ref(i), owner))
	const playerLinks: string[] = []
	await measure('CreatePlayerLink', RUNS, async (i) => {
		const result = await attempt(
			'CreatePlayerLink',
			{ ...ref(i), ...followed(i), maxUses: 5 },
			owner,
		)
		if (result.ok) playerLinks.push(result.value.id)
		return result
	})
	await measure('ListPlayerLinks', RUNS, (i) => attempt('ListPlayerLinks', ref(i), owner))
	await measure('DeletePlayerLink', RUNS, (i) =>
		attempt('DeletePlayerLink', { ...ref(i), inviteId: playerLinks[i]! }, owner),
	)
	await measure('RemovePlayers', RUNS, (i) =>
		attempt('RemovePlayers', { ...ref(i), userIds: [named(`f${i}`)] }, owner),
	)
	await measure('ForgetPlayers', RUNS, (i) =>
		attempt('ForgetPlayers', { serverId: `srv${i}`, shareId: null }, ownKey),
	)
	await measure('DeleteServerShare', servers, (id) => attempt('DeleteServerShare', { id }, ownKey))

	// Last, as they end what the windows above used.
	await measure('DeleteSharedInstance', shares, (id) =>
		attempt('DeleteSharedInstance', { id }, owner),
	)
	await measure('DeleteUser', RUNS, (i) =>
		attempt('DeleteUser', { id: named(`doomed${i}`) }, doomed[i]),
	)
}

console.log('Deploying the dev stage')
// Alchemy takes credentials from the environment before its own profile.
NodeChildProcess.execFileSync('pnpm', ['run', 'deploy:dev', '--yes'], {
	cwd: backend,
	shell: true,
	stdio: 'inherit',
	env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account },
})
// A deploy with no changes keeps the warm isolates. A new secret is a new version, so the first
// calls below meet fresh ones. Alchemy leaves secrets it did not set alone.
wrangler(['secret', 'put', 'CPU_CHECK_RUN', '--name', WORKER], run)
const began = Date.now()
// An interrupted run's storage Core would take some of this run's shares and never confirm them.
await clean()
try {
	await sql(statements.join('\n'))
	console.log(`Calling ${url}, ${RUNS.length} calls a window:`)
	await calls()
	console.log('\nWaiting for the analytics')
	const ms = (us: number | undefined) => (us === undefined ? '-' : (us / 1000).toFixed(1))
	const rows = (await readWindows()).map(({ name, sent, outcomes, seen }) => ({
		name,
		sent,
		seen: seen?.sum.requests ?? 0,
		p50: seen?.quantiles.cpuTimeP50,
		p90: seen?.quantiles.cpuTimeP90,
		max: seen?.max.cpuTime,
		outcomes: [...outcomes].map(([outcome, count]) => `${outcome} ${count}`).join(', '),
	}))
	const isOver = (row: (typeof rows)[number]) =>
		row.name !== COLD && ((row.p50 ?? 0) > BUDGET_US.p50 || (row.p90 ?? 0) > BUDGET_US.p90)
	const cells = (...values: (string | number)[]) =>
		[
			String(values[0]).padEnd(46),
			...values.slice(1, 6).map((value) => String(value).padStart(6)),
			` ${values[6]}`,
		].join(' ')
	console.log(`\n${cells('call', 'sent', 'seen', 'p50', 'p90', 'max', 'answers')}`)
	for (const row of rows) {
		console.log(
			cells(
				row.name,
				row.sent,
				row.seen,
				ms(row.p50),
				ms(row.p90),
				ms(row.max),
				row.outcomes + (isOver(row) ? '  OVER' : ''),
			),
		)
	}
	console.log(
		`CPU in ms, from the Workers analytics of each window. ${requests} requests in ${Math.round((Date.now() - began) / 60_000)} minutes.`,
	)
	const over = rows.filter(isOver)
	if (over.length) {
		console.error(
			`${over.length} calls are over ${BUDGET_US.p50 / 1000} ms at p50 or ${BUDGET_US.p90 / 1000} ms at p90.`,
		)
		process.exitCode = 1
	}
} finally {
	await clean()
}
