// Finds the states of a feature worth checking: from a state in `states/`, clicks everything a
// person could click on the old UI, a few clicks deep, and keeps each page that looks new. It
// records which of the old UI's code and CSS rules each one ran, then picks the few states that
// together run the most of it. Hovers are probed in an open tab instead of a fresh one each.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import type { Browser, CDPSession, Page } from 'playwright'

import { machineCache, readBuild } from './builds.ts'
import { DEFAULT_VIEWPORT, type Tabs } from './engine.ts'
import { externalCache } from './external.ts'
import { fakeScript } from './fake/bundle.ts'
import { ORIGINS } from './fake/world.ts'
import { describeStep, run as runStep, type State, type Step, type Target } from './flow.ts'
import { Session } from './session.ts'

/** Sent by the client; scrapes from each root on the old UI. */
export interface ScrapeRequest {
	readonly roots: ReadonlyArray<State>
	readonly runDir: string
	readonly oldBuild: string
	readonly fakeCode: string
	/** Most tabs opened per root, one per click explored. */
	readonly budget: number
	/** Most clicks past the root's own steps. */
	readonly depth: number
	/** Most states picked per root. */
	readonly pick: number
}

/** What can be clicked, and how it reads in the accessibility tree. */
const ACTIONABLE = new Set([
	'button',
	'link',
	'menuitem',
	'menuitemcheckbox',
	'menuitemradio',
	'tab',
	'checkbox',
	'radio',
	'switch',
	'option',
	'combobox',
	'treeitem',
])
/** Where the old UI puts the page under its sidebar and title bar: the feature, not the shell. */
const PAGE = '.router-view'
/** Virtual time a hover gets to show its look: transitions here run 250ms at most. */
const HOVER_MS = 300
/** A state must add at least this share of what the root did not run to be picked. */
const MIN_GAIN = 0.02

interface Found {
	readonly steps: ReadonlyArray<Step>
	readonly signature: string
	/** The old UI's code blocks and CSS rules it ran, from the page's load on. */
	readonly units: ReadonlySet<string>
	readonly targets: ReadonlyArray<Target>
	/** Requests the world has no answer for: the state cannot be checked until it does. */
	readonly unanswered: ReadonlyArray<string>
}

interface Explored {
	readonly found: Array<Found>
	readonly left: Array<string>
	readonly failed: Array<string>
}

export async function scrape(
	browser: Browser,
	tabs: Tabs,
	request: ScrapeRequest,
	print: (line: string) => void,
): Promise<string> {
	NodeFS.mkdirSync(request.runDir, { recursive: true })
	const files = readBuild(request.oldBuild)
	const external = externalCache(machineCache('external'))
	const sections = await Promise.all(
		request.roots.map(async (root) => {
			const fake = fakeScript(request.fakeCode, root.world)
			const open: Open = (steps, known) =>
				tabs(() => visit({ browser, files, fake, external, root, steps, ...known }))
			const explored = await explore(root, request, open, print)
			const picked = pick(explored.found, request.pick)
			return report(root, explored, picked)
		}),
	)
	const text = sections.join('\n\n')
	print(text)
	const file = NodePath.join(request.runDir, 'scrape.txt')
	NodeFS.writeFileSync(file, `${text}\n`)
	return file
}

