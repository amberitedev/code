// Screen parity between the old Vue App and the new one. `vp run parity --help` says how to use it.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { openBrowser, pool, show, type Shown, WebCache } from './browser.ts'
import { averager, comparePictures, compareSteps } from './compare.ts'
import { comparePieces } from './elements.ts'
import { writeReport } from './report.ts'
import { areaOf, STATES, type State } from './states.ts'

const HELP = `vp run parity check [area or state ...]
  Opens the new App on its fixture, walks each state, and compares it with the old App's. With
  no names it checks every state. A state passes when no piece (button, link, box, heading or
  text) is missing, extra, reworded, moved or restyled, at most a sliver of pixels differ
  outside the pieces, and the steps land the same. Prints each difference and the picture paths.

vp run parity capture --old <url> --seeded <time> [area or state ...]
  Records the old App's states from its running stack at <url>. Only the harness owner runs this.
  <time> is when the stack's fixture was applied (stack.json's modified time). Both Apps' clocks
  read two minutes later, the moment the fake fixture is built for. A partial capture keeps the
  last full one's clock, so it needs the same stack, still seeded at the same time.

Pictures live in ${NodePath.join('~', '.amberite', 'parity')}, never in git.`

/**
 * A state passes when its pieces match and at most this share of its pixels differ outside
 * them, unless it sets its own.
 */
const MARGIN = 0.005
const ROOT =
	process.env.AMBERITE_PARITY_DIR ?? NodePath.join(NodeOS.homedir(), '.amberite', 'parity')
const OLD = NodePath.join(ROOT, 'old')
const REPO = NodePath.resolve(import.meta.dirname, '../../..')
const NEW = NodePath.join(ROOT, 'new', NodePath.basename(REPO))

const file = (dir: string, state: State, suffix: string) =>
	NodePath.join(dir, `${state.id.replace('/', '__')}${suffix}`)

interface Recorded {
	readonly time: number
	/** The old App's instance id. The fake instance takes it, so its placeholder icon has the same color. */
	readonly instance?: string
	readonly states: Record<string, Pick<Shown, 'pieces' | 'landed' | 'failedStep'>>
}

const recordedFile = NodePath.join(OLD, 'recorded.json')
const readRecorded = (): Recorded =>
	NodeFS.existsSync(recordedFile)
		? JSON.parse(NodeFS.readFileSync(recordedFile, 'utf8'))
		: { time: Date.now(), states: {} }

function pick(names: ReadonlyArray<string>): ReadonlyArray<State> {
	if (names.length === 0) return STATES
	const chosen = STATES.filter((state) =>
		names.some((name) => state.id === name || state.id.startsWith(`${name}/`)),
	)
	if (chosen.length === 0) throw new Error(`No state is named ${names.join(', ')}.`)
	return chosen
}

/** How long after the fixture is applied both Apps' clocks read, as `defaultState` assumes. */
const AFTER_SEEDING = 2 * 60_000

