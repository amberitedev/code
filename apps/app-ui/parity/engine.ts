// Drives states on both UIs and judges them: the work behind `vp run parity`, run inside the
// machine's parity server so every checkout shares one browser.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeZlib from 'node:zlib'

import type { Browser, BrowserContext, Page } from 'playwright'

import { harnessVersion, machineCache, readBuild, used } from './builds.ts'
import { compare, type Comparison, type Difference, type Kind } from './compare.ts'
import { type ExternalCache, externalCache } from './external.ts'
import { fakeScript } from './fake/bundle.ts'
import { describeStep, run as runStep, type State } from './flow.ts'
import { type Perturbation, perturbations } from './perturb.ts'
import { writeReport } from './report.ts'
import {
	type Area,
	type Capture,
	Session,
	type Side,
	SLICE_MS,
	type StaticFile,
} from './session.ts'

export type Mode = 'parity' | 'self-test' | 'sensitivity'

/** Everything one run needs, sent by the client in the checkout that asked for it. */
export interface RunRequest {
	readonly mode: Mode
	readonly states: ReadonlyArray<State>
	/** Where captures and the report go. */
	readonly runDir: string
	readonly builds: { readonly old: string; readonly new?: string }
	/** The checkout's fake, from `bundleFake`. */
	readonly fakeCode: string
}

export interface RunSummary {
	readonly results: ReadonlyArray<StateResult>
	readonly report: string
}

interface Run {
	readonly browser: Browser
	readonly request: RunRequest
	readonly files: Record<Side, ReadonlyMap<string, StaticFile>>
	readonly external: ExternalCache
	/** A page to diff screenshots in, opened only once two of them differ. */
	readonly scratch: () => Promise<Page>
	readonly tabs: Tabs
}

interface CaptureResult {
	readonly label: string
	readonly differences: ReadonlyArray<Difference>
	/** Where the two old runs disagree with each other, so either answer passes, and what was masked. */
	readonly notes: ReadonlyArray<Difference>
	readonly differentPixels: number
	readonly warnings: ReadonlyArray<string>
	readonly files: { readonly old: string; readonly new: string; readonly diff?: string }
}

export interface StateResult {
	readonly name: string
	readonly area: Area
	/** The state cannot run on the old UI, so it proves nothing until it is fixed. */
	readonly invalid?: string
	/** For --sensitivity: the change that was planted. */
	readonly planted?: string
	/** The planted change is outside the judged area, so it passes only when it is not caught. */
	readonly outside?: boolean
	readonly captures: ReadonlyArray<CaptureResult>
	readonly passed: boolean
}

/** Virtual time after a step at which a capture sees it mid-motion. */
const MOTION_SLICES = 2
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 }

/** Runs a task that holds a browser tab once the machine has room for one. */
export type Tabs = <T>(task: () => Promise<T>) => Promise<T>

export async function runStates(
	browser: Browser,
	tabs: Tabs,
	request: RunRequest,
	print: (line: string) => void,
): Promise<RunSummary> {
	NodeFS.mkdirSync(request.runDir, { recursive: true })
	let scratchContext: BrowserContext | undefined
	let scratchPage: Promise<Page> | undefined
	const run: Run = {
		browser,
		request,
		files: {
			old: readBuild(request.builds.old),
			new: request.builds.new ? readBuild(request.builds.new) : new Map(),
		},
		external: externalCache(machineCache('external')),
		tabs,
		scratch: () =>
			(scratchPage ??= browser.newContext().then((context) => {
				scratchContext = context
				return context.newPage()
			})),
	}
	try {
		// States go at once, each printing its lines when it is done so they do not interleave.
		const results = await Promise.all(
			request.states.map(async (state) => {
				const [a, b] = await oldRuns(run, state)
				const wire = a.captures.flatMap((capture) => capture.wire)
				const plants = perturbations(state.area ?? 'window')
				const fits = (planted: Perturbation) => !planted.needs || planted.needs(wire)
				const seconds =
					request.mode === 'sensitivity'
						? plants.filter(fits).map((planted) => ({ side: 'old' as const, planted }))
						: [
								{
									side: request.mode === 'parity' ? ('new' as const) : ('old' as const),
									planted: undefined,
								},
							]
				const results = await Promise.all(
					seconds.map(async ({ side, planted }) => {
						const n = await drive(run, state, side, planted?.script)
						return judge(run, state, a, b, n, run.scratch, planted)
					}),
				)
				const lines = [`[parity] ${state.name}${state.area === 'page' ? ' (page area only)' : ''}`]
				for (const result of results) log(result, (line) => lines.push(line))
				if (request.mode === 'sensitivity') {
					for (const planted of plants.filter((planted) => !fits(planted))) {
						lines.push(`[parity]   [${planted.name}] not planted: the state never does this`)
					}
				}
				print(lines.join('\n'))
				return results
			}),
		)
		return {
			results: results.flat(),
			report: writeReport(request.runDir, request.mode, results.flat()),
		}
	} finally {
		await scratchContext?.close()
	}
}

