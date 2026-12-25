import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeFSP from 'node:fs/promises'
import * as NodeTest from 'node:test'

import { startBackend } from './worker.mjs'

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync('ed25519')
const kid = 'test-key'
const TICKET_KEY = JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid })
/**
 * A session ticket signed here, which Core's ticket NodeTest verifies. It lives in Core's folder so
 * that a change to it runs that NodeTest. `WRITE_TICKET=1` signs a new one.
 */
const SIGNED_TICKET = new URL('../../core/src/access/session-ticket.json', import.meta.url)

/** A backend with accounts `owner` and `friend`, and Core `core` owned by `owner`. */
async function withCore(name, run) {
	const backend = await startBackend(name, { TICKET_KEY })
	try {
		for (const user of ['owner', 'friend']) await backend.account(user)
		await backend.db
			.prepare(
				'INSERT INTO cores (id,owner_id,name,address,key_hash,created,last_seen) VALUES (?,?,?,?,?,?,?)',
			)
			.bind(
				'core',
				'owner',
				'Core',
				'https://192.168.1.2:16662',
				NodeCrypto.createHash('sha256').update('amc_test').digest('hex'),
				'2026-01-01',
				'2026-01-01',
			)
			.run()
		// Every row written to the tables a Core's reports touch, so a NodeTest can tell "nothing changed"
		// from "rewrote the same values".
		await backend.db.prepare('CREATE TABLE writes (tbl TEXT NOT NULL)').run()
		for (const [table, event] of [['cores', 'UPDATE']])
			await backend.db
				.prepare(
					`CREATE TRIGGER count_${table}_${event} AFTER ${event} ON ${table} BEGIN INSERT INTO writes VALUES ('${table}'); END`,
				)
				.run()
		const call = (tag, payload, token = 'amc_test') =>
			backend.call(tag, payload, token ? { token } : {})
		const writes = async () =>
			(await backend.db.prepare('SELECT COUNT(*) AS n FROM writes').first()).n
		await run({ backend, call, writes })
	} finally {
		await backend.dispose()
	}
}

function decode(ticket) {
	const [header, claims, signature] = ticket.split('.')
	const json = (part) => JSON.parse(Buffer.from(part, 'base64url').toString())
	return {
		header: json(header),
		claims: json(claims),
		valid: NodeCrypto.verify(
			null,
			Buffer.from(`${header}.${claims}`),
			publicKey,
			Buffer.from(signature, 'base64url'),
		),
	}
}

NodeTest.test('a signed-out Core waits on a socket that approval closes', async () => {
	await withCore('core-sign-in', async ({ backend, call }) => {
		const { code, key } = await call(
			'RequestSignInCode',
			{
				coreId: 'new-core',
				name: 'Box',
				address: 'https://192.168.1.3:16662',
				certFingerprint: null,
			},
			'',
		)
		const wait = () =>
			backend.fetch('http://localhost/core/auth/wait', {
				headers: { upgrade: 'websocket', authorization: `Bearer ${key}` },
			})
		const waiting = await wait()
		NodeAssert.equal(waiting.status, 101)
		waiting.webSocket.accept()
		const woken = new Promise((resolve) =>
			waiting.webSocket.addEventListener('message', (event) => resolve(event.data)),
		)

		NodeAssert.deepEqual(await call('ApproveSignInCode', { code }, 'mra_owner'), {
			id: 'new-core',
			name: 'Box',
		})
		NodeAssert.equal(await woken, 'approved')
		NodeAssert.deepEqual(await call('PollSignIn', undefined, key), {
			_tag: 'Approved',
			account: { id: 'owner', username: 'owner' },
		})
		// The code is used up, so there is nothing left to wait for.
		const used = await wait()
		NodeAssert.equal(used.status, 410)
		NodeAssert.equal((await used.json())._tag, 'CodeExpired')
	})
})