/** Breadth first, a level at a time, each click in a tab of its own. */
async function explore(
	root: State,
	request: ScrapeRequest,
	open: Open,
	print: (line: string) => void,
): Promise<Explored> {
	const explored: Explored = { found: [], left: [], failed: [] }
	const seen = new Set<string>()
	const hovered = new Set<string>()
	/** The root's controls outside the page, found by its own visit. */
	let shell: ReadonlySet<string> | undefined
	let level: Array<ReadonlyArray<Step>> = [root.steps ?? []]
	let opened = 0
	for (let depth = 0; depth <= request.depth && level.length > 0; depth++) {
		const batch = level.slice(0, Math.max(0, request.budget - opened))
		opened += batch.length
		const known = { hovered: new Set(hovered), shell }
		const visits = await Promise.all(
			batch.map(async (steps) => {
				const visit = await open(steps, known)
				print(
					`[scrape] ${root.name}: ${steps.map(describeStep).join(', ') || 'open'}: ${visit.kind}`,
				)
				return visit
			}),
		)
		const next: Array<ReadonlyArray<Step>> = []
		for (const [index, visit] of visits.entries()) {
			const steps = batch[index]!
			const label = steps.map(describeStep).join(', ') || 'open'
			if (visit.kind === 'failed') {
				explored.failed.push(`${label}: ${visit.error}`)
				continue
			}
			if (visit.kind === 'left') {
				explored.left.push(`${label} -> ${visit.path}`)
				continue
			}
			shell ??= visit.shell
			if (seen.has(visit.found.signature)) continue
			seen.add(visit.found.signature)
			explored.found.push(visit.found)
			for (const hover of visit.hovers) {
				const key = JSON.stringify(hover.target)
				if (hovered.has(key) || hover.units.size === 0) continue
				hovered.add(key)
				explored.found.push({
					steps: [...steps, { do: 'hover', target: hover.target }],
					signature: `${visit.found.signature} hover ${key}`,
					units: new Set([...visit.found.units, ...hover.units]),
					targets: [],
					unanswered: visit.found.unanswered,
				})
			}
			for (const target of visit.found.targets) {
				next.push([...steps, { do: 'click', target }])
			}
		}
		level = next
	}
	return explored
}

type Open = (
	steps: ReadonlyArray<Step>,
	known: { hovered: ReadonlySet<string>; shell: ReadonlySet<string> | undefined },
) => Promise<Visit>

type Visit =
	| {
			readonly kind: 'found'
			readonly found: Found
			readonly shell: ReadonlySet<string>
			readonly hovers: ReadonlyArray<{ target: Target; units: ReadonlySet<string> }>
	  }
	| { readonly kind: 'left'; readonly path: string }
	| { readonly kind: 'failed'; readonly error: string }

/** Opens `root`, takes `steps`, and records the page it lands on, with what each hover adds. */
async function visit(options: {
	browser: Browser
	files: ReturnType<typeof readBuild>
	fake: string
	external: ReturnType<typeof externalCache>
	root: State
	steps: ReadonlyArray<Step>
	/** Targets already hovered elsewhere, by `JSON.stringify`. */
	hovered: ReadonlySet<string>
	/**
	 * The shell's controls, by `JSON.stringify`, left alone. Unknown on the root's own visit, which
	 * finds them: its controls outside `PAGE`.
	 */
	shell: ReadonlySet<string> | undefined
}): Promise<Visit> {
	const { root } = options
	const session = await Session.open({
		browser: options.browser,
		side: 'old',
		files: options.files,
		fake: options.fake,
		external: options.external,
		epoch: root.world.now,
		viewport: root.viewport ?? DEFAULT_VIEWPORT,
		area: 'window',
	})
	try {
		const coverage = await Coverage.start(session.context.newCDPSession(session.page))
		await session.goto(root.path)
		for (const step of options.steps) {
			await runStep(session.page, step, {
				goto: (path) => session.goto(path),
				reload: () => session.reload(),
				tick: (ms) => session.tick(ms),
			})
			await session.settle()
		}
		const path = new URL(session.page.url()).pathname
		if (!path.startsWith(root.path)) return { kind: 'left', path }
		const aria = await session.page.locator('body').ariaSnapshot()
		const units = await coverage.take()
		const targets = actionable(aria, root.path)
		const shell = options.shell ?? (await outside(session.page, targets.hover))
		const own = (target: Target) => !shell.has(JSON.stringify(target))
		const hovers: Array<{ target: Target; units: ReadonlySet<string> }> = []
		for (const target of targets.hover.filter(own)) {
			if (options.hovered.has(JSON.stringify(target))) continue
			const point = await pointAt(session.page, target)
			if (!point) continue
			await session.page.mouse.move(point.x, point.y)
			await session.tick(HOVER_MS)
			hovers.push({ target, units: await coverage.take() })
			await session.page.mouse.move(0, 0)
			await session.tick(HOVER_MS)
			await coverage.take()
		}
		const signature = NodeCrypto.createHash('sha256').update(path).update(aria).digest('hex')
		const unanswered = [
			...new Set(
				(await session.page.evaluate(() => window.__fake.takeProblems())).map((problem) =>
					problem.replace(/^no fake answer: /, ''),
				),
			),
		]
		return {
			kind: 'found',
			found: {
				steps: options.steps,
				signature,
				units,
				targets: targets.click.filter(own),
				unanswered,
			},
			shell,
			hovers,
		}
	} catch (error) {
		return { kind: 'failed', error: error instanceof Error ? error.message : String(error) }
	} finally {
		await session.close()
	}
}

