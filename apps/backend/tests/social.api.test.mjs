import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeTest from 'node:test'
import * as NodeUtil from 'node:util'

import { startBackend } from './worker.mjs'

NodeTest.test(
	'friend refusals keep labrinth text, avatars live in R2 under immutable URLs',
	async () => {
		const backend = await startBackend('social-contract')
		try {
			await backend.account('alice')
			await backend.account('bob')
			const as = (user) => ({ token: `mra_${user}` })
			const { call } = backend
			const refusal = (id, user) =>
				call('AddFriend', { id }, as(user)).then(
					() => NodeAssert.fail('the request was accepted'),
					({ _tag, message }) => ({ _tag, message }),
				)

			// Labrinth's descriptions, which upstream's pages expect.
			NodeAssert.deepEqual(await refusal('alice', 'alice'), {
				_tag: 'Forbidden',
				message: 'You cannot add yourself as a friend!',
			})
			await call('AddFriend', { id: 'bob' }, as('alice'))
			NodeAssert.deepEqual(await refusal('bob', 'alice'), {
				_tag: 'Conflict',
				message: 'You cannot accept your own friend request!',
			})
			await call('AddFriend', { id: 'alice' }, as('bob'))
			NodeAssert.deepEqual(await refusal('alice', 'bob'), {
				_tag: 'Conflict',
				message: 'You are already friends with this user!',
			})

			// A name search matches a prefix, and `_` in it is a character, not LIKE's wildcard.
			const named = async (query) =>
				(await call('SearchUsers', { query }, as('bob'))).map((user) => user.username)
			NodeAssert.deepEqual(await named('al'), ['alice'])
			NodeAssert.deepEqual(await named('a_'), [])

			// An avatar is an R2 object under a URL that changes with every upload, so it caches forever.
			const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
			const avatarUrl = async (user = 'alice') =>
				(await call('GetUser', { id: user }, as('alice'))).avatarUrl
			const stored = async () =>
				(await backend.files.list({ prefix: 'avatars/' })).objects.map((object) => object.key)
			await call('ChangeAvatar', { id: 'alice', ext: 'png', image: png }, as('alice'))
			await NodeAssert.rejects(
				call('ChangeAvatar', { id: 'alice', ext: 'gif', image: png }, as('alice')),
				{ _tag: 'InvalidInput' },
			)
			await NodeAssert.rejects(
				call('ChangeAvatar', { id: 'bob', ext: 'png', image: png }, as('alice')),
				{
					_tag: 'Forbidden',
				},
			)
			const first = await avatarUrl()
			const avatar = await backend.fetch(first)
			NodeAssert.equal(avatar.headers.get('content-type'), 'image/png')
			NodeAssert.equal(avatar.headers.get('cache-control'), 'public, max-age=31536000, immutable')
			NodeAssert.deepEqual(new Uint8Array(await avatar.arrayBuffer()), png)
			// A new upload replaces the object; removing the avatar and deleting the account drop it.
			await call('ChangeAvatar', { id: 'alice', ext: 'png', image: png }, as('alice'))
			const second = await avatarUrl()
			NodeAssert.notEqual(second, first)
			NodeAssert.equal((await backend.fetch(first)).status, 404)
			NodeAssert.deepEqual(await stored(), [`avatars/alice/${second.split('/').pop()}`])
			await call('RemoveAvatar', { id: 'alice' }, as('alice'))
			NodeAssert.equal(await avatarUrl(), null)
			NodeAssert.deepEqual(await stored(), [])
			await call('ChangeAvatar', { id: 'bob', ext: 'png', image: png }, as('bob'))
			NodeAssert.equal((await stored()).length, 1)
			await call('DeleteUser', { id: 'bob' }, as('bob'))
			NodeAssert.deepEqual(await stored(), [])

			// The App reaches the main socket under labrinth's internal prefix.
			const plain = await backend.fetch('http://localhost/_internal/launcher_socket')
			NodeAssert.equal(plain.status, 426)
		} finally {
			await backend.dispose()
		}
	},
)

/** Opens `user`'s main socket; `next` waits for the next message that `match` accepts. */
async function connect(backend, user, query = '') {
	const response = await backend.fetch(`http://localhost/_internal/launcher_socket${query}`, {
		headers: { upgrade: 'websocket', authorization: `Bearer mra_${user}` },
	})
	const socket = response.webSocket
	NodeAssert.ok(socket, `${user}'s socket did not open`)
	const queue = []
	const waiting = []
	socket.addEventListener('message', ({ data }) => {
		queue.push(JSON.parse(data))
		for (const wait of waiting.splice(0)) wait()
	})
	socket.accept()
	return {
		socket,
		/** Whether a message that `match` accepts came and was not taken. */
		heard: (match) => queue.some(match),
		async next(match) {
			for (;;) {
				const index = queue.findIndex(match)
				if (index >= 0) return queue.splice(index, 1)[0]
				await new Promise((resolve) => waiting.push(resolve))
			}
		},
	}
}