NodeTest.test(
	'the backend introduces the owner to a Core over its link, and writes only that it linked',
	async () => {
		await withCore('core-link', async ({ backend, call, writes }) => {
			const before = await writes()
			const dialer = {
				id: 'ab'.repeat(32),
				candidates: ['203.0.113.9:40000', '[2001:db8::1]:40000'],
			}
			const introduce = (token, body = dialer) =>
				call('ReachCore', { id: 'core', dialer: body }, token)

			// No link: the Core is off, or cannot reach the backend. The App may still reach it itself.
			const offline = await introduce('mra_owner')
			NodeAssert.deepEqual([offline.core.id, offline.candidates], ['core', null])

			const link = await backend.fetch('http://localhost/core/link', {
				headers: { upgrade: 'websocket', authorization: 'Bearer amc_test' },
			})
			NodeAssert.equal(link.status, 101)
			link.webSocket.accept()
			NodeAssert.equal(await writes(), before + 1, 'seen now, so the App tries it again')
			const introduced = []
			link.webSocket.addEventListener('message', (event) => {
				const introduction = JSON.parse(event.data)
				NodeAssert.equal(introduction._tag, 'Introduction')
				introduced.push(introduction.dialer)
				link.webSocket.send(
					JSON.stringify({ request: introduction.request, candidates: ['198.51.100.7:16662'] }),
				)
			})

			NodeAssert.deepEqual((await introduce('mra_owner')).candidates, ['198.51.100.7:16662'])
			NodeAssert.deepEqual(introduced, [dialer])

			// Nobody but the owner is introduced, and the Core is not told about them.
			await NodeAssert.rejects(introduce('mra_friend'), { _tag: 'NotFound' })
			await NodeAssert.rejects(introduce('mra_owner', { id: 'short', candidates: [] }))
			await NodeAssert.rejects(
				introduce('mra_owner', { ...dialer, candidates: ['core.example:1'] }),
			)
			NodeAssert.deepEqual(introduced, [dialer])
			NodeAssert.equal(await writes(), before + 1)

			// A key no Core has cannot hold a link.
			const stranger = await backend.fetch('http://localhost/core/link', {
				headers: { upgrade: 'websocket', authorization: 'Bearer amc_other' },
			})
			NodeAssert.equal(stranger.status, 410)
			NodeAssert.equal((await stranger.json())._tag, 'CoreRemoved')

			// Removing the Core drops its link, so it learns at once.
			const closed = new Promise((resolve) => link.webSocket.addEventListener('close', resolve))
			await call('RemoveCore', { id: 'core' }, 'mra_owner')
			await closed
		})
	},
)

const ALT = '00000000-0000-4000-8000-000000000001'

