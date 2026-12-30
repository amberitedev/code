import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeTest from 'node:test'

import { fakeMojang, minecraftId } from './mojang.mjs'
import { startBackend } from './worker.mjs'

const player = (name) => ({ id: minecraftId(name), name })
const refused = (promise, _tag) => NodeAssert.rejects(promise, { _tag })

/** Runs `test` with a backend, a Mojang it trusts, and `signIn`, which resolves with a caller. */
const withBackend = async (name, test) => {
	const mojang = fakeMojang()
	const backend = await startBackend(name, { TEST_MOJANG_KEY: mojang.key })
	const { call } = backend
	const signIn = async (account, options) => {
		const { session, created } = await call('SignInWithMinecraft', {
			proof: mojang.prove(account, options),
		})
		const as = { token: session.session }
		return { id: session.userId, created, as, call: (tag, payload) => call(tag, payload, as) }
	}
	try {
		await test({ backend, mojang, call, signIn })
	} finally {
		await backend.dispose()
	}
}

NodeTest.test('only a fresh proof Mojang signed for that account signs in', () =>
	withBackend('minecraft-proof', async ({ backend, mojang, call }) => {
		const steve = player('Steve')
		const alex = player('Alex')
		const minute = 60_000
		const forged = {
			"someone else's certificate": { certified: alex.id },
			"someone else's name": { profileId: alex.id },
			'made for another backend': { origin: 'https://elsewhere.example' },
			'an old message': { signed: -6 * minute },
			'a message from the future': { signed: 5 * minute },
			'an expired certificate': { expires: -1 },
			'an old name': { named: -25 * 60 * minute },
		}
		for (const [what, options] of Object.entries(forged))
			await NodeAssert.rejects(
				call('SignInWithMinecraft', { proof: mojang.prove(steve, options) }),
				{ _tag: 'ProofRefused' },
				what,
			)
		// Signed by someone other than Mojang.
		await refused(call('SignInWithMinecraft', { proof: fakeMojang().prove(steve) }), 'ProofRefused')
		const proof = mojang.prove(steve)
		await refused(
			call('SignInWithMinecraft', { proof: { ...proof, signedAt: proof.signedAt - 1 } }),
			'ProofRefused',
		)
		NodeAssert.equal((await backend.db.prepare('SELECT 1 FROM users').all()).results.length, 0)
		NodeAssert.equal((await call('SignInWithMinecraft', { proof })).created, true)
	}),
)

NodeTest.test('without a test key only Mojang itself is trusted', async () => {
	const backend = await startBackend('minecraft-mojang')
	try {
		await refused(
			backend.call('SignInWithMinecraft', { proof: fakeMojang().prove(player('Steve')) }),
			'ProofRefused',
		)
	} finally {
		await backend.dispose()
	}
})

