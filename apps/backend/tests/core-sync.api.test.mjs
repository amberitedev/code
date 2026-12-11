import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'

import { startBackend } from './worker.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const kid = 'test-key'
const TICKET_KEY = JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid })
/**
 * A session ticket signed here, which Core's ticket test verifies. It lives in Core's folder so
 * that a change to it runs that test. `WRITE_TICKET=1` signs a new one.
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
				createHash('sha256').update('amc_test').digest('hex'),
				'2026-01-01',
				'2026-01-01',
			)
			.run()
		// Every row written to the tables a Core's reports touch, so a test can tell "nothing changed"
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
		valid: verify(
			null,
			Buffer.from(`${header}.${claims}`),
			publicKey,
			Buffer.from(signature, 'base64url'),
		),
	}
}

test('a signed-out Core waits on a socket that approval closes', async () => {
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
		assert.equal(waiting.status, 101)
		waiting.webSocket.accept()
		const woken = new Promise((resolve) =>
			waiting.webSocket.addEventListener('message', (event) => resolve(event.data)),
		)

		assert.deepEqual(await call('ApproveSignInCode', { code }, 'mra_owner'), {
			id: 'new-core',
			name: 'Box',
		})
		assert.equal(await woken, 'approved')
		assert.deepEqual(await call('PollSignIn', undefined, key), {
			_tag: 'Approved',
			account: { id: 'owner', username: 'owner' },
		})
		// The code is used up, so there is nothing left to wait for.
		const used = await wait()
		assert.equal(used.status, 410)
		assert.equal((await used.json())._tag, 'CodeExpired')
	})
})

test('the backend introduces the owner to a Core over its link, and writes nothing', async () => {
	await withCore('core-link', async ({ backend, call, writes }) => {
		const before = await writes()
		const dialer = { id: 'ab'.repeat(32), candidates: ['203.0.113.9:40000', '[2001:db8::1]:40000'] }
		const introduce = (token, body = dialer) =>
			call('Introduce', { id: 'core', dialer: body }, token)

		// No link: the Core is off, or cannot reach the backend.
		await assert.rejects(introduce('mra_owner'), { _tag: 'Unavailable' })

		const link = await backend.fetch('http://localhost/core/link', {
			headers: { upgrade: 'websocket', authorization: 'Bearer amc_test' },
		})
		assert.equal(link.status, 101)
		link.webSocket.accept()
		const introduced = []
		link.webSocket.addEventListener('message', (event) => {
			const introduction = JSON.parse(event.data)
			introduced.push(introduction.dialer)
			link.webSocket.send(
				JSON.stringify({ request: introduction.request, candidates: ['198.51.100.7:16662'] }),
			)
		})

		assert.deepEqual(await introduce('mra_owner'), { candidates: ['198.51.100.7:16662'] })
		assert.deepEqual(introduced, [dialer])

		// Nobody but the owner is introduced, and the Core is not told about them.
		await assert.rejects(introduce('mra_friend'), { _tag: 'NotFound' })
		await assert.rejects(introduce('mra_owner', { id: 'short', candidates: [] }))
		await assert.rejects(introduce('mra_owner', { ...dialer, candidates: ['core.example:1'] }))
		assert.deepEqual(introduced, [dialer])
		assert.equal(await writes(), before)

		// A key no Core has cannot hold a link.
		const stranger = await backend.fetch('http://localhost/core/link', {
			headers: { upgrade: 'websocket', authorization: 'Bearer amc_other' },
		})
		assert.equal(stranger.status, 410)
		assert.equal((await stranger.json())._tag, 'CoreRemoved')

		// Removing the Core drops its link, so it learns at once.
		const closed = new Promise((resolve) => link.webSocket.addEventListener('close', resolve))
		await call('RemoveCore', { id: 'core' }, 'mra_owner')
		await closed
	})
})

test('tickets carry the user and the Core, for the owner only', async () => {
	await withCore('core-tickets', async ({ call, writes }) => {
		const before = await writes()

		const { ticket } = await call('IssueTicket', { id: 'core' }, 'mra_owner')
		const { header, claims, valid } = decode(ticket)
		assert.ok(valid, 'the signature verifies with the public key')
		assert.deepEqual(header, { alg: 'EdDSA', typ: 'JWT', kid })
		assert.equal(claims.iss, 'amberite')
		assert.equal(claims.sub, 'owner')
		assert.equal(claims.name, 'owner')
		assert.equal(claims.avatar_url, null)
		assert.equal(claims.aud, 'core')
		assert.equal(claims.exp - claims.iat, 300)
		assert.ok(
			Number.isInteger(claims.iat) && claims.iat > 0 && claims.iat < 2 ** 32,
			'iat is in whole seconds',
		)
		assert.equal(typeof claims.jti, 'string')
		if (process.env.WRITE_TICKET) {
			const key = { ...publicKey.export({ format: 'jwk' }), kid }
			const signed = { keys: { keys: [key] }, ticket, issued_at: claims.iat }
			await writeFile(SIGNED_TICKET, JSON.stringify(signed, null, '\t') + '\n')
		}
		const signed = JSON.parse(await readFile(SIGNED_TICKET, 'utf8'))
		const [, signedClaims] = signed.ticket.split('.')
		const shape = (value) =>
			Object.entries(value).map(([key, field]) => [
				key,
				Array.isArray(field) ? 'array' : field === null ? 'null' : typeof field,
			])
		assert.deepEqual(
			shape(JSON.parse(Buffer.from(signedClaims, 'base64url').toString())),
			shape(claims),
			'Core verifies session-ticket.json: sign a new one with WRITE_TICKET=1',
		)

		const again = await call('IssueTicket', { id: 'core' }, 'mra_owner')
		assert.notEqual(decode(again.ticket).claims.jti, claims.jti)

		await assert.rejects(call('IssueTicket', { id: 'core' }, 'mra_friend'), { _tag: 'NotFound' })
		await assert.rejects(call('IssueTicket', { id: 'nope' }, 'mra_owner'), { _tag: 'NotFound' })
		await assert.rejects(call('IssueTicket', { id: 'core' }, 'amc_test'), {
			_tag: 'InvalidCredentials',
		})
		assert.equal(await writes(), before)
	})
})

test('state reports write only what changed', async () => {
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
		assert.equal((await core()).cert_fingerprint, 'a'.repeat(64))
		assert.equal((await core()).version, '0.1.0')
		const first = await writes()
		assert.ok(first > before)

		await call('ReportState', state)
		assert.equal(await writes(), first, 'the same report again writes nothing')

		const moved = { ...state, publicAddress: 'https://203.0.113.5:16662' }
		await call('ReportState', moved)
		assert.equal((await core()).public_address, 'https://203.0.113.5:16662')
		assert.equal(await writes(), first + 1, 'one changed field is one write')

		const plain = { ...state, address: 'http://192.168.1.2:16662' }
		await assert.rejects(call('ReportState', plain), { _tag: 'InvalidInput' })

		await call('RemoveCore', { id: 'core' }, 'mra_owner')
		await assert.rejects(call('ReportState', state), { _tag: 'CoreRemoved' })
	})
})

test('a Core leaves its account with its own key, once', async () => {
	await withCore('core-leave', async ({ backend, call }) => {
		await assert.rejects(call('LeaveAccount', undefined, 'mra_owner'), {
			_tag: 'InvalidCredentials',
		})
		await call('LeaveAccount', undefined)
		assert.equal(await backend.db.prepare("SELECT 1 FROM cores WHERE id = 'core'").first(), null)
		await assert.rejects(call('LeaveAccount', undefined), { _tag: 'CoreRemoved' })
	})
})

test('a removed Core is told so on every call it makes', async () => {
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
			await assert.rejects(call(tag, payload), { _tag: 'CoreRemoved' }, tag)
		await assert.rejects(call('ReportStorage', storage, 'not_a_key'), {
			_tag: 'InvalidCredentials',
		})
	})
})
