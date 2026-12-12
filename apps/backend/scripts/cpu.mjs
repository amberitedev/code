// The CPU check: deploys the dev stage, calls each backend RPC in a time window of its own, and
// reads the CPU Cloudflare recorded for each window from the Workers analytics, the same numbers
// the dashboard shows. Fails if any window's p99 is over the Free plan's 10 ms. Run it before a
// deploy, not in CI: it takes about ten minutes and writes to dev's data, which it removes after.
//
// vp run backend:cpu [--no-deploy] [--runs 10] [--only Tag,Tag]

import { execFileSync } from 'node:child_process'
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

import { client } from '../tests/client.mjs'

const { values: options } = parseArgs({
	options: {
		'no-deploy': { type: 'boolean', default: false },
		runs: { type: 'string', default: '10' },
		only: { type: 'string' },
	},
})
const RUNS = Number(options.runs)
const only = options.only?.split(',')
const BUDGET_US = 10_000
/** Quiet time each side of a window. Its query reaches a second past it: a short range reads nothing. */
const GAP_MS = 2500
const WORKER = 'amberite-backend-dev'
const DATABASE = 'amberite-accounts-dev'
const backend = new URL('..', import.meta.url)

// ------------------------------------------------------------------------------------ Cloudflare

const wrangler = (...args) =>
	execFileSync('npx', ['wrangler', ...args], {
		cwd: backend,
		shell: true,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
/** Wrangler's sign-in token. It lapses within the hour, and Wrangler renews it when asked again. */
const signIn = () => wrangler('auth', 'token').trim().split('\n').at(-1)
let token = process.env.CLOUDFLARE_API_TOKEN ?? signIn()
const account =
	process.env.CLOUDFLARE_ACCOUNT_ID ?? JSON.parse(wrangler('whoami', '--json')).accounts[0].id

async function cloudflare(path, body, renewed = false) {
	const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: body && JSON.stringify(body),
	})
	const answer = await response.json()
	const lapsed =
		[401, 403].includes(response.status) ||
		answer.errors?.some((error) => [7403, 9109, 10000].includes(error.code))
	if (lapsed && !renewed && !process.env.CLOUDFLARE_API_TOKEN) {
		token = signIn()
		return cloudflare(path, body, true)
	}
	if (answer.errors?.length) throw new Error(`${path}: ${JSON.stringify(answer.errors)}`)
	return answer.data ?? answer.result
}

const [{ uuid: databaseId }] = await cloudflare(`/accounts/${account}/d1/database?name=${DATABASE}`)
/** Runs SQL on dev's D1, outside any window. Several statements may share one call. */
const sql = (text, params = []) =>
	cloudflare(`/accounts/${account}/d1/database/${databaseId}/query`, { sql: text, params })
const { subdomain } = await cloudflare(`/accounts/${account}/workers/subdomain`)
const url = `https://${WORKER}.${subdomain}.workers.dev/rpc`

// --------------------------------------------------------------------------------------- windows

/** Requests sent so far. A call the contract refuses before sending makes none. */
let requests = 0
const began = Date.now()
const call = client.caller((...request) => {
	requests++
	return fetch(...request)
}, url)
/** Calls `tag`, answering its error's tag instead of throwing, so a window counts refusals too. */
const attempt = (tag, payload, credential) =>
	call(tag, payload, { token: credential }).then(
		(value) => ({ outcome: 'ok', value }),
		(error) => ({ outcome: error?._tag ?? 'defect', error }),
	)
/** Calls `tag` outside any window, and throws if it fails. */
const must = async (tag, payload, credential) => {
	const result = await attempt(tag, payload, credential)
	if (result.outcome !== 'ok')
		throw new Error(`${tag} failed while preparing: ${result.error?.message ?? result.outcome}`)
	return result.value
}

const windows = []
/**
 * One window: `prepare(i)` gives each call's arguments before it opens, then `run` makes the calls
 * one after another, alone in it.
 */
