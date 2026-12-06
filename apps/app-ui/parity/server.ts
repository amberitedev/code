#!/usr/bin/env node

// The machine's parity server: one Chromium shared by every checkout, each run in its own tabs at
// the same time, so a run costs a tab instead of a browser and a harness. `run.ts` starts it when
// none answers; it exits once it has had nothing to do for IDLE_MS.
//
//   node server.ts <info file>   writes { port, pid } there once it listens. When another server
//                                already holds the lock, it leaves that one running and exits.

import * as NodeFS from 'node:fs'
import * as NodeHttp from 'node:http'
import * as NodeOS from 'node:os'

import { chromium } from 'playwright'

import { type RunRequest, runStates, type Tabs } from './engine.ts'
import { scrape, type ScrapeRequest } from './scrape.ts'

const IDLE_MS = 10 * 60_000
/** About what a tab of either UI takes at its peak, with its share of the browser. */
const TAB_BYTES = 300 * 2 ** 20
/** Left free for everything else on the machine. */
const RESERVE_BYTES = 512 * 2 ** 20
/** How long a new tab takes to show up in the machine's free memory. */
const RAMP_MS = 5_000

const [, , info = ''] = process.argv
if (!info) throw new Error('Usage: server.ts <info file>')
// Nobody reads this process's console, so its errors go next to its info file.
process.on('uncaughtException', (error) => {
	NodeFS.appendFileSync(
		info.replace(/\.json$/, '.log'),
		`${error.stack ?? error.message}
`,
	)
	process.exit(1)
})
// Clients that start at once each start a server; the lock lets one of them run.
const lock = `${info}.lock`
if (!claim()) process.exit(0)

// Software rendering with every raster shortcut off: a layer an animation left behind otherwise
// antialiases an edge differently from one drawn in place, with the same layout.
const browser = await chromium.launch({
	args: [
		'--disable-gpu',
		'--disable-lcd-text',
		'--force-color-profile=srgb',
		'--disable-partial-raster',
		'--disable-composited-antialiasing',
		'--disable-threaded-animation',
		'--disable-checker-imaging',
	],
})
browser.on('disconnected', () => {
	NodeFS.appendFileSync(info.replace(/\.json$/, '.log'), 'The browser closed or crashed\n')
	process.exit(1)
})
const tabs = machineTabs()

let active = 0
let idle: ReturnType<typeof setTimeout> | undefined
const rest = () => {
	clearTimeout(idle)
	if (active === 0) idle = setTimeout(() => void shutdown(), IDLE_MS)
}

const server = NodeHttp.createServer((request, response) => {
	if (request.method === 'GET' && request.url === '/ping') return response.end('ok')
	if (request.method !== 'POST' || (request.url !== '/run' && request.url !== '/scrape')) {
		response.statusCode = 404
		return response.end()
	}
	const chunks: Array<Buffer> = []
	request.on('data', (chunk: Buffer) => chunks.push(chunk))
	request.on('end', async () => {
		active++
		clearTimeout(idle)
		response.writeHead(200, { 'content-type': 'text/plain' })
		// A client gives up on a response whose headers have not come in minutes.
		response.flushHeaders()
		try {
			// Sent by `run.ts` from the same checkout's code.
			const body = Buffer.concat(chunks).toString('utf8')
			const print = (line: string) => response.write(`${line}\n`)
			if (request.url === '/scrape') {
				const scraped: ScrapeRequest = JSON.parse(body)
				const report = await scrape(browser, tabs, scraped, print)
				response.end(`RESULT ${JSON.stringify({ failed: 0, total: 0, report })}\n`)
				return
			}
			const run: RunRequest = JSON.parse(body)
			const summary = await runStates(browser, tabs, run, print)
			const failed = summary.results.filter((result) => !result.passed).length
			response.end(
				`RESULT ${JSON.stringify({ failed, total: summary.results.length, report: summary.report })}\n`,
			)
		} catch (error) {
			response.end(
				`ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
			)
		} finally {
			active--
			rest()
		}
	})
})

server.listen(0, '127.0.0.1', () => {
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port')
	NodeFS.writeFileSync(info, JSON.stringify({ port: address.port, pid: process.pid }))
	rest()
})

async function shutdown(): Promise<void> {
	server.close()
	await browser.close()
	NodeFS.rmSync(info, { force: true })
	NodeFS.rmSync(lock, { force: true })
	process.exit(0)
}

function claim(): boolean {
	try {
		NodeFS.writeFileSync(lock, String(process.pid), { flag: 'wx' })
		return true
	} catch {}
	const holder = Number(NodeFS.readFileSync(lock, 'utf8'))
	try {
		process.kill(holder, 0)
		return false
	} catch {
		// Its server died without cleaning up.
		NodeFS.rmSync(lock, { force: true })
		return claim()
	}
}

/**
 * Every run on the machine shares one set of tabs. A tab opens while the machine has memory for it
 * and always when none is open, so a run on a full machine is slow instead of crashing the browser.
 */
function machineTabs(): Tabs {
	let open = 0
	/** When each recent tab opened: its memory is not taken yet, so it is counted here. */
	const opened: Array<number> = []
	const waiting: Array<() => void> = []
	let retry: ReturnType<typeof setTimeout> | undefined
	const room = () => {
		while (opened.length > 0 && Date.now() - opened[0]! > RAMP_MS) opened.shift()
		return open === 0 || NodeOS.freemem() - TAB_BYTES * (opened.length + 1) > RESERVE_BYTES
	}
	const admit = () => {
		while (waiting.length > 0 && room()) {
			open++
			opened.push(Date.now())
			waiting.shift()!()
		}
		// Memory frees up without a tab closing too.
		clearTimeout(retry)
		if (waiting.length > 0) retry = setTimeout(admit, 1_000)
	}
	return async (task) => {
		await new Promise<void>((resolve) => {
			waiting.push(resolve)
			admit()
		})
		try {
			return await task()
		} finally {
			open--
			admit()
		}
	}
}