NodeTest.test('a Core is told when who may play on its servers changed', async () => {
	await withCore('core-players', async ({ backend, call }) => {
		const { db } = backend
		await db.batch([
			db.prepare(
				"INSERT INTO shared_instances (id,owner_id,name,created) VALUES ('share','owner','Share','x')",
			),
			db.prepare(
				"INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port) VALUES ('core','srv','share','Server',25565)",
			),
			db.prepare(
				"INSERT INTO hosted_server_players (core_id,server_id,user_id,joined_at,join_type) VALUES ('core','srv','friend','x','invite')",
			),
			db
				.prepare(
					"INSERT INTO minecraft_accounts (id,user_id,name,named) VALUES (?,'friend','Alt','x')",
				)
				.bind(ALT),
		])
		const link = await backend.fetch('http://localhost/core/link', {
			headers: { upgrade: 'websocket', authorization: 'Bearer amc_test' },
		})
		link.webSocket.accept()
		const told = () =>
			new Promise((resolve) =>
				link.webSocket.addEventListener('message', (event) => resolve(JSON.parse(event.data)), {
					once: true,
				}),
			)
		const players = async () => (await call('ListPlayerAccounts')).players

		const unlinked = told()
		await call('UnlinkMinecraftAccount', { id: ALT }, 'mra_friend')
		NodeAssert.deepEqual(await unlinked, { _tag: 'PlayersChanged' })
		NodeAssert.equal((await players())[0].accounts.length, 1)

		// Someone taken off the share still plays on this server, so its Core hears nothing.
		await db
			.prepare(
				"INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) VALUES ('share','friend','x','invite')",
			)
			.run()
		let messages = 0
		link.webSocket.addEventListener('message', () => messages++)
		await call('RemoveInstanceUsers', { id: 'share', userIds: ['friend'] }, 'mra_owner')

		const left = told()
		await call('RemoveInstanceUsers', { id: 'share', userIds: ['friend'] }, 'mra_friend')
		NodeAssert.deepEqual(await left, { _tag: 'PlayersChanged' })
		NodeAssert.equal(messages, 1)
		NodeAssert.deepEqual(await players(), [])
		await db
			.prepare(
				"INSERT INTO hosted_server_players (core_id,server_id,user_id,join_type) VALUES ('core','srv','friend','invite')",
			)
			.run()

		const removed = told()
		await call(
			'RemovePlayers',
			{ coreId: 'core', serverId: 'srv', userIds: ['friend'] },
			'mra_owner',
		)
		NodeAssert.deepEqual(await removed, { _tag: 'PlayersChanged' })
		NodeAssert.deepEqual(await players(), [])
		// Leaving a server they do not play on does not reach its Core.
		messages = 0
		await call(
			'RemovePlayers',
			{ coreId: 'core', serverId: 'srv', userIds: ['friend'] },
			'mra_friend',
		)

		// A server that follows someone else's share goes with their account.
		await db.batch([
			db.prepare(
				"INSERT INTO shared_instances (id,owner_id,name,created) VALUES ('theirs','friend','Theirs','x')",
			),
			db.prepare(
				"INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port) VALUES ('core','other','theirs','Other',25566)",
			),
		])
		// Someone kicked from a share loses their own server that followed it.
		await db.batch([
			db.prepare(
				"INSERT INTO shared_instances (id,owner_id,name,created) VALUES ('kicked','friend','Kicked','x')",
			),
			db.prepare(
				"INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) VALUES ('kicked','owner','x','invite')",
			),
			db.prepare(
				"INSERT INTO hosted_servers (core_id,server_id,instance_id,name,port) VALUES ('core','third','kicked','Third',25567)",
			),
		])
		const kicked = told()
		await call('RemoveInstanceUsers', { id: 'kicked', userIds: ['owner'] }, 'mra_friend')
		NodeAssert.deepEqual(await kicked, { _tag: 'PlayersChanged' })
		NodeAssert.equal(messages, 1)

		const deleted = told()
		await call('DeleteUser', { id: 'friend' }, 'mra_friend')
		NodeAssert.deepEqual(await deleted, { _tag: 'PlayersChanged' })
	})
})

NodeTest.test('tickets carry the user and the Core, for the owner only', async () => {
	await withCore('core-tickets', async ({ call, writes }) => {
		const before = await writes()

		const reach = (id, user) => call('ReachCore', { id, dialer: null }, user)
		const { ticket } = await reach('core', 'mra_owner')
		const { header, claims, valid } = decode(ticket)
		NodeAssert.ok(valid, 'the signature verifies with the public key')
		NodeAssert.deepEqual(header, { alg: 'EdDSA', typ: 'JWT', kid })
		NodeAssert.equal(claims.iss, 'amberite')
		NodeAssert.equal(claims.sub, 'owner')
		NodeAssert.equal(claims.name, 'owner')
		NodeAssert.equal(claims.avatar_url, null)
		NodeAssert.equal(claims.aud, 'core')
		NodeAssert.equal(claims.exp - claims.iat, 300)
		NodeAssert.ok(
			Number.isInteger(claims.iat) && claims.iat > 0 && claims.iat < 2 ** 32,
			'iat is in whole seconds',
		)
		NodeAssert.equal(typeof claims.jti, 'string')
		if (process.env.WRITE_TICKET) {
			const key = { ...publicKey.export({ format: 'jwk' }), kid }
			const signed = { keys: { keys: [key] }, ticket, issued_at: claims.iat }
			await NodeFSP.writeFile(SIGNED_TICKET, JSON.stringify(signed, null, '\t') + '\n')
		}
		const signed = JSON.parse(await NodeFSP.readFile(SIGNED_TICKET, 'utf8'))
		const [, signedClaims] = signed.ticket.split('.')
		const shape = (value) =>
			Object.entries(value).map(([key, field]) => [
				key,
				Array.isArray(field) ? 'array' : field === null ? 'null' : typeof field,
			])
		NodeAssert.deepEqual(
			shape(JSON.parse(Buffer.from(signedClaims, 'base64url').toString())),
			shape(claims),
			'Core verifies session-ticket.json: sign a new one with WRITE_TICKET=1',
		)

		const again = await reach('core', 'mra_owner')
		NodeAssert.notEqual(decode(again.ticket).claims.jti, claims.jti)

		await NodeAssert.rejects(reach('core', 'mra_friend'), { _tag: 'NotFound' })
		await NodeAssert.rejects(reach('nope', 'mra_owner'), { _tag: 'NotFound' })
		await NodeAssert.rejects(reach('core', 'amc_test'), { _tag: 'InvalidCredentials' })
		NodeAssert.equal(await writes(), before)
	})
})