NodeTest.test('an open socket keeps its session, and closes once that was ended', async () => {
	const backend = await startBackend('socket-session')
	try {
		await backend.account('steve')
		await backend.db.batch([
			...['ended', 'other'].map((name) =>
				backend.db
					.prepare(
						"INSERT INTO sessions SELECT ?1, ?2, user_id, created, last_login, expires, user_agent, ip, minecraft_id FROM sessions WHERE id = 'steve'",
					)
					.bind(name, NodeCrypto.createHash('sha256').update(`mra_${name}`).digest('hex')),
			),
			backend.db.prepare(
				"UPDATE sessions SET expires = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '1 hour')",
			),
			// Connecting moves a session's end too. A database that takes no writes keeps it from that.
			backend.db.prepare(
				"CREATE TRIGGER no_writes BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'full'); END",
			),
		])
		const kept = await connect(backend, 'steve')
		const ended = await connect(backend, 'ended')
		const closed = new Promise((resolve) =>
			ended.socket.addEventListener('close', ({ code }) => resolve(code)),
		)
		await backend.db.batch([
			backend.db.prepare("DELETE FROM sessions WHERE id = 'ended'"),
			backend.db.prepare('DROP TRIGGER no_writes'),
		])
		// Another App connecting has them look again.
		await connect(backend, 'other')
		NodeAssert.equal(await closed, 4001)
		NodeAssert.equal(kept.socket.readyState, WebSocket.OPEN)
		const left = await backend.db
			.prepare("SELECT julianday(expires) - julianday() AS days FROM sessions WHERE id = 'steve'")
			.first('days')
		NodeAssert.equal(Math.round(left), 60)
	} finally {
		await backend.dispose()
	}
})

NodeTest.test(
	'presence reaches the friends online, both ways, after each learns the other is',
	async () => {
		const backend = await startBackend('presence')
		try {
			for (const user of ['alice', 'bob']) await backend.account(user)
			await backend.db
				.prepare(
					"INSERT INTO friends (user_id,friend_id,accepted,created) VALUES ('alice','bob',1,'2026-01-01')",
				)
				.run()
			const online = async () =>
				(
					await backend.db.prepare('SELECT user_id FROM online_accounts ORDER BY user_id').all()
				).results.map((row) => row.user_id)
			// A deploy drops sockets without closing them, so Bob is still listed. Alice learns he is not
			// online by asking, which also takes him off.
			await backend.db.prepare("INSERT INTO online_accounts (user_id) VALUES ('bob')").run()
			const alice = await connect(backend, 'alice')
			const alone = await alice.next((message) => message._tag === 'FriendStatuses')
			NodeAssert.deepEqual(alone.statuses, [])
			NodeAssert.deepEqual(await online(), ['alice'])
			// Bob learns Alice is online from her answer; Alice learns of Bob from his message.
			const bob = await connect(backend, 'bob')
			const synced = await bob.next((message) => message._tag === 'FriendStatuses')
			NodeAssert.deepEqual(
				synced.statuses.map((status) => status.userId),
				['alice'],
			)
			await alice.next(
				(message) => message._tag === 'StatusUpdate' && message.status.userId === 'bob',
			)
			const playing = (user) => (message) =>
				message._tag === 'StatusUpdate' &&
				message.status.userId === user &&
				message.status.profileName === 'Survival'
			alice.socket.send(JSON.stringify({ _tag: 'StatusUpdate', profileName: 'Survival' }))
			await bob.next(playing('alice'))
			bob.socket.send(JSON.stringify({ _tag: 'StatusUpdate', profileName: 'Survival' }))
			await alice.next(playing('bob'))
			// Back within seconds, Bob never left: Alice only hears what he plays now.
			const offline = (message) => message._tag === 'UserOffline' && message.id === 'bob'
			bob.socket.close()
			const back = await connect(backend, 'bob', '?playing=Sky%20Block')
			await alice.next(
				({ status }) => status?.userId === 'bob' && status.profileName === 'Sky Block',
			)
			NodeAssert.equal(alice.heard(offline), false)
			back.socket.close()
			await alice.next(offline)
			NodeAssert.deepEqual(await online(), ['alice'])
			alice.socket.close()
		} finally {
			await backend.dispose()
		}
	},
)

