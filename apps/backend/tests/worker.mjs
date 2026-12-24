import * as NodeCrypto from 'node:crypto'
import * as NodeFSP from 'node:fs/promises'
import * as NodeModule from 'node:module'
import * as NodeURL from 'node:url'

import { buckets, databases, durableObjects, worker } from '../src/bindings.ts'
import { client } from './client.mjs'
import { minecraftId } from './mojang.mjs'

export { client }

const require = NodeModule.createRequire(import.meta.url)
const wranglerRequire = NodeModule.createRequire(require.resolve('wrangler'))
// Miniflare 5 takes a new options shape; this test keeps the documented v4 one and converts it.
const { Miniflare, convertV4MiniflareOptions } = wranglerRequire('miniflare')
const { build } = wranglerRequire('esbuild')

// What the Free plan allows one invocation, as `metered.ts` counts it.
const MAX_D1 = 50
const MAX_SUBREQUESTS = 50

/**
 * Runs the real Worker in wrangler's local runtime with a fresh, fully migrated D1 and an empty R2.
 * `bindings` adds secrets such as `TICKET_KEY`. `outboundService` answers the Worker's own fetches.
 */
export async function startBackend(name, bindings = {}, outboundService) {
	const bundle = await build({
		entryPoints: [NodeURL.fileURLToPath(new URL('metered.ts', import.meta.url))],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		external: ['cloudflare:workers', 'cloudflare:sockets', 'node:*'],
	})
	const runtime = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: bundle.outputFiles[0].text,
			compatibilityDate: worker.compatibilityDate,
			compatibilityFlags: [...worker.compatibilityFlags],
			d1Databases: Object.fromEntries(Object.keys(databases).map((binding) => [binding, name])),
			r2Buckets: Object.fromEntries(Object.keys(buckets).map((binding) => [binding, name])),
			durableObjects: Object.fromEntries(
				Object.entries(durableObjects).map(([binding, className]) => [
					binding,
					{ className, useSQLite: true },
				]),
			),
			bindings: { LOCAL_DEV: 'true', ...bindings },
			outboundService,
		}),
	)
	const db = await runtime.getD1Database('DB')
	const migrations = new URL(`../${databases.DB.migrations}/`, import.meta.url)
	const statements = []
	for (const file of (await NodeFSP.readdir(migrations)).sort()) {
		const sql = (await NodeFSP.readFile(new URL(file, migrations), 'utf8')).replace(/^--.*$/gm, '')
		statements.push(
			...sql
				.split(';')
				.map((value) => value.trim())
				.filter(Boolean),
		)
	}
	// One round trip to the runtime instead of one per statement: about a second and a half less.
	await db.batch(statements.map((statement) => db.prepare(statement)))
	/** Opens a session for `user`; requests authenticate with `Bearer mra_<user>`. */
	async function session(user) {
		await db
			.prepare(
				'INSERT INTO sessions (id,token_hash,user_id,created,last_login,expires,refresh_expires,user_agent,ip) VALUES (?,?,?,?,?,?,?,?,?)',
			)
			.bind(
				user,
				NodeCrypto.createHash('sha256').update(`mra_${user}`).digest('hex'),
				user,
				'2026-01-01',
				'2026-01-01',
				'2099-01-01',
				'2099-01-01',
				'test',
				'127.0.0.1',
			)
			.run()
	}
	/** Fails a request that asked Cloudflare for more than one invocation may on the Free plan. */
	async function meteredFetch(url, init) {
		const response = await runtime.dispatchFetch(url, init)
		const cost = Object.fromEntries(
			(response.headers.get('x-cost') ?? '').split(' ').map((part) => part.split('=')),
		)
		const [d1, r2, objects] = [cost.d1, cost.r2, cost.objects].map(Number)
		if (d1 > MAX_D1 || d1 + r2 + objects > MAX_SUBREQUESTS)
			throw new Error(
				`${init?.method ?? 'GET'} ${url} passed the Free plan's limits: ${response.headers.get('x-cost')}`,
			)
		return response
	}
	return {
		db,
		files: await runtime.getR2Bucket('FILES'),
		/**
		 * Makes one call, `call(tag, payload, { token, headers })`: resolves with its answer, rejects
		 * with its contract error (`{ _tag, message }`) or defect.
		 */
		call: client.caller(meteredFetch),
		/** As `call`, with bytes beside it: takes `attachment` and answers `{ value, attachment }`. */
		exchange: client.exchanger(meteredFetch),
		session,
		/** Makes an account called `user`, by id and by name, and opens its session. */
		async account(user, role = 'developer') {
			const created = new Date().toISOString()
			await db.batch([
				db
					.prepare('INSERT INTO users (id,username,main_minecraft,created,role) VALUES (?,?,?,?,?)')
					.bind(user, user, minecraftId(user), created, role),
				db
					.prepare('INSERT INTO minecraft_accounts (id,user_id,name,named) VALUES (?,?,?,?)')
					.bind(minecraftId(user), user, user, created),
			])
			await session(user)
		},
		/** How many rows D1 has read so far, for the Worker and its objects. */
		rowsRead: async () => (await runtime.dispatchFetch('http://localhost/rows-read')).json(),
		fetch: meteredFetch,
		dispose: () => runtime.dispose(),
	}
}