async function capture(oldUrl: string, names: ReadonlyArray<string>, seeded: number | undefined) {
	const recorded = readRecorded()
	if (names.length === 0 && seeded === undefined)
		throw new Error('A full capture needs --seeded <when the old stack applied its fixture>.')
	// One moment for every state, so dates read the same in both Apps.
	const time = names.length === 0 ? seeded! + AFTER_SEEDING : recorded.time
	const start = new URL(oldUrl)
	const webFile = NodePath.join(ROOT, 'web.json')
	// Modrinth's numbers move daily. A full capture records the old App's requests afresh, and the
	// first check after it records the new App's, so both read Modrinth on the same day.
	if (names.length === 0) NodeFS.rmSync(webFile, { force: true })
	const cache = new WebCache(webFile)
	const { browser, context } = await openBrowser(cache, time)
	NodeFS.mkdirSync(OLD, { recursive: true })
	try {
		const home = await context.newPage()
		await home.goto(`${start.origin}/${start.search}${start.hash}`)
		const instance = await home
			.locator('a[href^="/instance/"]')
			.first()
			.getAttribute('href', { timeout: 15000 })
			.then((href) => (href ? decodeURIComponent(href.split('/')[2] ?? '') : recorded.instance))
		await home.close()
		const shown = await pool(pick(names), 4, async (state) => {
			const result = await show(
				context,
				(route) => `${start.origin}${route}${start.search}${start.hash}`,
				state,
			)
			NodeFS.writeFileSync(file(OLD, state, '.png'), result.png)
			console.log(`${result.failedStep ? 'step failed' : 'captured'}  ${state.id}`)
			if (result.failedStep) console.log(`  ${result.failedStep}`)
			const kept = { pieces: result.pieces, landed: result.landed, failedStep: result.failedStep }
			return [state.id, kept] as const
		})
		const states = { ...recorded.states, ...Object.fromEntries(shown) }
		NodeFS.writeFileSync(recordedFile, JSON.stringify({ time, instance, states }, null, '\t'))
	} finally {
		cache.save()
		await browser.close()
	}
}

