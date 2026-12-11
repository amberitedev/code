import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { client, startBackend } from './worker.mjs'

const { Effect, withClient } = client
const as = (token) => ({ headers: { authorization: `Bearer ${token}` } })
const refusal = (effect) => Effect.map(Effect.flip(effect), ({ _tag }) => _tag)

test('an Effect client calls the backend over RPC, each call checked on its own', async () => {
	const backend = await startBackend('rpc')
	try {
		await backend.account('owner')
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
		let requests = 0
		const fetch = (url, init) => {
			requests++
			return backend.fetch(url, init)
		}
		const run = async (program, options) => {
			const exit = await withClient(fetch, program, options)
			assert(client.Exit.isSuccess(exit), String(exit.cause))
			return exit.value
		}

		// Each call answers by its own credential.
		const [cores, signedOut, state, poll] = await run((rpc) =>
			Effect.all(
				[
					rpc.ListCores(undefined, as('mra_owner')),
					refusal(rpc.ListCores(undefined, as('mra_nobody'))),
					rpc.ReportState(
						{
							version: '1.0.0',
							address: 'https://192.168.1.2:16662',
							publicAddress: null,
							certFingerprint: 'ab'.repeat(32),
						},
						as('amc_test'),
					),
					rpc.PollSignIn(undefined, as('amc_test')),
				],
				{ concurrency: 'unbounded' },
			),
		)
		assert.equal(requests, 4)
		assert.deepEqual(
			cores.map(({ id, name }) => ({ id, name })),
			[{ id: 'core', name: 'Core' }],
		)
		assert.equal(signedOut, 'InvalidCredentials')
		assert.equal(state, undefined)
		assert.deepEqual(poll, { _tag: 'Approved', account: { id: 'owner', username: 'owner' } })
		assert.equal(
			(await backend.db.prepare("SELECT version FROM cores WHERE id = 'core'").first()).version,
			'1.0.0',
		)

		// A call's own headers cannot choose the caller's IP, which rate limits and sessions use.
		await backend.call('RefreshSession', undefined, {
			token: 'mra_owner',
			headers: { 'cf-connecting-ip': '203.0.113.9' },
		})
		const ips = await backend.db.prepare("SELECT ip FROM sessions WHERE user_id = 'owner'").all()
		assert.deepEqual(
			ips.results.map(({ ip }) => ip),
			['127.0.0.1'],
		)

		// Cloudflare's limits are per request, so a batch is refused whole, before any call runs.
		const before = requests
		const batched = await run(
			(rpc) =>
				Effect.all(
					[0, 1].map(() => Effect.exit(rpc.ListCores(undefined, as('mra_owner')))),
					{ concurrency: 'unbounded' },
				),
			{ batch: true },
		)
		assert.equal(requests, before + 1)
		for (const exit of batched) assert.match(String(exit.cause), /A request carries one call/)

		// A broken call is answered as a defect, not with what broke.
		await backend.db.prepare('DROP TABLE core_storage').run()
		const broken = await withClient(fetch, (rpc) =>
			rpc.ReportStorage(
				{
					enabled: true,
					service: false,
					cap: 1,
					used: 0,
					free: 1,
					egressCap: 1,
					egressToday: 0,
					versions: [],
				},
				as('amc_test'),
			),
		)
		assert(client.Exit.isFailure(broken))
		const defect = client.Cause.squash(broken.cause)
		assert.equal(defect.message, 'An internal error occurred')
		assert.doesNotMatch(String(broken.cause), /core_storage/)
	} finally {
		await backend.dispose()
	}
})
