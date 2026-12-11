#!/usr/bin/env node

// `node parity/fake/seed.ts <fixture> <name> [paths or click:<text>...]`: applies a fixture on this checkout's dev
// stack, opens the old UI on each path, and writes everything it was answered as a starting world
// to `worlds/<name>.ts`. Run once per fixture; after that, worlds are edited by hand.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { chromium, type Request } from 'playwright'

import { holdStack, resolveWorktreePaths } from '../../../../scripts/dev-runner.ts'
import { match } from './routes.ts'
import { locate } from './runtime.ts'
import { ORIGINS } from './world.ts'

const [fixture, name, ...pagePaths] = process.argv.slice(2)
if (!fixture || !name) throw new Error('Usage: seed.ts <fixture> <name> [paths...]')
const paths = resolveWorktreePaths()
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
/** How long the page must make no request before it counts as loaded, in real time. */
const QUIET_MS = 3000
/** Stands in for `undefined`, which JSON cannot hold, until the world is written out. */
const EMPTY = 'empty answer'

interface Exchange {
	readonly method: string
	readonly url: string
	readonly body: string | undefined
	readonly status: number
	readonly type: string
	readonly response: string
}

const held = await holdStack(paths)
const exchanges: Array<Exchange> = []
const sockets: Array<{ url: string; frames: Array<{ sent: boolean; data: string }> }> = []
let replace: Array<readonly [string, string]> = []
try {
	const result = NodeChildProcess.spawnSync(
		process.execPath,
		[NodePath.join(paths.worktree, 'scripts', 'dev-runner.ts'), 'fixture', fixture],
		{ cwd: paths.worktree, stdio: 'inherit', windowsHide: true },
	)
	if (result.status !== 0) throw new Error(`Fixture ${fixture} failed`)
	const runtime = JSON.parse(
		NodeFS.readFileSync(NodePath.join(paths.data, 'runtime.json'), 'utf8'),
	) as {
		apps: Array<{ name: string; tabUrl?: string }>
		cores: Array<{ url: string }>
		urls: { backend: string }
	}
	const tabUrl = runtime.apps[0]?.tabUrl
	if (!tabUrl) throw new Error('No App runs in this stack')
	const local = new URLSearchParams(new URL(tabUrl).hash.slice(1)).get('local')!
	const secret = new URL(local).pathname.split('/').findLast(Boolean)!
	replace = [
		[local, ORIGINS.local],
		[encodeURIComponent(local), encodeURIComponent(ORIGINS.local)],
		[runtime.urls.backend.replace(/\/$/, ''), ORIGINS.backend],
		...runtime.cores.map(
			(core, i) => [core.url.replace(/\/$/, ''), `https://core${i}.amberite.test`] as const,
		),
	]
	// The App serves each Core at `http://127.0.0.1:<port>/<secret>/core/<index>`.
	const coreProxy = new RegExp(`https?://127\\.0\\.0\\.1:\\d+/${secret}/core/`, 'g')
	const normalize = (text: string) => {
		let out = text.replace(coreProxy, ORIGINS.cores)
		for (const [from, to] of replace) out = out.split(from).join(to)
		return out
	}
	const appOrigin = new URL(tabUrl).origin

	const browser = await chromium.launch()
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
	let last = Date.now()
	page.on('request', () => {
		last = Date.now()
	})
	page.on('requestfinished', async (request: Request) => {
		last = Date.now()
		const url = request.url()
		if (url.startsWith(appOrigin) || !url.startsWith('http')) return
		const response = await request.response()
		// A redirect has no body; the request it leads to is recorded on its own.
		if (!response || (response.status() >= 300 && response.status() < 400)) return
		const type = response.headers()['content-type'] ?? ''
		// Fonts and images are assets the harness caches, not data.
		if (!/json|text/.test(type) && response.status() < 400 && type !== '') return
		exchanges.push({
			method: request.method(),
			url: normalize(url),
			body: request.postData() ? normalize(request.postData()!) : undefined,
			status: response.status(),
			type,
			response: normalize((await response.body()).toString('utf8')),
		})
	})
	page.on('websocket', (socket) => {
		if (socket.url().startsWith(appOrigin.replace(/^http/, 'ws'))) return
		// Normalized as http, which is how the bases it is matched against are written.
		const entry = {
			url: normalize(socket.url().replace(/^ws/, 'http')).replace(/^http/, 'ws'),
			frames: [] as Array<{ sent: boolean; data: string }>,
		}
		sockets.push(entry)
		const frame =
			(sent: boolean) =>
			({ payload }: { payload: string | Buffer }) => {
				last = Date.now()
				if (typeof payload === 'string') entry.frames.push({ sent, data: normalize(payload) })
			}
		socket.on('framesent', frame(true))
		socket.on('framereceived', frame(false))
	})
	const quiet = async () => {
		last = Date.now()
		while (Date.now() - last < QUIET_MS) await new Promise((r) => setTimeout(r, 200))
	}
	for (const path of pagePaths.length > 0 ? pagePaths : ['/']) {
		// `click:New server` clicks that text instead, for what a dialog loads.
		if (path.startsWith('click:')) {
			await page.getByText(path.slice('click:'.length), { exact: true }).first().click()
			await quiet()
			continue
		}
		const url = new URL(path, tabUrl)
		url.hash = new URL(tabUrl).hash
		await page.goto(url.href)
		await quiet()
	}
	await browser.close()
} finally {
	await held.release()
}