/** Starts this checkout's new App on its fixture, and stops it when `work` ends. */
async function withNewApp<T>(work: (url: string) => Promise<T>): Promise<T> {
	const port = 5400 + Math.floor(Math.random() * 500)
	const server = NodeChildProcess.spawn(`vp dev --port ${port} --strictPort`, {
		cwd: NodePath.join(REPO, 'apps/app'),
		shell: true,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	const ready = new Promise<void>((resolve, reject) => {
		let output = ''
		const read = (chunk: Buffer) => {
			// Without its colors: the server prints the port in bold.
			output += chunk.toString().replace(/\x1b\[[0-9;]*m/g, '')
			if (output.includes(`:${port}/`)) resolve()
		}
		server.stdout.on('data', read)
		server.stderr.on('data', read)
		server.on('exit', () => reject(new Error(`The new App's dev server stopped:\n${output}`)))
		setTimeout(
			() => reject(new Error(`The new App's dev server did not start in 90s:\n${output}`)),
			90_000,
		).unref()
	})
	try {
		await ready
		return await work(`http://localhost:${port}`)
	} finally {
		// Only the server this run started, by its own process id.
		if (process.platform === 'win32' && server.pid) {
			NodeChildProcess.spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'])
		} else server.kill()
	}
}

async function check(names: ReadonlyArray<string>) {
	const recorded = readRecorded()
	const states = pick(names).filter((state) => {
		const ready = NodeFS.existsSync(file(OLD, state, '.png')) && recorded.states[state.id]
		if (!ready) console.log(`skipped     ${state.id}: the old App's picture is not captured yet`)
		return ready
	})
	NodeFS.mkdirSync(NEW, { recursive: true })
	const cache = new WebCache(NodePath.join(ROOT, 'web.json'))
	const results = await withNewApp(async (origin) => {
		const { browser, context } = await openBrowser(cache, recorded.time)
		try {
			// The first load compiles the App; later ones reuse it.
			const at = (route: string) =>
				`${origin}/parity.html?${new URLSearchParams({ at: route, instance: recorded.instance ?? 'survival' })}`
			await show(context, at, STATES[0]!)
			return await pool(states, 4, async (state) => {
				const old = recorded.states[state.id]!
				const now = await show(context, at, state)
				const pieces = comparePieces(old.pieces, now.pieces, {
					before: averager(NodeFS.readFileSync(file(OLD, state, '.png'))),
					after: averager(now.png),
				})
				const picture = comparePictures(
					NodeFS.readFileSync(file(OLD, state, '.png')),
					now.png,
					areaOf(state),
					[...old.pieces, ...now.pieces],
				)
				const files = {
					old: file(OLD, state, '.png'),
					new: file(NEW, state, '.png'),
					diff: file(NEW, state, '.diff.png'),
					crops: picture.crops.map((_, index) => file(NEW, state, `.crop-${index + 1}.png`)),
				}
				NodeFS.writeFileSync(files.new, now.png)
				NodeFS.writeFileSync(files.diff, picture.diff)
				// The old App's pieces are in recorded.json.
				NodeFS.writeFileSync(
					file(NEW, state, '.pieces.json'),
					JSON.stringify(now.pieces, null, '\t'),
				)
				picture.crops.forEach((crop, index) => NodeFS.writeFileSync(files.crops[index]!, crop))
				const margin = state.margin ?? MARGIN
				const steps = [
					...(now.failedStep ? [now.failedStep] : []),
					...compareSteps(old.landed, now.landed),
				]
				const acts = steps.length === 0
				const looks = picture.leftover <= margin
				return {
					state,
					pass: pieces.pass && looks && acts,
					margin,
					looks,
					leftover: picture.leftover,
					regions: picture.regions.slice(0, 3),
					pieces,
					steps,
					acts,
					unanswered: now.unanswered,
					errors: now.errors,
					files,
				}
			})
		} finally {
			await browser.close()
		}
	})
	cache.save()

	const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`
	for (const result of results) {
		const counts = Object.entries(result.pieces.counts)
			.filter(([, count]) => count > 0)
			.map(([kind, count]) => `${count} ${kind}`)
		console.log(
			`${result.pass ? 'PASS' : 'FAIL'}  ${result.state.id}  ` +
				`pieces ${counts.length === 0 ? 'same' : counts.join(', ')}  ` +
				`leftover ${percent(result.leftover)} of ${percent(result.margin)}${result.looks ? '' : ' (over)'}  ` +
				`acts ${result.acts ? 'same' : 'differ'}`,
		)
		if (result.pass) continue
		for (const step of result.steps) console.log(`  steps: ${step}`)
		for (const line of result.pieces.lines.slice(0, 25)) console.log(`  ${line}`)
		if (result.pieces.lines.length > 25) {
			const all = file(NEW, result.state, '.differences.txt')
			NodeFS.writeFileSync(all, `${result.pieces.lines.join('\n')}\n`)
			console.log(`  and ${result.pieces.lines.length - 25} more differences, all in ${all}`)
		}
		for (const [index, box] of result.regions.entries())
			console.log(
				`  pixels differ most at x ${box.x}-${box.x + box.width}, y ${box.y}-${box.y + box.height}` +
					(result.files.crops[index] ? `: ${result.files.crops[index]}` : ''),
			)
		if (result.unanswered.length > 0)
			console.log(
				`  the fixture has no answer for ${result.unanswered.join(', ')}. Report it; do not change the fakes.`,
			)
		for (const error of result.errors.slice(0, 3)) console.log(`  page error: ${error}`)
		console.log(`  old ${result.files.old}\n  new ${result.files.new}\n  diff ${result.files.diff}`)
	}
	const passed = results.filter((result) => result.pass)
	const report = writeReport(NEW, results)
	console.log(`\n${passed.length} of ${results.length} states pass. Report: ${report}`)
	if (cache.fetched > 0)
		console.log(`${cache.fetched} web requests were not recorded yet and went out live.`)
	process.exitCode = passed.length === results.length ? 0 : 1
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'capture') {
	const at = rest.indexOf('--old')
	const oldUrl = rest[at + 1]
	if (at === -1 || !oldUrl) throw new Error('capture needs --old <the old App tab URL>.')
	const seededAt = rest.indexOf('--seeded')
	const seeded = seededAt === -1 ? undefined : Date.parse(rest[seededAt + 1] ?? '')
	if (seeded !== undefined && Number.isNaN(seeded))
		throw new Error('--seeded needs a date and time.')
	const flags = new Set([at, at + 1, ...(seededAt === -1 ? [] : [seededAt, seededAt + 1])])
	await capture(
		oldUrl,
		rest.filter((_, index) => !flags.has(index)),
		seeded,
	)
} else if (command === 'check') await check(rest)
else console.log(HELP)