async function measure(name, run, prepare = (i) => i, runs = RUNS) {
	if (only && !only.some((tag) => name.includes(tag))) return
	const args = []
	for (let i = 0; i < runs; i++) args.push(await prepare(i))
	await sleep(GAP_MS)
	const start = Date.now()
	const sentBefore = requests
	const outcomes = new Map()
	for (const arg of args) {
		const { outcome } = await run(arg)
		outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)
	}
	const end = Date.now()
	await sleep(GAP_MS)
	windows.push({ name, start, end, sent: requests - sentBefore, outcomes })
	process.stdout.write(`${name} `)
}

/** Each window's requests and CPU, once the analytics hold every request it sent. */
async function readWindows() {
	const fields = 'sum { requests } quantiles { cpuTimeP50 cpuTimeP99 } max { cpuTime }'
	const second = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
	const query = (batch) =>
		`query($account: String!) { viewer { accounts(filter: { accountTag: $account }) { ${batch
			.map(
				(window, index) =>
					`w${index}: workersInvocationsAdaptive(limit: 1, filter: { scriptName: "${WORKER}", datetime_geq: "${second(window.start - 1000)}", datetime_leq: "${second(window.end + 1000)}" }) { ${fields} }`,
			)
			.join(' ')} } } }`
	const read = async (batch) => {
		const data = await cloudflare('/graphql', { query: query(batch), variables: { account } })
		return batch.map((_, index) => data.viewer.accounts[0][`w${index}`][0])
	}
	// The analytics take minutes to hold an invocation, and short ranges longer.
	for (let tries = 0; ; tries++) {
		const seen = []
		for (let i = 0; i < windows.length; i += 25) seen.push(...(await read(windows.slice(i, i + 25))))
		const results = windows.map((window, index) => ({ ...window, seen: seen[index] }))
		const missing = results.filter((window) => (window.seen?.sum.requests ?? 0) < window.sent)
		if (!missing.length || tries === 60) return results
		process.stdout.write(`\r${missing.length} windows still missing calls `)
		await sleep(15_000)
	}
}

// ------------------------------------------------------------------------------------- test data