/**
 * Every enabled control in an accessibility snapshot, named the way `flow.ts` finds it. Each one
 * is hovered; a link that leads away from `within` is not clicked.
 */
function actionable(aria: string, within: string): { hover: Array<Target>; click: Array<Target> } {
	type RoleTarget = Extract<Target, { role: unknown }>
	const counts = new Map<string, number>()
	const found: Array<{ target: RoleTarget; url?: string }> = []
	for (const line of aria.split('\n')) {
		const url = /^\s*- \/url: (.*)$/.exec(line)
		const last = found.at(-1)
		if (url && last?.target.role === 'link' && last.url === undefined) last.url = url[1]!
		const match = /^\s*- (\w+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/.exec(line)
		if (!match || !ACTIONABLE.has(match[1]!) || match[2] === undefined) continue
		if (/\[disabled\]/.test(match[3]!)) continue
		const role = match[1] as RoleTarget['role']
		const name: string = JSON.parse(`"${match[2]}"`)
		const key = `${role} ${name}`
		const nth = counts.get(key) ?? 0
		counts.set(key, nth + 1)
		found.push({ target: { role, name, nth } })
	}
	// `nth` only where a name is not enough.
	const named = found.map(({ target, url }) => ({
		url,
		target:
			counts.get(`${target.role} ${target.name}`) === 1
				? { role: target.role, name: target.name }
				: target,
	}))
	return {
		hover: named.map(({ target }) => target),
		click: named
			.filter(({ url }) => url === undefined || !url.startsWith('/') || url.startsWith(within))
			.map(({ target }) => target),
	}
}

/** The targets that are not inside `PAGE`, by `JSON.stringify`. */
async function outside(page: Page, targets: ReadonlyArray<Target>): Promise<Set<string>> {
	const keys = new Set<string>()
	for (const target of targets) {
		const inside = await locate(page, target)
			?.evaluate((element, page) => element.closest(page) !== null, PAGE, { timeout: 1_000 })
			.catch(() => false)
		if (!inside) keys.add(JSON.stringify(target))
	}
	return keys
}

function locate(page: Page, target: Target) {
	if (typeof target === 'string' || !('role' in target)) return undefined
	return page
		.getByRole(target.role, { name: target.name, exact: true })
		.filter({ visible: true })
		.nth(target.nth ?? 0)
}

/** The middle of `target` when it is on screen, as `flow.ts` would aim. */
async function pointAt(page: Page, target: Target): Promise<{ x: number; y: number } | undefined> {
	const box = await locate(page, target)
		?.boundingBox({ timeout: 1_000 })
		.catch(() => null)
	if (!box) return undefined
	const viewport = page.viewportSize()!
	const x = box.x + box.width / 2
	const y = box.y + box.height / 2
	return x >= 0 && y >= 0 && x < viewport.width && y < viewport.height ? { x, y } : undefined
}

/**
 * The old UI's code blocks and CSS rules that ran, as opaque units. Each `take` returns what ran
 * since the last one: V8 resets its counts when read, and CSS reports rules newly used.
 */
class Coverage {
	private readonly sheets = new Map<string, string>()

	private readonly cdp: CDPSession

	private constructor(cdp: CDPSession) {
		this.cdp = cdp
	}

	static async start(cdp: Promise<CDPSession>): Promise<Coverage> {
		const coverage = new Coverage(await cdp)
		coverage.cdp.on('CSS.styleSheetAdded', ({ header }) => {
			coverage.sheets.set(header.styleSheetId, header.sourceURL || `inline ${header.length}`)
		})
		await coverage.cdp.send('Profiler.enable')
		await coverage.cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
		await coverage.cdp.send('DOM.enable')
		await coverage.cdp.send('CSS.enable')
		await coverage.cdp.send('CSS.startRuleUsageTracking')
		return coverage
	}

	async take(): Promise<Set<string>> {
		const units = new Set<string>()
		const { result } = await this.cdp.send('Profiler.takePreciseCoverage')
		for (const script of result) {
			if (!script.url.startsWith(ORIGINS.page)) continue
			const file = new URL(script.url).pathname
			for (const fn of script.functions) {
				for (const range of fn.ranges) {
					if (range.count > 0) units.add(`js ${file}:${range.startOffset}-${range.endOffset}`)
				}
			}
		}
		const { coverage } = await this.cdp.send('CSS.takeCoverageDelta')
		for (const rule of coverage) {
			if (!rule.used) continue
			const sheet = this.sheets.get(rule.styleSheetId) ?? rule.styleSheetId
			units.add(`css ${sheet}:${rule.startOffset}-${rule.endOffset}`)
		}
		return units
	}
}

/** Greedy set cover: each pick adds the most not yet covered, until picks add too little. */
function pick(found: ReadonlyArray<Found>, most: number): Array<{ found: Found; gain: number }> {
	const all = new Set(found.flatMap((state) => [...state.units]))
	// The root comes first, as found first: it is the state everything else starts from.
	const root = found[0]
	if (!root) return []
	const covered = new Set(root.units)
	const picked: Array<{ found: Found; gain: number }> = [{ found: root, gain: root.units.size }]
	while (picked.length < most) {
		let best: { found: Found; gain: number } | undefined
		for (const state of found) {
			let gain = 0
			for (const unit of state.units) if (!covered.has(unit)) gain++
			if (!best || gain > best.gain) best = { found: state, gain }
		}
		if (!best || best.gain < (all.size - root.units.size) * MIN_GAIN) break
		for (const unit of best.found.units) covered.add(unit)
		picked.push(best)
	}
	return picked
}

function report(
	root: State,
	explored: Explored,
	picked: ReadonlyArray<{ found: Found; gain: number }>,
): string {
	const total = new Set(explored.found.flatMap((state) => [...state.units])).size
	const covered = picked.reduce((sum, { gain }) => sum + gain, 0)
	const lines = [
		`[scrape] ${root.name}: ${explored.found.length} states found, ${picked.length} picked, covering ${((covered / Math.max(1, total)) * 100).toFixed(1)}% of what they all ran`,
		'',
		...picked.map(({ found, gain }, index) => {
			const steps = found.steps.slice(root.steps?.length ?? 0)
			const name = `${root.name}-${index + 1}`
			const extra = steps.length > 0 ? `, ${steps.map(code).join(', ')}` : ''
			const own = (root.steps ?? []).map(code).join(', ')
			const all = own && extra ? `${own}${extra}` : own || extra.slice(2)
			return `\t{ name: '${name}', world, path: '${root.path}'${all ? `, steps: [${all}]` : ''} }, // +${gain}`
		}),
	]
	const unanswered = [...new Set(explored.found.flatMap((state) => state.unanswered))]
	if (unanswered.length > 0) {
		lines.push(
			'',
			'The world has no answer for these, so states that send them show errors. Answer them in the world and scrape again:',
			...unanswered.map((line) => `  ${line}`),
		)
	}
	if (explored.left.length > 0) {
		lines.push('', `Left ${root.path} (not explored):`, ...explored.left.map((l) => `  ${l}`))
	}
	if (explored.failed.length > 0) {
		lines.push('', 'Failed:', ...explored.failed.map((l) => `  ${l}`))
	}
	return lines.join('\n')
}

/** A step as a `states/` file writes it. */
function code(step: Step): string {
	const target = (t: Target) =>
		typeof t === 'string'
			? quote(t)
			: `{ ${Object.entries(t)
					.map(([key, value]) => `${key}: ${typeof value === 'string' ? quote(value) : value}`)
					.join(', ')} }`
	switch (step.do) {
		case 'click':
		case 'hover':
			return `${step.do}(${target(step.target)})`
		default:
			return JSON.stringify(step)
	}
}

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
