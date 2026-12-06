import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { startBackend } from './worker.mjs'

// `rpc.ts` imports the contracts' TypeScript, which Node does not resolve on its own. The bundle
// carries its own `effect`, so this file uses that one.
const { build } = createRequire(createRequire(import.meta.url).resolve('wrangler'))('esbuild')
const bundle = await build({
	entryPoints: [fileURLToPath(new URL('rpc.ts', import.meta.url))],
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'node',
})
const { Effect, withClient } = await import(
	`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
)

const as = (token) => ({ headers: { authorization: `Bearer ${token}` } })
const refusal = (effect) => Effect.map(Effect.flip(effect), ({ _tag, code }) => ({ _tag, code }))

test('an Effect client calls the backend over RPC, batched, with each call checked on its own', async () => {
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

		// One request carries all four, and each answers by its own credential.
		const [cores, signedOut, state, poll] = await withClient(fetch, (client) =>
			Effect.all(
				[
					client.ListCores(undefined, as('mra_owner')),
					refusal(client.ListCores(undefined, as('mra_nobody'))),
					client.ReportState(
						{
							version: '1.0.0',
							address: 'https://192.168.1.2:16662',
							public_address: null,
							cert_fingerprint: 'ab'.repeat(32),
						},
						as('amc_test'),
					),
					client.PollSignIn(undefined, as('amc_test')),
				],
				{ concurrency: 'unbounded' },
			),
		)
		assert.equal(requests, 1)
		assert.deepEqual(
			cores.map(({ id, name }) => ({ id, name })),
			[{ id: 'core', name: 'Core' }],
		)
		assert.deepEqual(signedOut, { _tag: 'ApiFailure', code: 'invalid_credentials' })
		assert.equal(state, undefined)
		assert.deepEqual(poll, { status: 'approved', account: { id: 'owner', username: 'owner' } })
		assert.equal(
			(await backend.db.prepare("SELECT version FROM cores WHERE id = 'core'").first()).version,
			'1.0.0',
		)

		// A call's own headers cannot choose the caller's IP, which rate limits and sessions use.
		await withClient(fetch, (client) =>
			client.RefreshSession(undefined, {
				headers: { authorization: 'Bearer mra_owner', 'cf-connecting-ip': '203.0.113.9' },
			}),
		)
		const ips = await backend.db.prepare("SELECT ip FROM sessions WHERE user_id = 'owner'").all()
		assert.deepEqual(
			ips.results.map(({ ip }) => ip),
			['127.0.0.1'],
		)

		// A batch past the cap is refused whole, before any call runs.
		const before = requests
		const capped = await withClient(fetch, (client) =>
			Effect.all(
				Array.from({ length: 11 }, () => Effect.exit(client.ListCores(undefined, as('mra_x')))),
				{ concurrency: 'unbounded' },
			),
		)
		assert.equal(requests, before + 1)
		for (const exit of capped) assert.match(String(exit.cause), /at most 10 calls/)

		// A broken call is answered as `internal_error`, not with what broke.
		await backend.db.prepare('DROP TABLE core_storage').run()
		const broken = await withClient(fetch, (client) =>
			refusal(
				client.ReportStorage(
					{
						enabled: true,
						service: false,
						cap: 1,
						used: 0,
						free: 1,
						egress_cap: 1,
						egress_today: 0,
						versions: [],
					},
					as('amc_test'),
				),
			),
		)
		assert.deepEqual(broken, { _tag: 'ApiFailure', code: 'internal_error' })
	} finally {
		await backend.dispose()
	}
})
