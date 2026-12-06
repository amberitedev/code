#!/usr/bin/env node

// `vp run parity [options] [state name filters...]`: drives every state in `states.ts` on this
// checkout's dev stack, twice on the old UI and once on the new one, and fails on any difference
// in pixels, render tree, accessibility tree, storage, side effects, requests, animations or
// errors. The new UI must match one of the two old runs in each of those; where the two old runs
// already disagree, the report says so. Every side runs on the same data, one after the other, so
// a state must leave the data as it found it.
//
//   --self-test     a third old run in place of the new UI: every failure is the harness's own.
//   --sensitivity   old runs with one small change planted per state; each must be caught.
//   --new <origin>  the new UI's dev server, when one already runs; otherwise this starts one.
//   --keep-fixture  use the stack's data as it is for the first fixture instead of applying it.
//
// Captures and a report go to `.data/parity/<run>/`.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeNet from 'node:net'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { type Browser, chromium, type Page } from 'playwright'

import { holdStack, resolveWorktreePaths } from '../../../scripts/dev-runner.ts'
import { compare, type Comparison, type Difference, type Kind } from './compare.ts'
import { externalCache } from './external.ts'
import { describeStep, run as runStep, type State } from './flow.ts'
import { PERTURBATIONS } from './perturb.ts'
import { writeReport } from './report.ts'
import { type Capture, Session, type Side, SLICE_MS } from './session.ts'
import { STATES } from './states.ts'

export interface CaptureResult {
	readonly label: string
	readonly differences: ReadonlyArray<Difference>
	/** Where the two old runs disagree with each other, so either answer passes. */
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

/** Virtual time after a step at which a capture sees it mid-motion. */
const MOTION_SLICES = 2
/** The page's clock starts this long after the fixture was applied, as if a person came back. */
const EPOCH_AFTER_FIXTURE_MS = 90 * 60_000
const DEFAULT_VIEWPORT = { width: 1280, height: 800 }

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
const mode = flag('--self-test') ? 'self-test' : flag('--sensitivity') ? 'sensitivity' : 'parity'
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
	`${new Date().toISOString().replace(/[:.]/g, '-')}-${mode}`,
)
NodeFS.mkdirSync(runDir, { recursive: true })
const external = externalCache(NodePath.join(paths.data, 'parity', 'external'))