NodeTest.test('the first sign-in makes the account, and any linked account signs in to it', () =>
	withBackend('minecraft-accounts', async ({ backend, mojang, call, signIn }) => {
		// Two first sign-ins at once make one account.
		const [first, second] = await Promise.all([signIn(player('Steve')), signIn(player('Steve'))])
		NodeAssert.equal(first.id, second.id)
		NodeAssert.deepEqual([first.created, second.created].sort(), [false, true])
		const steve = first
		NodeAssert.equal((await steve.call('GetCurrentUser')).username, 'Steve')

		const herobrine = await signIn(player('Herobrine'))
		const link = (caller, ...names) =>
			caller.call('LinkMinecraftAccounts', {
				proofs: names.map((name) => mojang.prove(player(name))),
			})
		// Someone else's stays theirs, and does not stop the rest.
		NodeAssert.deepEqual(await link(steve, 'Alex', 'Herobrine', 'Steve'), {
			taken: [minecraftId('Herobrine')],
		})
		const linked = async () =>
			(await steve.call('GetAccount')).minecraftAccounts.map(({ name, main }) =>
				main ? `*${name}` : name,
			)
		NodeAssert.deepEqual(await linked(), ['*Steve', 'Alex'])
		const alex = await signIn(player('Alex'))
		NodeAssert.deepEqual([alex.id, alex.created], [steve.id, false])

		// Any linked name finds the account, shown by the name that matched.
		NodeAssert.equal((await call('GetUser', { id: 'alex' })).id, steve.id)
		NodeAssert.deepEqual(
			(await call('GetUsers', { ids: ['ALEX', herobrine.id] })).map(({ id }) => id).sort(),
			[steve.id, herobrine.id].sort(),
		)
		NodeAssert.deepEqual(
			(await call('SearchUsers', { query: 'al' })).map(({ id, username }) => [id, username]),
			[[steve.id, 'Alex']],
		)
		await link(steve, 'Alexa')
		NodeAssert.deepEqual(
			(await call('SearchUsers', { query: 'AL' })).map(({ id, username }) => [id, username]),
			[[steve.id, 'Alex']],
			'someone two of whose names match comes once',
		)
		await steve.call('UnlinkMinecraftAccount', { id: minecraftId('Alexa') })

		// The main account names it and cannot be unlinked until another is.
		await refused(steve.call('UnlinkMinecraftAccount', { id: minecraftId('Steve') }), 'Conflict')
		await refused(
			steve.call('SetMainMinecraftAccount', { id: minecraftId('Herobrine') }),
			'NotFound',
		)
		await steve.call('SetMainMinecraftAccount', { id: minecraftId('Alex') })
		NodeAssert.equal((await steve.call('GetCurrentUser')).username, 'Alex')
		await refused(
			steve.call('UnlinkMinecraftAccount', { id: minecraftId('Herobrine') }),
			'NotFound',
		)
		// Unlinking ends the sessions that account opened, except the one that unlinks it.
		const elsewhere = await signIn(player('Steve'))
		await steve.call('UnlinkMinecraftAccount', { id: minecraftId('Steve') })
		await refused(elsewhere.call('GetCurrentUser'), 'InvalidCredentials')
		// The App signs the account out on this answer.
		const socket = await backend.fetch('http://localhost/_internal/launcher_socket', {
			headers: { upgrade: 'websocket', authorization: `Bearer ${elsewhere.as.token}` },
		})
		NodeAssert.equal(socket.status, 401)
		NodeAssert.equal((await alex.call('GetCurrentUser')).id, steve.id)
		NodeAssert.deepEqual(await linked(), ['*Alex'])
		const again = await signIn(player('Steve'))
		NodeAssert.ok(again.created && again.id !== steve.id, 'an unlinked account starts afresh')

		const many = Array.from({ length: 9 }, (_, index) => `Player${index}`)
		for (let from = 0; from < 6; from += 3) await link(steve, ...many.slice(from, from + 3))
		await link(steve, ...many.slice(6, 8))
		await refused(link(steve, 'Player8', 'OneMore'), 'LimitReached')
		NodeAssert.deepEqual(await link(steve, 'Player8'), { taken: [] })
	}),
)

NodeTest.test('a renamed Minecraft account renames the username, and a freed name moves on', () =>
	withBackend('minecraft-names', async ({ call, signIn }) => {
		const steve = await signIn(player('Steve'), { named: -300_000 })
		await steve.call('EditUser', { id: steve.id, displayName: ' Steve the Great ' })
		// Another account takes the name, before the backend hears that the first one lost it.
		const other = await signIn({ id: minecraftId('other'), name: 'Steve' }, { named: -200_000 })
		NodeAssert.equal((await call('GetUser', { id: 'steve' })).id, other.id)

		await signIn({ id: minecraftId('Steve'), name: 'Stefan' }, { named: -100_000 })
		// A proof of the old name, made earlier and sent late, does not bring it back.
		await signIn(player('Steve'), { named: -300_000 })
		const { username, displayName } = await call('GetUser', { id: steve.id })
		NodeAssert.deepEqual([username, displayName], ['Stefan', 'Steve the Great'])

		for (const displayName of ['', ' ', 'x'.repeat(33), 'a\u202eb'])
			await refused(steve.call('EditUser', { id: steve.id, displayName }), 'InvalidInput')
		await steve.call('EditUser', { id: steve.id, displayName: null })
		NodeAssert.equal((await steve.call('GetCurrentUser')).displayName, null)
	}),
)

