#!/usr/bin/env node

// `vp run parity [options] [state name filters...]`: drives the old UI and the new one through
// every state in `states.ts` on this checkout's dev stack and fails on any difference in pixels,
// render tree, accessibility tree, requests, animations or page errors.
//
//   --self-test     old against old: every difference is the harness's own nondeterminism.
//   --sensitivity   old against old with one small change planted per state; each must be caught.
//   --new <origin>  the new UI's dev server, when one already runs; otherwise this starts one.
//   --keep-fixture  use the stack's data as it is for the first fixture instead of applying it.
//
// Captures and a report go to `.data/parity/<run>/`.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeNet from 'node:net'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { type Browser, chromium } from 'playwright'

import { holdStack, resolveWorktreePaths } from '../../../scripts/dev-runner.ts'
import { compare, type Difference } from './compare.ts'
import { externalCache } from './external.ts'
import { describeStep, run as runStep, type State } from './flow.ts'
import { propertyNames } from './page.ts'
import { PERTURBATIONS } from './perturb.ts'
import { writeReport } from './report.ts'
import { type Capture, Session, type Side } from './session.ts'
import { STATES } from './states.ts'

interface Mode {
	readonly name: 'parity' | 'self-test' | 'sensitivity'
	/** What the second side of each pair is. */
	readonly against: Side
}

export interface CaptureResult {
	readonly label: string
	readonly differences: ReadonlyArray<Difference>
	readonly notes: ReadonlyArray<Difference>
	readonly differentPixels: number
	readonly warnings: ReadonlyArray<string>
	readonly files: { readonly old: string; readonly new: string; readonly diff?: string }
}

export interface StateResult {
	readonly name: string
	/** The state cannot run on the old UI, so it proves nothing until it is fixed. */
	readonly invalid?: string
	/** For --sensitivity: the change that was planted. */
	readonly planted?: string
	readonly captures: ReadonlyArray<CaptureResult>
	readonly passed: boolean
}

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const flag = (name: string) => {
	const index = args.indexOf(name)
	if (index === -1) return false
	args.splice(index, 1)
	return true
}
const option = (name: string) => {
	const index = args.indexOf(name)
	if (index === -1) return undefined
	const [, value] = args.splice(index, 2)
	return value
}
const mode: Mode = flag('--self-test')
	? { name: 'self-test', against: 'old' }
	: flag('--sensitivity')
		? { name: 'sensitivity', against: 'old' }
		: { name: 'parity', against: 'new' }
const keepFixture = flag('--keep-fixture')
let newOrigin = option('--new')
const filters = args
const states = STATES.filter(
	(state) => filters.length === 0 || filters.some((filter) => state.name.includes(filter)),
)
if (states.length === 0) throw new Error(`No state matches ${filters.join(' ')}`)
const names = new Set<string>()
for (const state of STATES) {
	if (names.has(state.name)) throw new Error(`Two states are named ${state.name}`)
	names.add(state.name)
}

const paths = resolveWorktreePaths()
const held = await holdStack(paths)
const runtimeFile = NodePath.join(paths.data, 'runtime.json')
const readRuntime = () =>
	JSON.parse(NodeFS.readFileSync(runtimeFile, 'utf8')) as {
		apps: Array<{ name: string; tabUrl?: string }>
		cores: Array<{ url: string }>
		urls: { backend: string }
	}
const runDir = NodePath.join(
	paths.data,
	'parity',
	`${new Date().toISOString().replace(/[:.]/g, '-')}-${mode.name}`,
)
NodeFS.mkdirSync(runDir, { recursive: true })
const external = externalCache(NodePath.join(paths.data, 'parity', 'external'))