const answers: Record<string, Array<Record<string, unknown>>> = {}
const seen = new Set<string>()
const external: Record<string, { status: number; type: string; body: string }> = {}
const unmatched: Array<string> = []
for (const exchange of exchanges) {
	const located = locate(exchange.url)
	if (!located) {
		external[`${exchange.method} ${exchange.url}`] ??= {
			status: exchange.status,
			type: exchange.type,
			body: exchange.response,
		}
		continue
	}
	const found = match(located.host, exchange.method, located.rest)
	if (!found) {
		// The backend also answers Modrinth's own API, which the contracts do not declare.
		unmatched.push(`${exchange.method} ${exchange.url}`)
		external[`${exchange.method} ${exchange.url}`] ??= {
			status: exchange.status,
			type: exchange.type,
			body: exchange.response,
		}
		continue
	}
	const parsed = parse(exchange.response)
	const entry: Record<string, unknown> = {
		...(located.core === undefined ? {} : { core: located.core }),
		...(found.route.names.length > 0 ? { params: found.params } : {}),
		...(Object.keys(found.query).length > 0 ? { query: typed(found.query) } : {}),
		...(exchange.body === undefined ? {} : { body: parse(exchange.body) }),
		...(exchange.status >= 400
			? { status: exchange.status, error: parsed }
			: { answer: found.route.endpoint.response === 'empty' ? EMPTY : parsed }),
	}
	const input = JSON.stringify({ ...entry, answer: undefined, error: undefined, status: undefined })
	const key = `${found.route.key} ${input}`
	if (seen.has(key)) continue
	seen.add(key)
	;(answers[found.route.key] ??= []).push(entry)
}

const coreEvents: Record<number, Array<{ topic: unknown; send: Array<unknown> }>> = {}
let appEvents: Array<unknown> = []
for (const socket of sockets) {
	const located = locate(socket.url.replace(/^ws/, 'http'))
	if (located?.host === 'local') {
		if (appEvents.length === 0)
			appEvents = socket.frames.filter((f) => !f.sent).map((f) => parse(f.data))
		continue
	}
	if (located?.host !== 'core' || located.core === undefined) continue
	const list = (coreEvents[located.core] ??= [])
	let current: { topic: unknown; send: Array<unknown> } | undefined
	for (const frame of socket.frames) {
		const data = parse(frame.data)
		if (frame.sent) {
			const message = data as { type?: string; topic?: unknown }
			if (message.type !== 'subscribe') continue
			const known = list.find((t) => JSON.stringify(t.topic) === JSON.stringify(message.topic))
			current = known ? undefined : { topic: message.topic, send: [] }
			if (current) list.push(current)
		} else current?.send.push(data)
	}
}

// Every world starts with telemetry off: a production build otherwise loads analytics.
for (const entry of answers['app.settings.getSettings'] ?? []) {
	const settings = entry.answer
	if (typeof settings === 'object' && settings !== null && 'telemetry' in settings) {
		settings.telemetry = false
	}
}
const world = {
	// As if a person came back a while after the fixture made everything.
	now: Math.round((Date.now() + 90 * 60_000) / 60_000) * 60_000,
	answers,
	external,
	appEvents,
	coreEvents,
}
const file = NodePath.join(here, 'worlds', `${name}.ts`)
NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
NodeFS.writeFileSync(
	file,
	[
		`// Seeded from the ${fixture} fixture by seed.ts. Edit it by hand from here on.`,
		'',
		"import type { World } from '../world.ts'",
		'',
		`export default ${JSON.stringify(world, null, '\t').replaceAll(JSON.stringify(EMPTY), 'undefined')} satisfies World`,
		'',
	].join('\n'),
)
console.log(`[seed] wrote ${file}: ${exchanges.length} answers, ${sockets.length} sockets`)
if (unmatched.length > 0)
	console.log(
		`[seed] kept as external, no route declared:\n  ${[...new Set(unmatched)].join('\n  ')}`,
	)

function parse(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return text
	}
}

/** A query's values as their types: the URL only carries strings. */
function typed(query: Record<string, string>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(query).map(([key, value]) => [
			key,
			/^-?\d+(\.\d+)?$/.test(value)
				? Number(value)
				: value === 'true'
					? true
					: value === 'false'
						? false
						: value,
		]),
	)
}