function log(result: StateResult, print: (line: string) => void): void {
	const head = `[parity]   ${result.planted ? `[${result.planted}] ` : ''}`
	if (result.invalid) return print(`${head}INVALID: ${result.invalid}`)
	const noisy = new Set(
		result.captures.flatMap((c) =>
			c.notes.filter((d) => d.message.startsWith('old runs differ')).map((d) => d.kind),
		),
	)
	if (noisy.size > 0 && !result.planted) {
		print(`${head}the two old runs differ in ${[...noisy].join(', ')}; see the report`)
	}
	if (result.passed) return print(`${head}pass`)
	if (result.outside) return print(`${head}FAIL: a change outside the judged area was caught`)
	if (result.planted) return print(`${head}FAIL: the planted change was not caught`)
	const lines = result.captures.flatMap((c) =>
		c.differences.length === 0
			? []
			: [
					`    ${c.label}`,
					...c.differences.slice(0, 8).map((d) => `      ${d.kind}: ${d.message}`),
				],
	)
	print([`${head}FAIL`, ...lines].join('\n'))
}

interface Driven {
	readonly captures: ReadonlyArray<Capture>
	readonly properties: ReadonlyArray<string>
	readonly failure?: string
}

type Stored = Omit<Driven, 'captures'> & {
	readonly captures: ReadonlyArray<Omit<Capture, 'png'> & { readonly png: string }>
}

/**
 * The old UI's two runs of `state`. The old UI never changes, so once this harness, old build,
 * fake and state have run, the machine keeps them and every checkout drives only its new UI.
 */
async function oldRuns(run: Run, state: State): Promise<readonly [Driven, Driven]> {
	const key = NodeCrypto.createHash('sha256')
		.update(harnessVersion())
		.update(run.request.builds.old)
		.update(run.request.fakeCode)
		.update(JSON.stringify({ ...state, name: undefined }))
		.digest('hex')
		.slice(0, 24)
	const file = machineCache('old', `${key}.json.gz`)
	try {
		const stored: ReadonlyArray<Stored> = JSON.parse(
			NodeZlib.gunzipSync(NodeFS.readFileSync(file)).toString('utf8'),
		)
		const [a, b] = stored.map((driven) => ({
			...driven,
			captures: driven.captures.map((c) => ({ ...c, png: Buffer.from(c.png, 'base64') })),
		}))
		if (a && b) {
			used(file)
			return [a, b]
		}
	} catch {}
	const a = await drive(run, state, 'old')
	const b = await drive(run, state, 'old')
	// A failed run is not kept, so the next one drives the old UI again.
	if (!a.failure && !b.failure) {
		const stored: ReadonlyArray<Stored> = [a, b].map((driven) => ({
			...driven,
			captures: driven.captures.map((c) => ({ ...c, png: c.png.toString('base64') })),
		}))
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		const temporary = `${file}.${NodeCrypto.randomUUID()}`
		NodeFS.writeFileSync(temporary, NodeZlib.gzipSync(JSON.stringify(stored)))
		NodeFS.renameSync(temporary, file)
	}
	return [a, b]
}

/** Runs `state` on one side, capturing after it opens, and mid-motion and after every step. */
function drive(run: Run, state: State, side: Side, perturb?: string): Promise<Driven> {
	return run.tabs(() => driveTab(run, state, side, perturb))
}

async function driveTab(run: Run, state: State, side: Side, perturb?: string): Promise<Driven> {
	const session = await Session.open({
		browser: run.browser,
		side,
		files: run.files[side],
		fake: fakeScript(run.request.fakeCode, state.world),
		external: run.external,
		epoch: state.world.now,
		viewport: state.viewport ?? DEFAULT_VIEWPORT,
		area: state.area ?? 'window',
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
	run: Run,
	state: State,
	a: Driven,
	b: Driven,
	n: Driven,
	scratch: () => Promise<Page>,
	planted?: Perturbation,
): Promise<StateResult> {
	const area = state.area ?? 'window'
	const folder = planted
		? `${state.name}--${planted.name.replace(/[^a-z0-9]+/gi, '-')}`
		: state.name
	const dir = NodePath.join(run.request.runDir, folder)
	NodeFS.mkdirSync(dir, { recursive: true })
	const base = {
		name: state.name,
		area,
		...(planted ? { planted: planted.name } : {}),
		...(planted?.outside ? { outside: true } : {}),
	}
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
		NodeFS.writeFileSync(NodePath.join(run.request.runDir, files.old), oldA.png)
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
		NodeFS.writeFileSync(NodePath.join(run.request.runDir, files.new), other.png)
		const vsA = await compare(scratch, a.properties, area, oldA, other)
		const vsB = await compare(scratch, a.properties, area, oldB, other)
		const noise = await compare(scratch, a.properties, area, oldA, oldB)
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
			NodeFS.writeFileSync(NodePath.join(run.request.runDir, diff), closest.diffPng)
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
	// A planted change passes only when it is caught, unless it is outside the judged area.
	return { ...base, captures, passed: planted && !planted.outside ? differs : !differs }
}

function kinds(...comparisons: ReadonlyArray<Comparison>): Set<Kind> {
	return new Set(comparisons.flatMap((c) => c.differences.map((d) => d.kind)))
}