NodeTest.test(
	'an account that hides its activity looks offline to its friends and still sees theirs',
	async () => {
		const backend = await startBackend('activity-privacy')
		try {
			for (const user of ['alice', 'bob']) await backend.account(user)
			await backend.db
				.prepare(
					"INSERT INTO friends (user_id,friend_id,accepted,created) VALUES ('alice','bob',1,'2026-01-01')",
				)
				.run()
			const show = (activityPrivacy) =>
				backend.call(
					'EditPreferences',
					{ id: 'alice', social: { activityPrivacy } },
					{ token: 'mra_alice' },
				)
			const status = (user, profileName) => (message) =>
				message._tag === 'StatusUpdate' &&
				message.status.userId === user &&
				message.status.profileName === profileName
			await show('none')
			const alice = await connect(backend, 'alice')
			const bob = await connect(backend, 'bob')
			const synced = await bob.next((message) => message._tag === 'FriendStatuses')
			NodeAssert.deepEqual(synced.statuses, [])
			await alice.next(status('bob', null))

			// Showing it again tells her friends at once, and hiding it takes her offline for them.
			alice.socket.send(JSON.stringify({ _tag: 'StatusUpdate', profileName: 'Survival' }))
			await show('friends')
			await bob.next(status('alice', 'Survival'))
			await show('none')
			await bob.next((message) => message._tag === 'UserOffline' && message.id === 'alice')
			bob.socket.send(JSON.stringify({ _tag: 'StatusUpdate', profileName: 'Skyblock' }))
			await alice.next(status('bob', 'Skyblock'))
			alice.socket.close()
			bob.socket.close()
		} finally {
			await backend.dispose()
		}
	},
)

NodeTest.test(
	'each friends change reaches the other side and every installation of the account that made it',
	async () => {
		const backend = await startBackend('friend-changes')
		try {
			for (const user of ['alice', 'bob']) await backend.account(user)
			const as = (user) => ({ token: `mra_${user}` })
			const { call } = backend
			const alice = await connect(backend, 'alice')
			const bob = await connect(backend, 'bob')
			const from = (tag, user) => (message) => message._tag === tag && message.from === user
			const listed = (match) => (message) =>
				message._tag === 'AccountChanged' && !message.account.user && match(message.account)
			const friends = (expected) =>
				listed((account) =>
					NodeUtil.isDeepStrictEqual(
						account.friends?.map(({ user, accepted, sent }) => [user.username, accepted, sent]),
						expected,
					),
				)
			const blocks = (count) => listed((account) => account.blocked?.length === count)

			await call('AddFriend', { id: 'bob' }, as('alice'))
			await Promise.all([
				alice.next(friends([['bob', false, true]])),
				bob.next(from('FriendRequest', 'alice')),
				bob.next(friends([['alice', false, false]])),
			])

			await call('AddFriend', { id: 'alice' }, as('bob'))
			await Promise.all([
				alice.next(from('FriendRequest', 'bob')),
				alice.next(friends([['bob', true, true]])),
				bob.next(friends([['alice', true, false]])),
			])

			await call('RemoveFriend', { id: 'bob' }, as('alice'))
			await Promise.all([
				alice.next(friends([])),
				bob.next(from('FriendRequestRejected', 'alice')),
				bob.next(friends([])),
			])

			await call('BlockUser', { id: 'bob' }, as('alice'))
			await alice.next(blocks(1))
			await call('UnblockUser', { id: 'bob' }, as('alice'))
			await alice.next(blocks(0))
			alice.socket.close()
			bob.socket.close()
		} finally {
			await backend.dispose()
		}
	},
)

NodeTest.test('an App that missed a message gets the whole account when it asks', async () => {
	const backend = await startBackend('refresh')
	try {
		await backend.account('alice')
		const alice = await connect(backend, 'alice')
		const named = (name) => (message) => message.account?.user?.displayName === name
		await alice.next(named(null))
		// Nobody is told of this change.
		await backend.db.prepare("UPDATE users SET display_name = 'Missed' WHERE id = 'alice'").run()
		alice.socket.send(JSON.stringify({ _tag: 'Refresh' }))
		await alice.next(named('Missed'))
		alice.socket.close()
	} finally {
		await backend.dispose()
	}
})

NodeTest.test('preferences keep only what the account chose', async () => {
	const backend = await startBackend('social-preferences')
	try {
		await backend.account('alice')
		const alice = { token: 'mra_alice' }
		const { call } = backend
		const chosen = async () => (await call('GetAccount', undefined, alice)).preferences
		NodeAssert.deepEqual(await chosen(), {})

		const full = await call(
			'EditPreferences',
			{ id: 'alice', behavior: { showJumpIn: false } },
			alice,
		)
		NodeAssert.equal(full.behavior.showJumpIn, false)
		NodeAssert.equal(full.localization.locale, 'en-US')
		await call('EditPreferences', { id: 'alice', behavior: { showPlayTime: false } }, alice)

		// A device can tell the language the account never chose from a chosen one.
		NodeAssert.deepEqual(await chosen(), {
			behavior: { showJumpIn: false, showPlayTime: false },
		})
		NodeAssert.equal(
			(await call('GetPreferences', { id: 'alice' }, alice)).localization.locale,
			'en-US',
		)
	} finally {
		await backend.dispose()
	}
})