NodeTest.test('a state report is one write', async () => {
	await withCore('core-state', async ({ backend, call, writes }) => {
		const state = {
			version: '0.1.0',
			address: 'https://192.168.1.2:16662',
			publicAddress: null,
			certFingerprint: 'a'.repeat(64),
		}
		const core = () => backend.db.prepare("SELECT * FROM cores WHERE id = 'core'").first()

		const before = await writes()
		await call('ReportState', state)
		NodeAssert.equal((await core()).cert_fingerprint, 'a'.repeat(64))
		NodeAssert.equal((await core()).version, '0.1.0')
		const first = await writes()
		NodeAssert.ok(first > before)

		const moved = { ...state, publicAddress: 'https://203.0.113.5:16662' }
		await call('ReportState', moved)
		NodeAssert.equal((await core()).public_address, 'https://203.0.113.5:16662')
		NodeAssert.equal(await writes(), first + 1, 'its row, and nothing else')

		const plain = { ...state, address: 'http://192.168.1.2:16662' }
		await NodeAssert.rejects(call('ReportState', plain), { _tag: 'InvalidInput' })

		await call('RemoveCore', { id: 'core' }, 'mra_owner')
		await NodeAssert.rejects(call('ReportState', state), { _tag: 'CoreRemoved' })
	})
})

NodeTest.test('a Core leaves its account with its own key, once', async () => {
	await withCore('core-leave', async ({ backend, call }) => {
		await NodeAssert.rejects(call('LeaveAccount', undefined, 'mra_owner'), {
			_tag: 'InvalidCredentials',
		})
		await call('LeaveAccount', undefined)
		NodeAssert.equal(
			await backend.db.prepare("SELECT 1 FROM cores WHERE id = 'core'").first(),
			null,
		)
		await NodeAssert.rejects(call('LeaveAccount', undefined), { _tag: 'CoreRemoved' })
	})
})

NodeTest.test('a removed Core is told so on every call it makes', async () => {
	await withCore('core-removed', async ({ call }) => {
		const storage = {
			enabled: false,
			service: false,
			cap: 0,
			used: 0,
			free: 0,
			egressCap: 0,
			egressToday: 0,
			versions: [],
		}
		await call('RemoveCore', { id: 'core' }, 'mra_owner')
		for (const [tag, payload] of [
			[
				'ReportState',
				{
					version: '1',
					address: 'https://192.168.1.2:16662',
					publicAddress: null,
					certFingerprint: 'a'.repeat(64),
				},
			],
			['ReportStorage', storage],
			['ForgetPlayers', { serverId: 'server', shareId: null }],
		])
			await NodeAssert.rejects(call(tag, payload), { _tag: 'CoreRemoved' }, tag)
		await NodeAssert.rejects(call('ReportStorage', storage, 'not_a_key'), {
			_tag: 'InvalidCredentials',
		})
	})
})