const run = randomBytes(3).toString('hex')
const prefix = `cpucheck-${run}`
const id = (name) => `${prefix}-${name}`
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const quote = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`)
const insert = (table, row) =>
	`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.values(row).map(quote).join(',')});`
const now = new Date().toISOString()
const FRIENDS = 100

/** A session `sessionId` of `userId`'s: its token, and the statement that makes it. */
function session(sessionId, userId) {
	const token = `mra_${randomBytes(24).toString('hex')}`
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
/** A user with a session; answers its token. */
const statements = []
function user(name, extra = {}) {
	const { token, statement } = session(id(`session-${name}`), id(name))
	statements.push(
		insert('users', {
			id: id(name),
			username: id(name),
			email: `${id(name)}@cpucheck.invalid`,
			created: now,
			...extra,
		}),
		statement,
	)
	return token
}
/** A Core of `owner`'s, storing for others when `storage`; answers its key. */
function core(name, owner, storage = false) {
	const key = `amc_${randomBytes(24).toString('hex')}`
	const address = 'https://203.0.113.9:16662'
	statements.push(
		insert('cores', {
			id: id(name),
			owner_id: id(owner),
			name: id(name),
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
				core_id: id(name),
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
const password = (i) => `Cpu-check-${run}-${i}-correct-horse-battery`
const hashed = (plain) => {
	const salt = randomBytes(16).toString('hex')
	return `pbkdf2-sha256$100000$${salt}$${pbkdf2Sync(plain, salt, 100000, 32, 'sha256').toString('hex')}`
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
		insert('friends', { user_id: id('owner'), friend_id: id(`f${i}`), accepted: 1, created: now }),
	)
	return token
})
const many = (name, extra) => Array.from({ length: RUNS }, (_, i) => user(`${name}${i}`, extra))
const strangers = many('stranger')
const doomed = many('doomed')
many('target')
const twoFactor = many('two-factor')
const changing = many('password', { password_hash: hashed(password(0)) })
const leaving = Array.from({ length: RUNS }, (_, i) => core(`leaving${i}`, 'owner'))
Array.from({ length: RUNS }, (_, i) => core(`removed${i}`, 'owner'))
const notifications = Array.from({ length: 6 * RUNS }, (_, i) => {
	statements.push(
		insert('notifications', {
			id: id(`n${i}`),
			user_id: id('owner'),
			body: JSON.stringify({ type: 'two_factor_removed' }),
			created: now,
		}),
	)
	return id(`n${i}`)
})
const sessions = Array.from({ length: 2 * RUNS }, (_, i) => {
	const { token, statement } = session(id(`extra${i}`), id('owner'))
	statements.push(statement)
	return { id: id(`extra${i}`), token }
})

/**
 * Removes what this run made, and what an interrupted one left. Shares and avatars go through the
 * backend, which deletes their files, signed in with a session made for it.
 */
async function clean() {
	const [{ results: owners }] = await sql(
		`SELECT id, avatar_url IS NOT NULL AS avatar, (SELECT json_group_array(s.id) FROM shared_instances s WHERE s.owner_id = u.id) AS shares FROM users u WHERE id LIKE 'cpucheck-%' AND (avatar_url IS NOT NULL OR EXISTS (SELECT 1 FROM shared_instances s WHERE s.owner_id = u.id))`,
	)
	for (const { id: userId, avatar, shares } of owners) {
		const { token, statement } = session(`cpucheck-clean-${randomBytes(8).toString('hex')}`, userId)
		await sql(statement)
		for (const share of JSON.parse(shares)) await attempt('DeleteSharedInstance', { id: share }, token)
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

// ------------------------------------------------------------------------------------ the calls

/** A 1x1 PNG. */
const png = Uint8Array.from(
	Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		'base64',
	),
)
const icon = { background: { type: 'color', value: '#336699' }, symbol: 'cube' }
const content = {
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
/** A version's files, `count` of them, each its own object. */
const files = (count = FILES) =>
	Array.from({ length: count }, () => {
		const object = sha256(randomBytes(32))
		return {
			fileName: `mods/${object.slice(0, 16)}.jar`,
			fileType: 'mod',
			fileSize: SIZE,
			sha1: createHash('sha1').update(randomBytes(16)).digest('hex'),
			sha256: sha256(randomBytes(16)),
			object,
			objectSize: SIZE + 16,
		}
	})
const rootOf = (external) =>
	sha256(
		Buffer.concat(
			[...new Set(external.map((file) => file.object))].sort().map((o) => Buffer.from(o, 'hex')),
		),
	)
/** A push of `external` to share `share` as the App sends it: whole batches, then the rest last. */
function pushOf(share, external) {
	const versionHash = rootOf(external)
	const batches = []
	for (let i = 0; i < external.length; i += BATCH) batches.push(external.slice(i, i + BATCH))
	const last = batches.pop() ?? []
	return {
		versionHash,
		batches: batches.map((files, batch) => ({ id: share, versionHash, batch, files })),
		last: { id: share, content, versionHash, files: last, batches: batches.length },
	}
}
const ACCOUNT_PUSH = ['AddVersionFiles', 'CreateVersion']
/** Sends `push` whole, outside any window. */
async function sendPush([add, create], push, credential) {
	for (const batch of push.batches) await must(add, batch, credential)
	return must(create, push.last, credential)
}
const storage = (versions) => ({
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
function totp(secret) {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
	let bits = ''
	for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
	const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)))
	const counter = Buffer.alloc(8)
	counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
	const hash = createHmac('sha1', key).update(counter).digest()
	const offset = hash[hash.length - 1] & 15
	return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
/** Sign-in attempts are throttled per caller; the counters on dev go before each such window. */
const unthrottle = () => sql(`DELETE FROM auth_attempts WHERE key LIKE 'auth:%'`)

async function calls() {
	const each = (list) => (i) => list[i]

	// First calls on fresh isolates, before anything warmed them.
	const first = [
		['CheckHealth', undefined],
		['GetCurrentUser', undefined, owner],
		['ListFriends', undefined, owner],
		['ListSharedInstances', { includeJoined: true }, owner],
		['GetShareStorage', undefined, owner],
		['ListCores', undefined, owner],
		['ListUserNotifications', { id: id('owner') }, owner],
		['GetUsers', { ids: [id('f0')] }, owner],
		['ListFriendStatuses', undefined, owner],
		['GetPreferences', { id: id('owner') }, owner],
		['ReportState', { version: '0.1.0', address: 'https://203.0.113.9:16662', publicAddress: null, certFingerprint: 'f'.repeat(64) }, ownKey],
		['ReportStorage', storage([]), poolKey],
	]
	await measure('first calls after deploy', (entry) => attempt(...entry), each(first), first.length)

	await measure('CheckHealth', () => attempt('CheckHealth', undefined))
	await measure('GetCurrentUser', () => attempt('GetCurrentUser', undefined, owner))
	await measure('GetUsers (100)', () =>
		attempt('GetUsers', { ids: friends.map((_, i) => id(`f${i}`)) }, owner),
	)
	await measure('GetUser', () => attempt('GetUser', { id: id('f0') }, owner))
	await measure('SearchUsers', () => attempt('SearchUsers', { query: prefix }, owner))
	await measure(`ListFriends (${FRIENDS})`, () => attempt('ListFriends', undefined, owner))
	await measure('ListFriendStatuses', () => attempt('ListFriendStatuses', undefined, owner))
	await measure('AddFriend', (i) => attempt('AddFriend', { id: id(`stranger${i}`) }, owner))
	await measure('RemoveFriend', (i) => attempt('RemoveFriend', { id: id(`stranger${i}`) }, owner))
	await measure('BlockUser', (i) => attempt('BlockUser', { id: id(`stranger${i}`) }, owner))
	await measure('ListBlocks', () => attempt('ListBlocks', undefined, owner))
	await measure('UnblockUser', (i) => attempt('UnblockUser', { id: id(`stranger${i}`) }, owner))
	await measure('EditUser', (i) => attempt('EditUser', { id: id('owner'), bio: `cpu ${i}` }, owner))
	await measure('GetPreferences', () => attempt('GetPreferences', { id: id('owner') }, owner))
	await measure('EditPreferences', () =>
		attempt(
			'EditPreferences',
			{ id: id('owner'), appearance: {}, behavior: {}, localization: {}, layouts: {}, sidebars: {}, social: {} },
			owner,
		),
	)
	await measure('ChangeAvatar', () =>
		attempt('ChangeAvatar', { id: id('owner'), ext: 'png', image: png }, owner),
	)
	await measure('RemoveAvatar', () => attempt('RemoveAvatar', { id: id('owner') }, owner))

	await measure('ListUserNotifications', () =>
		attempt('ListUserNotifications', { id: id('owner') }, owner),
	)
	await measure('GetNotification', (i) => attempt('GetNotification', { id: notifications[i] }, owner))
	await measure('ReadNotification', (i) =>
		attempt('ReadNotification', { id: notifications[i] }, owner),
	)
	await measure('DeleteNotification', (i) =>
		attempt('DeleteNotification', { id: notifications[i] }, owner),
	)
	const batch = (n) => notifications.slice(n * RUNS, (n + 1) * RUNS)
	await measure('GetNotifications', () => attempt('GetNotifications', { ids: batch(1) }, owner))
	await measure('ReadNotifications', () => attempt('ReadNotifications', { ids: batch(2) }, owner))
	await measure('DeleteNotifications', () =>
		attempt('DeleteNotifications', { ids: batch(3) }, owner),
	)

	await measure('ListSessions', () => attempt('ListSessions', undefined, owner))
	await measure('DeleteSession', (i) => attempt('DeleteSession', { id: sessions[i].id }, owner))
	await measure('RefreshSession', (i) =>
		attempt('RefreshSession', undefined, sessions[RUNS + i].token),
	)
	await measure('StartTwoFactorSetup', (i) => attempt('StartTwoFactorSetup', undefined, twoFactor[i]))
	const setups = []
	await measure(
		'EnableTwoFactor',
		async ({ token, secret, flow }) => {
			const result = await attempt('EnableTwoFactor', { code: totp(secret), flow }, token)
			setups.push({ token, backup: result.value?.backupCodes?.[0] })
			return result
		},
		async (i) => ({ token: twoFactor[i], ...(await must('StartTwoFactorSetup', undefined, twoFactor[i])) }),
	)
	await measure('DisableTwoFactor', ({ token, backup }) =>
		attempt('DisableTwoFactor', { code: backup ?? '000000' }, token),
		each(setups),
	)
	await measure('ResendVerifyEmail', () => attempt('ResendVerifyEmail', undefined, owner))
	await measure('ChangeEmail', (i) =>
		attempt('ChangeEmail', { email: `${id(`changed${i}`)}@cpucheck.invalid` }, strangers[i]),
	)
	await measure('VerifyEmail', () => attempt('VerifyEmail', { flow: 'not-a-flow-0000000000' }))
	await unthrottle()
	await measure('ChangePassword (PBKDF2 twice)', (i) =>
		attempt('ChangePassword', { oldPassword: password(0), newPassword: password(i + 1) }, changing[i]),
	)
	await unthrottle()
	const newAccount = (i) => ({
		username: id(`new${i}`),
		password: password(i),
		email: `${id(`new${i}`)}@cpucheck.invalid`,
		accountConsent: true,
	})
	await measure('ValidateNewAccount', (i) => attempt('ValidateNewAccount', newAccount(i)))
	await unthrottle()
	await measure('CreateAccount', (i) => attempt('CreateAccount', newAccount(i)))
	await unthrottle()
	await measure('LogIn', (i) =>
		attempt('LogIn', { username: id(`password${i}`), password: password(i + 1) }),
	)
	await unthrottle()
	await measure('LogInTwoFactor', () =>
		attempt('LogInTwoFactor', { code: '000000', flow: 'not-a-flow-0000000000' }),
	)
	await unthrottle()
	await measure('RequestPasswordReset', (i) =>
		attempt('RequestPasswordReset', { username: id(`target${i}`) }),
	)
	await unthrottle()

	// Cores.
	await measure('ListCores', () => attempt('ListCores', undefined, owner))
	await measure('IssueTicket', () => attempt('IssueTicket', { id: id('own') }, owner))
	await measure('Introduce', () =>
		attempt(
			'Introduce',
			{ id: id('own'), dialer: { id: 'a'.repeat(64), candidates: ['203.0.113.10:4000'] } },
			owner,
		),
	)
	await measure('ReportState', () =>
		attempt(
			'ReportState',
			{ version: '0.1.0', address: 'https://203.0.113.9:16662', publicAddress: null, certFingerprint: 'f'.repeat(64) },
			ownKey,
		),
	)
	const signIn = (i) => ({
		key: `amc_${randomBytes(24).toString('hex')}`,
		payload: { coreId: id(`sign-in${i}`), name: id(`sign-in${i}`), address: 'https://203.0.113.11:16662', certFingerprint: null },
	})
	await measure('RequestSignInCode', ({ key, payload }) => attempt('RequestSignInCode', payload, key), signIn)
	const codes = []
	await measure('PollSignIn', ({ key }) => attempt('PollSignIn', undefined, key), async (i) => {
		const { key, payload } = signIn(i + RUNS)
		const { code } = await must('RequestSignInCode', payload, key)
		codes.push(code)
		return { key }
	})
	await measure('LookUpSignInCode', (i) => attempt('LookUpSignInCode', { code: codes[i] }, owner))
	await measure('ApproveSignInCode', (i) => attempt('ApproveSignInCode', { code: codes[i] }, owner))
	await measure('RemoveCore', (i) => attempt('RemoveCore', { id: id(`removed${i}`) }, owner))
	await measure('LeaveAccount', (i) => attempt('LeaveAccount', undefined, leaving[i]))

	// Shares, each of the owner's with a 4,096-file version, and a second one pushed in the window.
	const shares = []
	await measure('CreateSharedInstance', async (i) => {
		const result = await attempt('CreateSharedInstance', { name: `cpu ${i}` }, owner)
		shares.push(result.value?.id)
		return result
	})
	if (!shares.length) for (let i = 0; i < RUNS; i++) shares.push((await must('CreateSharedInstance', { name: `cpu ${i}` }, owner)).id)
	const share = shares[0]
	await measure('GetSharedInstance', () => attempt('GetSharedInstance', { id: share }, owner))
	await measure('UpdateSharedInstance', (i) =>
		attempt('UpdateSharedInstance', { id: shares[i], name: `cpu check ${i}` }, owner),
	)
	await measure('SetIcon', (i) => attempt('SetIcon', { id: shares[i], image: png }, owner))
	await measure('SetGeneratedIcon', (i) => attempt('SetGeneratedIcon', { id: shares[i], icon }, owner))
	await measure('RemoveIcon', (i) => attempt('RemoveIcon', { id: shares[i] }, owner))
	await measure('InviteInstanceUsers', (i) =>
		attempt('InviteInstanceUsers', { id: shares[i], userIds: [id('member'), id(`f${i}`)] }, owner),
	)
	await measure('AcceptPendingInvite', (i) => attempt('AcceptPendingInvite', { id: shares[i] }, member))
	await measure('DeclinePendingInvite', (i) =>
		attempt('DeclinePendingInvite', { id: shares[i] }, friends[i]),
	)
	await measure('ListInstanceUsers', () => attempt('ListInstanceUsers', { id: share }, owner))
	await measure('ListSharedInstances', () =>
		attempt('ListSharedInstances', { includeJoined: true }, owner),
	)
	const links = []
	await measure('CreateInvite', async () => {
		const result = await attempt('CreateInvite', { id: share, maxUses: 5 }, owner)
		links.push(result.value?.id)
		return result
	})
	await measure('ListInvites', () => attempt('ListInvites', { id: share }, owner))

	const confirm = (roots) =>
		must('ReportStorage', storage(roots.map((root) => ({ root, bytes: FILES * (SIZE + 16) }))), poolKey)
	const firsts = shares.map((share) => pushOf(share, files()))
	for (const push of firsts) await sendPush(ACCOUNT_PUSH, push, owner)
	await confirm(firsts.map((push) => push.versionHash))
	// Each share's second version, a push of every file: its first batch, its other batches outside
	// any window, then its last request, which joins them.
	const seconds = shares.map((share) => pushOf(share, files()))
	await measure(
		`AddVersionFiles (${BATCH} files)`,
		(push) => attempt('AddVersionFiles', push.batches[0], owner),
		each(seconds),
	)
	for (const push of seconds)
		for (const batch of push.batches.slice(1)) await must('AddVersionFiles', batch, owner)
	await measure(
		`CreateVersion (last of ${FILES} files)`,
		(push) => attempt('CreateVersion', push.last, owner),
		each(seconds),
	)
	const roots = [...firsts, ...seconds].map((push) => push.versionHash)
	await confirm(roots)
	const held = roots.map((root) => ({ root, bytes: FILES * (SIZE + 16) }))
	await measure(`ReportStorage (${held.length} versions)`, () =>
		attempt('ReportStorage', storage(held), poolKey),
	)
	await measure(`GetLatestVersion (${FILES} files)`, (i) =>
		attempt('GetLatestVersion', { id: shares[i] }, owner),
	)
	await measure(`GetVersion (${FILES} files, member)`, (i) =>
		attempt('GetVersion', { id: shares[i], version: 2 }, member),
	)
	await measure(`GetInvite (${FILES} files)`, (i) =>
		attempt('GetInvite', { id: links[i] ?? 'none', version: true }),
	)
	await measure('AcceptInvite', (i) =>
		attempt('AcceptInvite', { id: share, inviteId: links[i % links.length] ?? 'none' }, strangers[i]),
	)
	await measure('DeleteInvite', (i) =>
		attempt('DeleteInvite', { id: share, inviteId: links[i] ?? 'none' }, owner),
	)
	await measure('ReportVersion', (i) =>
		attempt('ReportVersion', { id: shares[i], version: 2, coreId: id('pool'), kind: 'content' }, member),
	)
	await measure(
		`CreateVersion (${BATCH} files, one request)`,
		(push) => attempt('CreateVersion', push.last, owner),
		(i) => pushOf(shares[i], files(BATCH)),
	)
	await measure('DeleteVersion', (i) => attempt('DeleteVersion', { id: shares[i], version: 1 }, owner))
	await measure('GetShareStorage', () => attempt('GetShareStorage', undefined, owner))
	await measure('RemoveInstanceUsers', (i) =>
		attempt('RemoveInstanceUsers', { id: shares[i], userIds: [id('member')] }, owner),
	)

	// Moderation.
	await measure('GetBlacklistStatus', (i) =>
		attempt('GetBlacklistStatus', { userId: id(`target${i}`) }, owner),
	)
	await measure('BlacklistUsers', (i) => attempt('BlacklistUsers', { userIds: [id(`target${i}`)] }, admin))
	await measure('UnblacklistUsers', (i) =>
		attempt('UnblacklistUsers', { userIds: [id(`target${i}`)] }, admin),
	)
	await measure('DeleteModeratedFile', (i) =>
		attempt('DeleteModeratedFile', { id: shares[i], version: 2, file: 'mods/none.jar' }, admin),
	)
	await measure('LockUser', (i) => attempt('LockUser', { id: id(`target${i}`), reason: 'cpu check' }, admin))
	await measure('UnlockUser', (i) => attempt('UnlockUser', { id: id(`target${i}`) }, admin))
	await measure('RevokeUserSessions', (i) => attempt('RevokeUserSessions', { id: id(`target${i}`) }, admin))
	await measure('ForcePasswordReset', (i) => attempt('ForcePasswordReset', { id: id(`target${i}`) }, admin))
	await measure('ResetUserTwoFactor', (i) => attempt('ResetUserTwoFactor', { id: id(`target${i}`) }, admin))

	// A Core's servers and their shares.
	const servers = []
	await measure('CreateServerShare', async (i) => {
		const result = await attempt('CreateServerShare', { name: `server ${i}`, serverId: `srv${i}` }, ownKey)
		servers.push(result.value?.id)
		return result
	})
	await measure('RenameServerShare', (i) =>
		attempt('RenameServerShare', { id: servers[i], name: `renamed ${i}` }, ownKey),
	)
	await measure('SetServerShareIcon', (i) =>
		attempt('SetServerShareIcon', { id: servers[i], image: png }, ownKey),
	)
	await measure('SetServerShareGeneratedIcon', (i) =>
		attempt('SetServerShareGeneratedIcon', { id: servers[i], icon }, ownKey),
	)
	await measure('RemoveServerShareIcon', (i) => attempt('RemoveServerShareIcon', { id: servers[i] }, ownKey))
	const serverPushes = servers.map((server) => pushOf(server, files()))
	await measure(
		`AddServerShareVersionFiles (${BATCH} files)`,
		(push) => attempt('AddServerShareVersionFiles', push.batches[0], ownKey),
		each(serverPushes),
	)
	for (const push of serverPushes)
		for (const batch of push.batches.slice(1))
			await must('AddServerShareVersionFiles', batch, ownKey)
	await measure(
		`CreateServerShareVersion (last of ${FILES} files)`,
		(push) => attempt('CreateServerShareVersion', push.last, ownKey),
		each(serverPushes),
	)
	await measure(`GetLatestShareVersion (${FILES} files)`, (i) =>
		attempt('GetLatestShareVersion', { id: servers[i] }, ownKey),
	)
	await measure(`GetShareVersion (${FILES} files)`, (i) =>
		attempt('GetShareVersion', { id: servers[i], version: 1 }, ownKey),
	)
	const ref = (i) => ({ coreId: id('own'), serverId: `srv${i}` })
	const followed = (i) => ({ instanceId: servers[i] ?? 'none', name: `server ${i}`, port: 25565, outside: null })
	await measure('InvitePlayers', (i) =>
		attempt('InvitePlayers', { ...ref(i), ...followed(i), userIds: [id(`f${i}`)] }, owner),
	)
	await measure('ListPlayers', (i) => attempt('ListPlayers', ref(i), owner))
	const playerLinks = []
	await measure('CreatePlayerLink', async (i) => {
		const result = await attempt('CreatePlayerLink', { ...ref(i), ...followed(i), maxUses: 5 }, owner)
		playerLinks.push(result.value?.id)
		return result
	})
	await measure('ListPlayerLinks', (i) => attempt('ListPlayerLinks', ref(i), owner))
	await measure('DeletePlayerLink', (i) =>
		attempt('DeletePlayerLink', { ...ref(i), inviteId: playerLinks[i] ?? 'none' }, owner),
	)
	await measure('RemovePlayers', (i) => attempt('RemovePlayers', { ...ref(i), userIds: [id(`f${i}`)] }, owner))
	await measure('ForgetPlayers', (i) =>
		attempt('ForgetPlayers', { serverId: `srv${i}`, shareId: null }, ownKey),
	)
	await measure('DeleteServerShare', (i) => attempt('DeleteServerShare', { id: servers[i] }, ownKey))

	// Last, as they end what the windows above used.
	await measure('DeleteSharedInstance', (i) => attempt('DeleteSharedInstance', { id: shares[i] }, owner))
	await measure('DeleteUser', (i) => attempt('DeleteUser', { id: id(`doomed${i}`) }, doomed[i]))
}

// ------------------------------------------------------------------------------------------- run

if (!options['no-deploy']) {
	console.log('Deploying the dev stage')
	// Alchemy takes credentials from the environment before its own profile.
	execFileSync('pnpm', ['run', 'deploy:dev', '--yes'], {
		cwd: backend,
		shell: true,
		stdio: 'inherit',
		env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account },
	})
	// A deploy with no changes keeps the warm isolates. A new secret is a new version, so the first
	// calls below meet fresh ones. Alchemy leaves secrets it did not set alone.
	execFileSync('npx', ['wrangler', 'secret', 'put', 'CPU_CHECK_RUN', '--name', WORKER], {
		cwd: backend,
		shell: true,
		input: run,
		stdio: ['pipe', 'ignore', 'inherit'],
	})
}
await sql(statements.join('\n'))
try {
	console.log(`Calling ${url}, ${RUNS} calls a window:`)
	await calls()
	console.log('\nWaiting for the analytics')
	const results = await readWindows()
	const ms = (us) => (us === undefined ? '-' : (us / 1000).toFixed(1))
	const rows = results.map(({ name, sent, outcomes, seen }) => ({
		name,
		sent,
		seen: seen?.sum.requests ?? 0,
		p50: seen?.quantiles.cpuTimeP50,
		p99: seen?.quantiles.cpuTimeP99,
		max: seen?.max.cpuTime,
		outcomes: [...outcomes].map(([outcome, count]) => `${outcome} ${count}`).join(', '),
	}))
	console.log(
		`\n${'call'.padEnd(40)} ${'sent'.padStart(4)} ${'seen'.padStart(4)} ${'p50'.padStart(6)} ${'p99'.padStart(6)} ${'max'.padStart(6)}  answers`,
	)
	for (const row of rows)
		console.log(
			`${row.name.padEnd(40)} ${String(row.sent).padStart(4)} ${String(row.seen).padStart(4)} ${ms(row.p50).padStart(6)} ${ms(row.p99).padStart(6)} ${ms(row.max).padStart(6)}  ${row.outcomes}${(row.p99 ?? 0) > BUDGET_US ? '  OVER' : ''}`,
		)
	console.log(
		`CPU in ms, from the Workers analytics of each window. ${requests} requests in ${Math.round((Date.now() - began) / 60_000)} minutes.`,
	)
	const over = rows.filter((row) => (row.p99 ?? 0) > BUDGET_US)
	if (over.length) {
		console.error(`${over.length} calls are over ${BUDGET_US / 1000} ms at p99.`)
		process.exitCode = 1
	}
} finally {
	await clean()
}
