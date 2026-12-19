import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { client } from './client.mjs'

// Proves real password accounts on the running local backend, over RPC and the friends socket.

const root = NodeURL.fileURLToPath(new URL('../../../', import.meta.url))
const statePath = NodePath.join(root, '.data/backend-proof/accounts.json')
const base = process.argv[2] ?? process.env.BACKEND_PROOF_URL
NodeAssert.ok(
	base && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname),
	'Pass the running local backend URL',
)

/** Makes one call: `call(tag, payload, token)`. Rejects with the contract error (`{ _tag }`). */
const caller = client.caller(fetch, new URL('/rpc', base).href)
const call = (tag, payload, token) => caller(tag, payload, { token })
const refused = (promise, _tag, message) => NodeAssert.rejects(promise, { _tag }, message)

await call('CheckHealth', undefined)

let accounts
try {
	accounts = JSON.parse(await NodeFSP.readFile(statePath, 'utf8'))
} catch (error) {
	if (error.code !== 'ENOENT') throw error
	const suffix = NodeCrypto.randomBytes(5).toString('hex')
	accounts = ['owner', 'recipient', 'stranger'].map((role) => ({
		username: `proof_${role}_${suffix}`,
		email: `${role}.${suffix}@example.test`,
		password: NodeCrypto.randomBytes(24).toString('base64url'),
	}))
	for (const account of accounts) {
		const session = await call('CreateAccount', { ...account, accountConsent: true })
		account.id = session.userId
	}
	await NodeFSP.mkdir(NodePath.dirname(statePath), { recursive: true })
	await NodeFSP.writeFile(statePath, JSON.stringify(accounts, null, 2))
}

/** Signs in with a password, which must not need a second factor. */
const logIn = async (username, password) => {
	const answer = await call('LogIn', { username, password })
	NodeAssert.equal(answer._tag, 'SignedIn')
	return answer.session
}

for (const account of accounts) {
	const session = await logIn(account.email, account.password)
	NodeAssert.equal(session.userId, account.id, 'Password login retained persistent account ID')
	account.token = session.session
}
const [owner, recipient, stranger] = accounts
await refused(
	call('LogIn', { username: owner.email, password: 'incorrect-password' }),
	'InvalidCredentials',
)
await refused(call('GetCurrentUser', undefined), 'InvalidCredentials')
NodeAssert.equal((await call('GetCurrentUser', undefined, owner.token)).id, owner.id)
NodeAssert.equal((await call('GetCurrentUser', undefined, recipient.token)).id, recipient.id)
NodeAssert.equal((await call('GetUser', { id: owner.id }, recipient.token)).email, null)
await refused(call('EditUser', { id: owner.id, bio: 'forbidden' }, recipient.token), 'Forbidden')
console.log('PASS persistent password accounts, isolation, profile permissions')

await call('RemoveFriend', { id: recipient.id }, owner.token)
await refused(call('AddFriend', { id: owner.id }, owner.token), 'Forbidden')
await call('AddFriend', { id: recipient.id }, owner.token)
await refused(call('AddFriend', { id: recipient.id }, owner.token), 'Conflict')
const pending = await call('ListFriends', undefined, recipient.token)
NodeAssert.ok(
	pending.some(
		(friend) => friend.id === recipient.id && friend.friendId === owner.id && !friend.accepted,
	),
)
await call('AddFriend', { id: owner.id }, recipient.token)
NodeAssert.ok(
	(await call('ListFriends', undefined, owner.token)).some(
		(friend) => friend.id === recipient.id && friend.accepted,
	),
)
NodeAssert.deepEqual(await call('ListFriends', undefined, stranger.token), [])
await call('BlockUser', { id: owner.id }, recipient.token)
NodeAssert.deepEqual(await call('ListFriends', undefined, owner.token), [])
await refused(call('AddFriend', { id: recipient.id }, owner.token), 'Forbidden')
await call('UnblockUser', { id: owner.id }, recipient.token)
await call('AddFriend', { id: recipient.id }, owner.token)
await call('AddFriend', { id: owner.id }, recipient.token)
console.log('PASS friend invitation, acceptance, removal by blocking, unblock')

