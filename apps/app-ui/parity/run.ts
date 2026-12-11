#!/usr/bin/env node

// `vp run parity [options] [state name filters...]`: drives every state in `states/` twice on the
// old UI and once on the new one, both built statically and answered by the fake from the state's
// world, and fails on any difference in pixels, render tree, accessibility tree, storage, side
// effects, requests, animations or errors. The new UI must match one of the two old runs in each
// of those; where the two old runs already disagree, the report says so. No dev stack runs.
//
//   --self-test     a third old run in place of the new UI: every failure is the harness's own.
//   --sensitivity   old runs with one small change planted per state; each must be caught.
//   --final         judges every page state on the whole window too: the gate once the shell lands.
//   --scrape        explores the old UI from each state instead, and prints the states that cover
//                   the most of it, ready for `states/` (see `scrape.ts`). `--budget <tabs>`,
//                   `--depth <clicks>` and `--pick <states>` bound it.
//
// The machine's parity server does the driving (see `server.ts`), so runs from every checkout go at
// once on one browser. Captures and a report go to `.data/parity/<run>/`.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeHttp from 'node:http'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { resolveWorktreePaths } from '../../../scripts/dev-runner.ts'
import { harnessVersion, machineCache, newBuild, oldBuild, pruneMachineCache } from './builds.ts'
import type { Mode, RunRequest } from './engine.ts'
import type { State } from './flow.ts'
import type { ScrapeRequest } from './scrape.ts'
import { bundleFake } from './fake/bundle.ts'

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const flag = (name: string) => {
	const index = args.indexOf(name)
	if (index === -1) return false
	args.splice(index, 1)
	return true
}
const option = (name: string, fallback: number) => {
	const index = args.indexOf(name)
	if (index === -1) return fallback
	const [, value] = args.splice(index, 2)
	return Number(value)
}
const scraping = flag('--scrape')
const budget = option('--budget', 40)
const depth = option('--depth', 2)
const most = option('--pick', 10)
const mode: Mode = flag('--self-test')
	? 'self-test'
	: flag('--sensitivity')
		? 'sensitivity'
		: 'parity'
const final = flag('--final')
const filters = args
// One file per feature, so units add states without touching each other's.
const statesDir = NodePath.join(here, 'states')
const STATES: Array<State> = []
for (const file of NodeFS.readdirSync(statesDir)
	.filter((name) => name.endsWith('.ts'))
	.sort()) {
	const loaded: { default: ReadonlyArray<State> } = await import(
		NodeURL.pathToFileURL(NodePath.join(statesDir, file)).href
	)
	STATES.push(
		...loaded.default.map((state) => (final ? { ...state, area: 'window' as const } : state)),
	)
}
const states = STATES.filter(
	(state) => filters.length === 0 || filters.some((filter) => state.name.includes(filter)),
)
if (states.length === 0) throw new Error(`No state matches ${filters.join(' ')}`)
const names = new Set<string>()
for (const state of STATES) {
	if (names.has(state.name)) throw new Error(`Two states are named ${state.name}`)
	names.add(state.name)
}

pruneMachineCache()
const paths = resolveWorktreePaths()
const runDir = NodePath.join(
	paths.data,
	'parity',
	`${new Date().toISOString().replace(/[:.]/g, '-')}-${scraping ? 'scrape' : mode}`,
)
const fakeCode = await bundleFake()
const body: RunRequest | ScrapeRequest = scraping
	? {
			roots: states,
			runDir,
			oldBuild: await oldBuild(paths.worktree),
			fakeCode,
			budget,
			depth,
			pick: most,
		}
	: {
			mode,
			states,
			runDir,
			builds: {
				old: await oldBuild(paths.worktree),
				...(mode === 'parity' ? { new: await newBuild(paths.worktree, paths.data) } : {}),
			},
			fakeCode,
		}

// Plain HTTP: `fetch` gives up on a response that goes quiet for five minutes, and a run can.
const response = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
	const port = serverPort()
	void port.then((port) =>
		NodeHttp.request(
			{ host: '127.0.0.1', port, path: `/${scraping ? 'scrape' : 'run'}`, method: 'POST' },
			resolve,
		)
			.on('error', reject)
			.end(JSON.stringify(body)),
	)
	port.catch(reject)
})
let outcome: { failed: number; total: number; report: string } | undefined
let pending = ''
response.setEncoding('utf8')
for await (const chunk of response) {
	pending += chunk
	const lines = pending.split('\n')
	pending = lines.pop()!
	for (const line of lines) {
		if (line.startsWith('RESULT ')) outcome = JSON.parse(line.slice('RESULT '.length))
		else console.log(line)
	}
}
if (!outcome) throw new Error('The parity server ended the run without a result')
console.log(
	scraping
		? `[parity] scrape written to ${outcome.report}`
		: `[parity] ${mode}: ${outcome.total - outcome.failed}/${outcome.total} passed. Report: ${outcome.report}`,
)
process.exitCode = outcome.failed > 0 ? 1 : 0

/**
 * The port of the server for this harness's code, started if none answers. A checkout with other
 * harness code gets its own server, so a change to the harness never runs on an old one.
 */
async function serverPort(): Promise<number> {
	const info = machineCache('server', `${harnessVersion()}.json`)
	try {
		const { port }: { port: number } = JSON.parse(NodeFS.readFileSync(info, 'utf8'))
		if ((await fetch(`http://127.0.0.1:${port}/ping`)).ok) return port
	} catch {}
	NodeFS.mkdirSync(NodePath.dirname(info), { recursive: true })
	const script = NodePath.join(here, 'server.ts')
	if (process.platform === 'win32') {
		// Started with its own hidden console: a detached process has none, and Chromium's helpers
		// then each open a visible one. Tied to this console instead, it would die with this run.
		const quote = (text: string) => `'${text.replace(/'/g, "''")}'`
		NodeChildProcess.spawnSync(
			'powershell',
			[
				'-NoProfile',
				'-Command',
				`Start-Process -WindowStyle Hidden -FilePath ${quote(process.execPath)} -ArgumentList ${quote(`"${script}" "${info}"`)}`,
			],
			{ stdio: 'ignore', windowsHide: true },
		)
	} else {
		NodeChildProcess.spawn(process.execPath, [script, info], {
			detached: true,
			stdio: 'ignore',
		}).unref()
	}
	for (let tries = 0; tries < 1200; tries++) {
		try {
			const { port }: { port: number } = JSON.parse(NodeFS.readFileSync(info, 'utf8'))
			if ((await fetch(`http://127.0.0.1:${port}/ping`)).ok) return port
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	throw new Error(`The parity server did not start; see ${machineCache('server')}`)
}