let newServer: NodeChildProcess.ChildProcess | undefined
let browser: Browser | undefined
const results: Array<StateResult> = []
try {
	if (mode.against === 'new' && !newOrigin) {
		;({ origin: newOrigin, child: newServer } = await startNewUi())
	}
	// Software rendering with every raster shortcut off: a layer an animation left behind otherwise
	// antialiases an edge differently from one drawn in place, with the same layout.
	browser = await chromium.launch({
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
	const scratch = await (await browser.newContext()).newPage()
	let applied: string | undefined = keepFixture ? states[0]!.fixture : undefined
	const apply = (fixture: string) => {
		console.log(`[parity] applying fixture ${fixture}`)
		const result = NodeChildProcess.spawnSync(
			process.execPath,
			[NodePath.join(paths.worktree, 'scripts', 'dev-runner.ts'), 'fixture', fixture],
			{ cwd: paths.worktree, stdio: 'inherit', windowsHide: true },
		)
		if (result.status !== 0) throw new Error(`Fixture ${fixture} failed`)
		applied = fixture
	}
	// States that only read share one fixture; a writing state gets one per side.
	const ordered = [...states].sort((a, b) => a.fixture.localeCompare(b.fixture))
	for (const state of ordered) {
		if (applied !== state.fixture) apply(state.fixture)
		console.log(`[parity] ${state.name}`)
		const first = await drive(state, 'old')
		const seconds =
			mode.name === 'sensitivity'
				? PERTURBATIONS.map((planted) => ({ planted }))
				: [{ planted: undefined }]
		for (const { planted } of seconds) {
			if (state.writes) apply(state.fixture)
			const second = await drive(state, mode.against, planted?.script)
			const result = await judge(state, first, second, scratch, planted?.name)
			results.push(result)
			log(result)
		}
		if (state.writes) applied = undefined
	}
} finally {
	await browser?.close()
	newServer?.kill()
	await held.release()
}

function log(result: StateResult): void {
	const head = `[parity]   ${result.planted ? `[${result.planted}] ` : ''}`
	if (result.invalid) return console.log(`${head}INVALID: ${result.invalid}`)
	if (result.passed) return console.log(`${head}pass`)
	if (result.planted) return console.log(`${head}FAIL: the planted change was not caught`)
	const lines = result.captures.flatMap((c) =>
		c.differences.length === 0
			? []
			: [
					`    ${c.label}`,
					...c.differences.slice(0, 8).map((d) => `      ${d.kind}: ${d.message}`),
				],
	)
	console.log([`${head}FAIL`, ...lines].join('\n'))
}

const report = writeReport(runDir, mode.name, results)
const failed = results.filter((result) => !result.passed)
console.log(
	`[parity] ${mode.name}: ${results.length - failed.length}/${results.length} passed. Report: ${report}`,
)
process.exitCode = failed.length > 0 ? 1 : 0

interface Driven {
	readonly captures: ReadonlyArray<Capture>
	readonly properties: ReadonlyArray<string>
	readonly failure?: string
}

/** Runs `state` on one side, capturing after it opens and after every step. */
async function drive(state: State, side: Side, perturb?: string): Promise<Driven> {
	const runtime = readRuntime()
	const tabUrl = runtime.apps.find((app) => app.name === state.app)?.tabUrl
	if (!tabUrl) throw new Error(`No App named ${state.app} runs in this stack`)
	const local = new URLSearchParams(new URL(tabUrl).hash.slice(1)).get('local')!
	const session = await Session.open({
		browser: browser!,
		side,
		tabUrl,
		newUiOrigin: newOrigin ?? '',
		external,
		replace: [
			[local, '<local>'],
			[encodeURIComponent(local), '<local>'],
			[runtime.urls.backend, '<backend>'],
			...runtime.cores.map((core, i) => [core.url, `<core:${i + 1}>`] as const),
		],
		...(perturb ? { perturb } : {}),
	})
	const captures: Array<Capture> = []
	try {
		await session.goto(state.path)
		captures.push(await session.capture('00 open'))
		for (const [index, step] of (state.steps ?? []).entries()) {
			await runStep(
				session.page,
				step,
				(path) => session.goto(path),
				(ms) => session.tick(ms),
			)
			await session.settle()
			captures.push(
				await session.capture(`${String(index + 1).padStart(2, '0')} ${describeStep(step)}`),
			)
		}
		return { captures, properties: await session.page.evaluate(propertyNames) }
	} catch (error) {
		return {
			captures,
			properties: [],
			failure: error instanceof Error ? error.message : String(error),
		}
	} finally {
		await session.close()
	}
}

async function judge(
	state: State,
	first: Driven,
	second: Driven,
	scratch: import('playwright').Page,
	planted?: string,
): Promise<StateResult> {
	const folder = planted ? `${state.name}--${planted.replace(/[^a-z0-9]+/gi, '-')}` : state.name
	const dir = NodePath.join(runDir, folder)
	NodeFS.mkdirSync(dir, { recursive: true })
	if (first.failure) {
		return { name: state.name, invalid: first.failure, captures: [], passed: false }
	}
	const captures: Array<CaptureResult> = []
	for (const [index, a] of first.captures.entries()) {
		const b = second.captures[index]
		const slug = a.label.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)
		const files = { old: `${folder}/${slug}.old.png`, new: `${folder}/${slug}.new.png` }
		NodeFS.writeFileSync(NodePath.join(runDir, files.old), a.png)
		if (!b) {
			captures.push({
				label: a.label,
				differences: [
					{ kind: 'page', message: `the step failed: ${second.failure ?? 'no capture'}` },
				],
				notes: [],
				differentPixels: 0,
				warnings: a.warnings,
				files,
			})
			break
		}
		NodeFS.writeFileSync(NodePath.join(runDir, files.new), b.png)
		// A load's own transitions race the router and the first answers even between two runs of
		// the old UI, so only a step's are compared. What the load ends on is compared in full.
		const result = await compare(scratch, first.properties, a, b, { animations: index > 0 })
		let diff: string | undefined
		if (result.diffPng) {
			diff = `${folder}/${slug}.diff.png`
			NodeFS.writeFileSync(NodePath.join(runDir, diff), result.diffPng)
		}
		NodeFS.writeFileSync(
			NodePath.join(dir, `${slug}.json`),
			JSON.stringify({ old: { ...a, png: undefined }, new: { ...b, png: undefined } }),
		)
		captures.push({
			label: a.label,
			differences: result.differences,
			notes: result.notes,
			differentPixels: result.differentPixels,
			warnings: [...a.warnings, ...b.warnings],
			files: { ...files, ...(diff ? { diff } : {}) },
		})
	}
	const differs =
		captures.some((capture) => capture.differences.length > 0) || second.failure !== undefined
	// A planted change passes only when it is caught.
	const passed = planted ? differs : !differs
	return { name: state.name, captures, passed, ...(planted ? { planted } : {}) }
}

/** Starts the new UI's dev server on a free port, and resolves once it serves the page. */
async function startNewUi(): Promise<{ origin: string; child: NodeChildProcess.ChildProcess }> {
	const port = await new Promise<number>((resolve) => {
		const server = NodeNet.createServer()
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address() as NodeNet.AddressInfo
			server.close(() => resolve(port))
		})
	})
	const child = NodeChildProcess.spawn('vp', ['dev', '--port', String(port), '--strictPort'], {
		cwd: NodePath.join(here, '..'),
		shell: true,
		stdio: 'ignore',
		windowsHide: true,
	})
	const origin = `http://127.0.0.1:${port}`
	for (let tries = 0; tries < 240; tries++) {
		try {
			if ((await fetch(origin)).ok) return { origin, child }
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 250))
	}
	child.kill()
	throw new Error('The new UI dev server did not start')
}
