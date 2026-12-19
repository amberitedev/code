// Screen parity between the old Vue App and the new one. `vp run parity --help` says how to use it.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { openBrowser, pool, show, type Shown, WebCache } from './browser.ts'
import { comparePictures, comparePieces, compareSteps, SHELL } from './compare.ts'
import { writeReport } from './report.ts'
import { STATES, type State } from './states.ts'

const HELP = `vp run parity check [area or state ...]
  Opens the new App on its fixture, walks each state, and compares it with the old App's
  pictures. With no names it checks every state. Prints what differs, and where the pictures are.

vp run parity capture --old <url> [area or state ...]
  Records the old App's states from its running stack at <url>. Only the harness owner runs this.

Pictures live in ${NodePath.join('~', '.amberite', 'parity')}, never in git.`

/** A state passes when at most this share of its pixels differ, unless it sets its own. */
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
	readonly states: Record<string, Pick<Shown, 'aria' | 'landed' | 'failedStep'>>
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

async function capture(oldUrl: string, names: ReadonlyArray<string>) {
	const recorded = readRecorded()
	// One moment for every state, so dates read the same in both Apps.
	const time = names.length === 0 ? Date.now() : recorded.time
	const start = new URL(oldUrl)
	const cache = new WebCache(NodePath.join(ROOT, 'web.json'))
	const { browser, context } = await openBrowser(cache, time)
	NodeFS.mkdirSync(OLD, { recursive: true })
	try {
		const shown = await pool(pick(names), 4, async (state) => {
			const result = await show(
				context,
				(route) => `${start.origin}${route}${start.search}${start.hash}`,
				state,
			)
			NodeFS.writeFileSync(file(OLD, state, '.png'), result.png)
			console.log(`${result.failedStep ? 'step failed' : 'captured'}  ${state.id}`)
			if (result.failedStep) console.log(`  ${result.failedStep}`)
			return [
				state.id,
				{ aria: result.aria, landed: result.landed, failedStep: result.failedStep },
			] as const
		})
		NodeFS.writeFileSync(
			recordedFile,
			JSON.stringify(
				{ time, states: { ...recorded.states, ...Object.fromEntries(shown) } },
				null,
				'\t',
			),
		)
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
			output += chunk.toString().replace(/\[[0-9;]*m/g, '')
			if (output.includes(`:${port}/`)) resolve()
		}
		server.stdout.on('data', read)
		server.stderr.on('data', read)
		server.on('exit', () =>
			reject(
				new Error(`The new App's dev server stopped:
${output}`),
			),
		)
		setTimeout(
			() =>
				reject(
					new Error(`The new App's dev server did not start in 90s:
${output}`),
				),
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
			await show(context, (route) => `${origin}/parity.html?at=${route}`, STATES[0]!)
			return await pool(states, 4, async (state) => {
				const old = recorded.states[state.id]!
				const now = await show(
					context,
					(route) => `${origin}/parity.html?at=${encodeURIComponent(route)}`,
					state,
				)
				const picture = comparePictures(
					NodeFS.readFileSync(file(OLD, state, '.png')),
					now.png,
					SHELL,
				)
				const files = {
					old: file(OLD, state, '.png'),
					new: file(NEW, state, '.png'),
					diff: file(NEW, state, '.diff.png'),
					crops: picture.crops.map((_, index) => file(NEW, state, `.crop-${index + 1}.png`)),
				}
				NodeFS.writeFileSync(files.new, now.png)
				NodeFS.writeFileSync(files.diff, picture.diff)
				picture.crops.forEach((crop, index) => NodeFS.writeFileSync(files.crops[index]!, crop))
				const margin = state.margin ?? MARGIN
				const pieces = comparePieces(old.aria, now.aria)
				const steps = [
					...(now.failedStep ? [now.failedStep] : []),
					...compareSteps(old.landed, now.landed),
				]
				return {
					state,
					margin,
					looks: picture.ratio <= margin,
					ratio: picture.ratio,
					regions: picture.regions.slice(0, 3),
					pieces,
					steps,
					acts: steps.length === 0,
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
		const pass = result.looks && result.pieces.pass && result.acts
		console.log(
			`${pass ? 'PASS' : 'FAIL'}  ${result.state.id}  looks ${percent(result.ratio)} of ${percent(result.margin)}` +
				`${result.looks ? '' : ' (over)'}  pieces ${result.pieces.pass ? 'same' : 'differ'}  acts ${result.acts ? 'same' : 'differ'}`,
		)
		if (pass) continue
		for (const step of result.steps) console.log(`  steps: ${step}`)
		if (result.pieces.counts.length > 0) console.log(`  counts: ${result.pieces.counts.join(', ')}`)
		if (result.pieces.missing.length > 0)
			console.log(`  old has, new lacks: ${result.pieces.missing.slice(0, 15).join(', ')}`)
		if (result.pieces.extra.length > 0)
			console.log(`  new has, old lacks: ${result.pieces.extra.slice(0, 15).join(', ')}`)
		for (const [index, box] of result.regions.entries())
			console.log(
				`  differs most at x ${box.x}-${box.x + box.width}, y ${box.y}-${box.y + box.height}` +
					(result.files.crops[index] ? `: ${result.files.crops[index]}` : ''),
			)
		if (result.unanswered.length > 0)
			console.log(
				`  the fixture has no answer for ${result.unanswered.join(', ')}. Report it; do not change the fakes.`,
			)
		for (const error of result.errors.slice(0, 3)) console.log(`  page error: ${error}`)
		console.log(`  old ${result.files.old}\n  new ${result.files.new}\n  diff ${result.files.diff}`)
	}
	const passed = results.filter((result) => result.looks && result.pieces.pass && result.acts)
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
	await capture(
		oldUrl,
		rest.filter((_, index) => index !== at && index !== at + 1),
	)
} else if (command === 'check') await check(rest)
else console.log(HELP)