let newServer: NodeChildProcess.ChildProcess | undefined
let browser: Browser | undefined
const results: Array<StateResult> = []
try {
	if (mode === 'parity' && !newOrigin) {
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
	const ordered = [...states].sort((a, b) => a.fixture.localeCompare(b.fixture))
	for (const state of ordered) {
		if (applied !== state.fixture) apply(state.fixture)
		console.log(`[parity] ${state.name}`)
		const a = await drive(state, 'old')
		const b = await drive(state, 'old')
		const seconds =
			mode === 'sensitivity'
				? PERTURBATIONS.map((planted) => ({ side: 'old' as const, planted }))
				: [{ side: mode === 'parity' ? ('new' as const) : ('old' as const), planted: undefined }]
		for (const { side, planted } of seconds) {
			const n = await drive(state, side, planted?.script)
			const result = await judge(state, a, b, n, scratch, planted?.name)
			results.push(result)
			log(result)
		}
	}
} finally {
	await browser?.close()
	newServer?.kill()
	await held.release()
}

const report = writeReport(runDir, mode, results)
const failed = results.filter((result) => !result.passed)
console.log(
	`[parity] ${mode}: ${results.length - failed.length}/${results.length} passed. Report: ${report}`,
)
process.exitCode = failed.length > 0 ? 1 : 0

function log(result: StateResult): void {
	const head = `[parity]   ${result.planted ? `[${result.planted}] ` : ''}`
	if (result.invalid) return console.log(`${head}INVALID: ${result.invalid}`)
	const noisy = new Set(result.captures.flatMap((c) => c.notes.map((d) => d.kind)))
	if (noisy.size > 0 && !result.planted) {
		console.log(`${head}the two old runs differ in ${[...noisy].join(', ')}; see the report`)
	}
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

interface Driven {
	readonly captures: ReadonlyArray<Capture>
	readonly properties: ReadonlyArray<string>
	readonly failure?: string
}

/** Runs `state` on one side, capturing after it opens, and mid-motion and after every step. */
async function drive(state: State, side: Side, perturb?: string): Promise<Driven> {
	const runtime = readRuntime()
	const tabUrl = runtime.apps.find((app) => app.name === state.app)?.tabUrl
	if (!tabUrl) throw new Error(`No App named ${state.app} runs in this stack`)
	const local = new URLSearchParams(new URL(tabUrl).hash.slice(1)).get('local')!
	const secret = new URL(local).pathname.split('/').findLast(Boolean)!
	const session = await Session.open({
		browser: browser!,
		side,
		tabUrl,
		newUiOrigin: newOrigin ?? '',
		external,
		replace: [
			[local, '<local>'],
			[encodeURIComponent(local), '<local>'],
			// The App serves its Cores' traffic on other ports, behind the same secret.
			[secret, '<secret>'],
			[runtime.urls.backend, '<backend>'],
			...runtime.cores.map((core, i) => [core.url, `<core:${i + 1}>`] as const),
		],
		// Fixtures date what they make from when they run, so the clock follows them.
		epoch: NodeFS.statSync(paths.stack).mtimeMs + EPOCH_AFTER_FIXTURE_MS,
		viewport: state.viewport ?? DEFAULT_VIEWPORT,
		...(perturb ? { perturb } : {}),
	})
	const captures: Array<Capture> = []
	let properties: ReadonlyArray<string> = []
	try {
		await session.goto(state.path)
		properties = await session.page.evaluate(() => window.__parity.propertyNames())
		captures.push(await session.capture('00 open'))
		for (const [index, step] of (state.steps ?? []).entries()) {
			const label = `${String(index + 1).padStart(2, '0')} ${describeStep(step)}`
			await runStep(session.page, step, {
				goto: (path) => session.goto(path),
				reload: () => session.reload(),
				tick: (ms) => session.tick(ms),
			})
			await session.pass(MOTION_SLICES)
			captures.push(await session.capture(`${label} @${MOTION_SLICES * SLICE_MS}ms`))
			await session.settle()
			captures.push(await session.capture(label))
		}
		return { captures, properties }
	} catch (error) {
		return { captures, properties, failure: error instanceof Error ? error.message : String(error) }
	} finally {
		await session.close()
	}
}

/**
 * Passes each capture when, for every kind of difference, `n` matches at least one of the two old
 * runs. A kind the old runs disagree on is noted, since either of their answers passes.
 */
async function judge(
	state: State,
	a: Driven,
	b: Driven,
	n: Driven,
	scratch: Page,
	planted?: string,
): Promise<StateResult> {
	const folder = planted ? `${state.name}--${planted.replace(/[^a-z0-9]+/gi, '-')}` : state.name
	const dir = NodePath.join(runDir, folder)
	NodeFS.mkdirSync(dir, { recursive: true })
	const base = { name: state.name, ...(planted ? { planted } : {}) }
	if (a.failure || b.failure) {
		return { ...base, invalid: (a.failure ?? b.failure)!, captures: [], passed: false }
	}
	if (a.captures.length !== b.captures.length) {
		return {
			...base,
			invalid: 'the two old runs took different steps',
			captures: [],
			passed: false,
		}
	}
	const captures: Array<CaptureResult> = []
	for (const [index, oldA] of a.captures.entries()) {
		const oldB = b.captures[index]!
		const other = n.captures[index]
		const slug = oldA.label.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)
		const files = { old: `${folder}/${slug}.old.png`, new: `${folder}/${slug}.new.png` }
		NodeFS.writeFileSync(NodePath.join(runDir, files.old), oldA.png)
		if (!other) {
			captures.push({
				label: oldA.label,
				differences: [{ kind: 'page', message: `the step failed: ${n.failure ?? 'no capture'}` }],
				notes: [],
				differentPixels: 0,
				warnings: oldA.warnings,
				files,
			})
			break
		}
		NodeFS.writeFileSync(NodePath.join(runDir, files.new), other.png)
		const vsA = await compare(scratch, a.properties, oldA, other)
		const vsB = await compare(scratch, a.properties, oldB, other)
		const noise = await compare(scratch, a.properties, oldA, oldB)
		const differences: Array<Difference> = [
			...oldA.problems.map((message) => ({ kind: 'page' as const, message: `old: ${message}` })),
			...oldB.problems.map((message) => ({ kind: 'page' as const, message: `old: ${message}` })),
			...other.problems.map((message) => ({ kind: 'page' as const, message })),
		]
		let closest: Comparison | undefined
		for (const kind of kinds(vsA, vsB)) {
			const fromA = vsA.differences.filter((d) => d.kind === kind)
			const fromB = vsB.differences.filter((d) => d.kind === kind)
			if (fromA.length === 0 || fromB.length === 0) continue
			const nearer = fromA.length <= fromB.length ? vsA : vsB
			if (kind === 'pixels') closest = nearer
			differences.push(...(nearer === vsA ? fromA : fromB))
		}
		let diff: string | undefined
		if (closest?.diffPng) {
			diff = `${folder}/${slug}.diff.png`
			NodeFS.writeFileSync(NodePath.join(runDir, diff), closest.diffPng)
		}
		NodeFS.writeFileSync(
			NodePath.join(dir, `${slug}.json`),
			JSON.stringify({ old: { ...oldA, png: undefined }, new: { ...other, png: undefined } }),
		)
		captures.push({
			label: oldA.label,
			differences,
			notes: [
				...noise.differences.map((d) => ({ ...d, message: `old runs differ: ${d.message}` })),
				...(vsA.notes.length <= vsB.notes.length ? vsA.notes : vsB.notes),
			],
			differentPixels: closest?.differentPixels ?? 0,
			warnings: [...oldA.warnings, ...other.warnings],
			files: { ...files, ...(diff ? { diff } : {}) },
		})
	}
	const differs =
		captures.some((capture) => capture.differences.length > 0) || n.failure !== undefined
	// A planted change passes only when it is caught.
	return { ...base, captures, passed: planted ? differs : !differs }
}

function kinds(...comparisons: ReadonlyArray<Comparison>): Set<Kind> {
	return new Set(comparisons.flatMap((c) => c.differences.map((d) => d.kind)))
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
