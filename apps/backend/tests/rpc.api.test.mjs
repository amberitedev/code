import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeTest from 'node:test'

import { client, startBackend } from './worker.mjs'

const { Effect, withClient } = client
const as = (token) => ({ headers: { authorization: `Bearer ${token}` } })
const refusal = (effect) => Effect.map(Effect.flip(effect), ({ _tag }) => _tag)

NodeTest.test(
	'an Effect client calls the backend over RPC, each call checked on its own',
	async () => {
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
					NodeCrypto.createHash('sha256').update('amc_test').digest('hex'),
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
				NodeAssert.ok(client.Exit.isSuccess(exit), String(exit.cause))
				return exit.value
			}

			// Each call answers by its own credential.
			const [account, signedOut, state, poll] = await run((rpc) =>
				Effect.all(
					[
						rpc.GetAccount(undefined, as('mra_owner')),
						refusal(rpc.GetAccount(undefined, as('mra_nobody'))),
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
			NodeAssert.equal(requests, 4)
			NodeAssert.deepEqual(
				account.cores.map(({ id, name }) => ({ id, name })),
				[{ id: 'core', name: 'Core' }],
			)
			NodeAssert.equal(signedOut, 'InvalidCredentials')
			NodeAssert.equal(state, undefined)
			NodeAssert.deepEqual(poll, { _tag: 'Approved', account: { id: 'owner', username: 'owner' } })
			NodeAssert.equal(
				(await backend.db.prepare("SELECT version FROM cores WHERE id = 'core'").first()).version,
				'1.0.0',
			)

			// A call's own headers cannot choose the caller's IP, which rate limits and sessions use.
			await backend.call('RefreshSession', undefined, {
				token: 'mra_owner',
				headers: { 'cf-connecting-ip': '203.0.113.9' },
			})
			const ips = await backend.db.prepare("SELECT ip FROM sessions WHERE user_id = 'owner'").all()
			NodeAssert.deepEqual(
				ips.results.map(({ ip }) => ip),
				['127.0.0.1'],
			)

			// One server answers every request, and each call sees the request it came in.
			await backend.account('left')
			await backend.account('right')
			const fromIp = (url, init) => {
				const ip = String(init.body).includes('mra_left') ? '198.51.100.1' : '198.51.100.2'
				return fetch(url, { ...init, headers: { ...init.headers, 'cf-connecting-ip': ip } })
			}
			const refreshed = await withClient(fromIp, (rpc) =>
				Effect.all(
					['mra_left', 'mra_right'].map((token) => rpc.RefreshSession(undefined, as(token))),
					{ concurrency: 'unbounded' },
				),
			)
			NodeAssert.ok(client.Exit.isSuccess(refreshed), String(refreshed.cause))
			const refreshedIps = await backend.db
				.prepare("SELECT user_id, ip FROM sessions WHERE ip LIKE '198.51.100.%' ORDER BY user_id")
				.all()
			NodeAssert.deepEqual(refreshedIps.results, [
				{ user_id: 'left', ip: '198.51.100.1' },
				{ user_id: 'right', ip: '198.51.100.2' },
			])

			// A page at an origin the backend knows may call it, and no other.
			const from = async (origin, method = 'POST') => {
				const response = await fetch('http://localhost/rpc', { method, headers: { origin } })
				return [response.status, response.headers.get('access-control-allow-origin')]
			}
			const app = 'http://tauri.localhost'
			NodeAssert.deepEqual(await from(app, 'OPTIONS'), [204, app])
			NodeAssert.deepEqual(await from(app), [200, app])
			NodeAssert.deepEqual(await from('https://elsewhere.example'), [200, null])

			// A body over 6 MiB is refused, whether its length is declared or it streams in. The Worker
			// answers before it reads the body, so the socket may close mid-upload: the client then sees a
			// reset, or a broken pipe if it was still writing, instead of the 413 (about 1 in 15 runs).
			// Either way the body was refused.
			const tooLarge = new Uint8Array(6 * 1024 * 1024 + 1)
			const refusedAsTooLarge = async (init) => {
				const response = await backend
					.fetch('http://localhost/rpc', { method: 'POST', ...init })
					.catch((error) => {
						NodeAssert.ok(['ECONNRESET', 'EPIPE'].includes(error.cause?.code), String(error))
					})
				if (response) NodeAssert.equal(response.status, 413)
			}
			await refusedAsTooLarge({ body: tooLarge })
			await refusedAsTooLarge({
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(tooLarge)
						controller.close()
					},
				}),
				duplex: 'half',
			})

			// Cloudflare's limits are per request, so a batch is refused whole, before any call runs.
			const before = requests
			const batched = await run(
				(rpc) =>
					Effect.all(
						[0, 1].map(() => Effect.exit(rpc.GetAccount(undefined, as('mra_owner')))),
						{ concurrency: 'unbounded' },
					),
				{ batch: true },
			)
			NodeAssert.equal(requests, before + 1)
			for (const exit of batched) NodeAssert.match(String(exit.cause), /A request carries one call/)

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
			NodeAssert.ok(client.Exit.isFailure(broken))
			const defect = client.Cause.squash(broken.cause)
			NodeAssert.equal(defect.message, 'An internal error occurred')
			NodeAssert.doesNotMatch(String(broken.cause), /core_storage/)
		} finally {
			await backend.dispose()
		}
	},
)