NodeTest.test('a session lasts 60 days from its last use, until its owner ends it', () =>
	withBackend('minecraft-sessions', async ({ backend, signIn }) => {
		const steve = await signIn(player('Steve'))
		const alex = await signIn(player('Alex'))
		const endsIn = (days) =>
			backend.db
				.prepare(
					"UPDATE sessions SET expires = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?) WHERE user_id = ? RETURNING expires",
				)
				.bind(`${days} days`, steve.id)
				.first('expires')
		const [{ id }] = await steve.call('ListSessions')
		for (const days of [52, 1]) {
			await endsIn(days)
			await steve.call('GetCurrentUser')
			const left = await backend.db
				.prepare('SELECT julianday(expires) - julianday() AS days FROM sessions WHERE id = ?')
				.bind(id)
				.first('days')
			NodeAssert.equal(Math.round(left), 60)
		}
		const recent = await endsIn(54)
		await steve.call('GetCurrentUser')
		const [{ expires }] = await steve.call('ListSessions')
		NodeAssert.equal(expires, recent, 'a use soon after another writes nothing')
		await endsIn(-1)
		await refused(steve.call('GetCurrentUser'), 'InvalidCredentials')

		// Another account's session is not theirs to end: nothing happens.
		await endsIn(60)
		await alex.call('DeleteSession', { id })
		await steve.call('GetCurrentUser')
		await steve.call('DeleteSession', { id })
		await refused(steve.call('GetCurrentUser'), 'InvalidCredentials')

		await backend.db
			.prepare(
				"INSERT INTO sessions SELECT 'dead', 'dead', user_id, created, last_login, '2020-01-01', user_agent, ip, minecraft_id FROM sessions WHERE user_id = ?",
			)
			.bind(alex.id)
			.run()
		await signIn(player('Steve'))
		NodeAssert.equal(
			await backend.db.prepare("SELECT id FROM sessions WHERE id = 'dead'").first(),
			null,
		)

		// A locked account cannot sign in through any of its Minecraft accounts.
		await backend.db
			.prepare("INSERT INTO user_locks (user_id,locked_by,reason,created) VALUES (?1,?1,'x','x')")
			.bind(alex.id)
			.run()
		await refused(signIn(player('Alex')), 'AccountLocked')
	}),
)

NodeTest.test("a Core learns the Minecraft accounts of its owner and its servers' players", () =>
	withBackend('minecraft-players', async ({ backend, mojang, call, signIn }) => {
		const owner = await signIn(player('Owner'))
		const friend = await signIn(player('Friend'))
		await friend.call('LinkMinecraftAccounts', { proofs: [mojang.prove(player('Alt'))] })
		await signIn(player('Stranger'))
		const { db } = backend
		const hash = NodeCrypto.createHash('sha256').update('amc_test').digest('hex')
		await db.batch([
			db
				.prepare(
					"INSERT INTO cores (id,owner_id,name,address,key_hash,created,last_seen) VALUES ('core',?,'Core','https://192.168.1.2:1',?,'x','x')",
				)
				.bind(owner.id, hash),
			db
				.prepare(
					"INSERT INTO shared_instances (id,owner_id,name,created) VALUES ('share',?,'Share','x')",
				)
				.bind(owner.id),
			...['one', 'two'].flatMap((server) => [
				db
					.prepare(
						"INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port) VALUES ('core',?,'share','Server',25565)",
					)
					.bind(server),
				db
					.prepare(
						"INSERT INTO hosted_server_players (core_id,server_id,user_id,join_type) VALUES ('core',?,?,'invite')",
					)
					.bind(server, friend.id),
			]),
		])
		const accounts = [player('Alt'), player('Friend')]
		NodeAssert.deepEqual(await call('ListPlayerAccounts', undefined, { token: 'amc_test' }), {
			owner: [player('Owner')],
			players: ['one', 'two'].map((serverId) => ({ serverId, userId: friend.id, accounts })),
		})
	}),
)