const oldToken = owner.token
const rotations = await Promise.allSettled([
	call('RefreshSession', undefined, oldToken),
	call('RefreshSession', undefined, oldToken),
])
NodeAssert.deepEqual(
	rotations.map((rotation) => rotation.value?.userId ?? rotation.reason?._tag).sort(),
	['InvalidCredentials', owner.id].sort(),
	'Only one concurrent rotation succeeds',
)
owner.token = rotations.find((rotation) => rotation.status === 'fulfilled').value.session
await refused(call('GetCurrentUser', undefined, oldToken), 'InvalidCredentials')
const sessions = await call('ListSessions', undefined, owner.token)
NodeAssert.equal(sessions.filter((session) => session.current).length, 1)
NodeAssert.ok(
	sessions.every((session) => !('session' in session)),
	'Session list must not expose secrets',
)
const extra = await logIn(owner.username, owner.password)
// Another account's session is not theirs to revoke: nothing happens.
await call('DeleteSession', { id: extra.id }, recipient.token)
await call('GetCurrentUser', undefined, extra.session)
await call('DeleteSession', { id: extra.id }, owner.token)
await refused(call('GetCurrentUser', undefined, extra.session), 'InvalidCredentials')
console.log('PASS atomic session refresh, replay rejection, authorized session revocation')

async function connect(token) {
	const url = new URL('/_internal/launcher_socket', base)
	url.protocol = 'ws:'
	url.searchParams.set('code', token)
	const socket = new WebSocket(url)
	const messages = []
	const waiting = new Set()
	socket.addEventListener('message', (event) => {
		messages.push(JSON.parse(event.data))
		for (const check of waiting) check()
	})
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true })
		socket.addEventListener('error', () => reject(new Error('Friends socket failed to open')), {
			once: true,
		})
	})
	return {
		socket,
		receive(predicate) {
			return new Promise((resolve) => {
				const check = () => {
					const index = messages.findIndex(predicate)
					if (index < 0) return
					waiting.delete(check)
					resolve(messages.splice(index, 1)[0])
				}
				waiting.add(check)
				check()
			})
		},
	}
}
const ownerSocket = await connect(owner.token)
const recipientSocket = await connect(recipient.token)
try {
	const sync = await recipientSocket.receive((message) => message._tag === 'FriendStatuses')
	NodeAssert.ok(sync.statuses.some((status) => status.userId === owner.id))
	ownerSocket.socket.send(
		JSON.stringify({ _tag: 'StatusUpdate', profileName: 'Account proof instance' }),
	)
	await recipientSocket.receive(
		(message) =>
			message._tag === 'StatusUpdate' && message.status.profileName === 'Account proof instance',
	)
	ownerSocket.socket.close()
	await recipientSocket.receive(
		(message) => message._tag === 'UserOffline' && message.id === owner.id,
	)
	console.log('PASS native friends WebSocket initial sync, presence, disconnect')
} finally {
	ownerSocket.socket.close()
	recipientSocket.socket.close()
}

const setup = await call('StartTwoFactorSetup', undefined, owner.token)
let accumulator = 0,
	bits = 0
const decoded = []
for (const char of setup.secret) {
	accumulator = (accumulator << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char)
	bits += 5
	if (bits >= 8) {
		bits -= 8
		decoded.push((accumulator >> bits) & 255)
	}
}
const counter = Buffer.alloc(8)
// oxlint-disable-next-line eslint/no-restricted-properties -- a TOTP code is minted from the clock.
counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
const hmac = NodeCrypto.createHmac('sha1', Buffer.from(decoded)).update(counter).digest()
const code = String((hmac.readUInt32BE(hmac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
const { backupCodes: backup } = await call(
	'EnableTwoFactor',
	{ flow: setup.flow, code },
	owner.token,
)
try {
	const login = await call('LogIn', { username: owner.username, password: owner.password })
	NodeAssert.equal(login._tag, 'TwoFactorChallenge')
	const session = await call('LogInTwoFactor', { flow: login.flow, code: backup[0] })
	NodeAssert.equal(session.userId, owner.id)
	await refused(call('LogInTwoFactor', { flow: login.flow, code: backup[0] }), 'InvalidCredentials')
	await refused(call('ListUserNotifications', { id: owner.id }, recipient.token), 'Forbidden')
	const notifications = await call('ListUserNotifications', { id: owner.id }, owner.token)
	NodeAssert.ok(
		notifications.some((notification) => notification.body.type === 'two_factor_enabled'),
	)
	console.log('PASS TOTP enrollment, backup login, one-use auth flow, private notifications')
} finally {
	await call('DisableTwoFactor', { code: backup[1] }, owner.token)
}
console.log(
	'Account proof passed. Rerun after backend restart to verify the same database accounts persist.',
)
