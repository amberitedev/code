// Screen parity between the old Vue App and the new one. `vp run parity --help` says how to use it.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { PNG } from 'pngjs'

import {
	type Animated,
	type Film,
	FRAME,
	openBrowser,
	pool,
	show,
	type Shown,
	WebCache,
} from './browser.ts'
import { averager, compareFilms, comparePictures, compareSteps, shrink } from './compare.ts'
import { comparePieces, type Piece } from './elements.ts'
import { improvementsFor } from './improvements.ts'
import { compareMotion } from './motion.ts'
import { writeReport } from './report.ts'
import { areaOf, type Case, CASES } from './states.ts'

const HELP = `vp run parity check [area, state, case or @size ...]
  Opens the new App on its fixture, walks each state at each window size, and compares it with
  the old App's. With no names it checks every case. Name an area (browse), a state at every
  size (browse/mods), one case (browse/mods@small), or every case at a size (@large).
  A case passes when no piece (button, link, box, heading or text) is missing, extra, reworded,
  moved or restyled, at most a sliver of pixels differ outside the pieces, and the steps land the
  same. At the normal size it also films each step: the animations it starts must match in what
  they move, their values, timing and easing, and no frame may differ much more than the last.
  Prints each difference and the picture paths.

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
/** How much more of a film's frame may differ than of its last frame, where the motion ends. */
const MOTION_MARGIN = 0.03
/** How much smaller a film's frames are kept than the screen. */
const FILM_SCALE = 2
const ROOT =
	process.env.AMBERITE_PARITY_DIR ?? NodePath.join(NodeOS.homedir(), '.amberite', 'parity')
const OLD = NodePath.join(ROOT, 'old')
const REPO = NodePath.resolve(import.meta.dirname, '../../..')
const NEW = NodePath.join(ROOT, 'new', NodePath.basename(REPO))

const file = (dir: string, kase: Case, suffix: string) =>
	NodePath.join(dir, `${kase.id.replace('/', '__')}${suffix}`)
const frameFile = (dir: string, kase: Case, step: number, frame: number) =>
	NodePath.join(dir, 'motion', kase.id.replace('/', '__'), `${step + 1}-${frame}.png`)

interface Recorded {
	readonly time: number
	/** The old App's instance id. The fake instance takes it, so its placeholder icon has the same color. */
	readonly instance?: string
	/** Keyed by case id. */
	readonly states: Record<string, Pick<Shown, 'pieces' | 'landed' | 'failedStep'>>
	/** Each filmed case's steps: what each animated, and how many frames it kept. */
	readonly motion?: Record<
		string,
		ReadonlyArray<{ readonly animations: ReadonlyArray<Animated>; readonly frames: number }>
	>
}

/** Films the case's steps when it has any, at the normal size only. */
const filmed = (kase: Case) => kase.size.name === 'normal' && kase.state.steps.length > 0

/** Writes a film's frames, cut to the page's area and shrunk, and answers what to record. */
function keepFilms(dir: string, kase: Case, films: ReadonlyArray<Film>) {
	NodeFS.rmSync(NodePath.dirname(frameFile(dir, kase, 0, 0)), { recursive: true, force: true })
	NodeFS.mkdirSync(NodePath.dirname(frameFile(dir, kase, 0, 0)), { recursive: true })
	const area = areaOf(kase.state, kase.size)
	return films.map((film, step) => {
		film.frames.forEach((frame, index) =>
			NodeFS.writeFileSync(
				frameFile(dir, kase, step, index),
				PNG.sync.write(shrink(frame, area, FILM_SCALE)),
			),
		)
		return { animations: film.animations, frames: film.frames.length }
	})
}

const readFrame = (path: string) => PNG.sync.read(NodeFS.readFileSync(path))

const recordedFile = NodePath.join(OLD, 'recorded.json')
const readRecorded = (): Recorded =>
	NodeFS.existsSync(recordedFile)
		? JSON.parse(NodeFS.readFileSync(recordedFile, 'utf8'))
		: { time: Date.now(), states: {} }

function pick(names: ReadonlyArray<string>): ReadonlyArray<Case> {
	if (names.length === 0) return CASES
	const chosen = CASES.filter((kase) =>
		names.some(
			(name) =>
				kase.id === name ||
				kase.state.id === name ||
				kase.state.id.startsWith(`${name}/`) ||
				name === `@${kase.size.name}`,
		),
	)
	if (chosen.length === 0) throw new Error(`No case is named ${names.join(', ')}.`)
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
	const { browser, context, filming } = await openBrowser(cache, time)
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
		const at = (route: string) => `${start.origin}${route}${start.search}${start.hash}`
		const cases = pick(names)
		const shown = await pool(cases, 4, async (kase) => {
			const result = await show(context, at, kase)
			NodeFS.writeFileSync(file(OLD, kase, '.png'), result.png)
			console.log(`${result.failedStep ? 'step failed' : 'captured'}  ${kase.id}`)
			if (result.failedStep) console.log(`  ${result.failedStep}`)
			const kept = { pieces: result.pieces, landed: result.landed, failedStep: result.failedStep }
			return [kase.id, kept] as const
		})
		const films = await pool(cases.filter(filmed), 4, async (kase) => {
			const own = await filming()
			try {
				const result = await show(own, at, kase, true)
				console.log(`${result.failedStep ? 'step failed' : 'filmed'}  ${kase.id}`)
				if (result.failedStep) console.log(`  ${result.failedStep}`)
				return [kase.id, keepFilms(OLD, kase, result.films)] as const
			} finally {
				await own.close()
			}
		})
		const states = { ...recorded.states, ...Object.fromEntries(shown) }
		const motion = { ...recorded.motion, ...Object.fromEntries(films) }
		NodeFS.writeFileSync(
			recordedFile,
			JSON.stringify({ time, instance, states, motion }, null, '\t'),
		)
	} finally {
		cache.save()
		await browser.close()
	}
}

/** Starts this checkout's new App on its fixture, and stops it when `work` ends. */
async function withNewApp<T>(work: (url: string) => Promise<T>): Promise<T> {
	const port = 5400 + Math.floor(Math.random() * 500)
	// A dev stack in this checkout holds Vite's lock; this server has its own port, so it can share.
	const server = NodeChildProcess.spawn(`vp dev --port ${port} --strictPort --bypass-lock`, {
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

/** Films a case in the new App and compares each step with the old App's film. */
async function checkMotion(
	kase: Case,
	shot: (filming: true) => Promise<ReadonlyArray<Film>>,
	old: NonNullable<Recorded['motion']>[string],
	skips: (animation: Animated) => boolean,
) {
	const films = await shot(true)
	const area = areaOf(kase.state, kase.size)
	const lines: Array<string> = []
	const strips: Array<string> = []
	for (const [step, was] of old.entries()) {
		const now = films[step]
		if (!now) break
		const said = compareMotion(
			was.animations.filter((animation) => !skips(animation)),
			now.animations.filter((animation) => !skips(animation)),
		)
		const before = Array.from({ length: was.frames }, (_, index) =>
			readFrame(frameFile(OLD, kase, step, index)),
		)
		const film = compareFilms(
			before,
			now.frames.map((frame) => shrink(frame, area, FILM_SCALE)),
		)
		const strip = file(NEW, kase, `.motion-${step + 1}.png`)
		NodeFS.writeFileSync(strip, film.strip)
		strips.push(strip)
		const settled = film.ratios.at(-1) ?? 0
		const worst = film.ratios.reduce(
			(most, ratio, index) => (ratio > film.ratios[most]! ? index : most),
			0,
		)
		const frames =
			(film.ratios[worst] ?? 0) - settled > MOTION_MARGIN
				? [
						`frames differ mid-motion: ${percent(film.ratios[worst]!)} of pixels ${worst * FRAME}ms ` +
							`after the step, ${percent(settled)} once it settles`,
					]
				: []
		for (const line of [...said, ...frames]) lines.push(`step ${step + 1}: ${line}`)
	}
	return { lines, strips }
}

const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`

async function check(names: ReadonlyArray<string>) {
	const recorded = readRecorded()
	const cases = pick(names).filter((kase) => {
		const ready = NodeFS.existsSync(file(OLD, kase, '.png')) && recorded.states[kase.id]
		if (!ready) console.log(`skipped     ${kase.id}: the old App's picture is not captured yet`)
		return ready
	})
	NodeFS.mkdirSync(NEW, { recursive: true })
	const cache = new WebCache(NodePath.join(ROOT, 'web.json'))
	const results = await withNewApp(async (origin) => {
		const { browser, context, filming } = await openBrowser(cache, recorded.time)
		try {
			// The first load compiles the App; later ones reuse it.
			const at = (route: string) =>
				`${origin}/parity.html?${new URLSearchParams({ at: route, instance: recorded.instance ?? 'survival' })}`
			await show(context, at, CASES[0]!)
			return await pool(cases, 4, async (kase) => {
				const improvements = improvementsFor(kase.id)
				const skipped = new Set(improvements.flatMap(({ piece }) => (piece ? [piece] : [])))
				const kept = (pieces: ReadonlyArray<Piece>) =>
					pieces.filter((piece) => !skipped.has(piece.name))
				const old = recorded.states[kase.id]!
				const now = await show(context, at, kase)
				const pieces = comparePieces(kept(old.pieces), kept(now.pieces), {
					before: averager(NodeFS.readFileSync(file(OLD, kase, '.png'))),
					after: averager(now.png),
				})
				const picture = comparePictures(
					NodeFS.readFileSync(file(OLD, kase, '.png')),
					now.png,
					areaOf(kase.state, kase.size),
					[...old.pieces, ...now.pieces],
					[...old.pieces, ...now.pieces].filter((piece) => skipped.has(piece.name)),
				)
				const files = {
					old: file(OLD, kase, '.png'),
					new: file(NEW, kase, '.png'),
					diff: file(NEW, kase, '.diff.png'),
					crops: picture.crops.map((_, index) => file(NEW, kase, `.crop-${index + 1}.png`)),
				}
				NodeFS.writeFileSync(files.new, now.png)
				NodeFS.writeFileSync(files.diff, picture.diff)
				// The old App's pieces are in recorded.json.
				NodeFS.writeFileSync(
					file(NEW, kase, '.pieces.json'),
					JSON.stringify(now.pieces, null, '	'),
				)
				picture.crops.forEach((crop, index) => NodeFS.writeFileSync(files.crops[index]!, crop))
				const oldFilm = recorded.motion?.[kase.id]
				const motion =
					filmed(kase) && oldFilm
						? await checkMotion(
								kase,
								async () => {
									const own = await filming()
									try {
										return (await show(own, at, kase, true)).films
									} finally {
										await own.close()
									}
								},
								oldFilm,
								(animation) =>
									improvements.some(
										({ animation: part }) =>
											!!part &&
											(animation.target.includes(part) || animation.keyframes.includes(part)),
									),
							)
						: { lines: [], strips: [] }
				const margin = kase.state.margin ?? MARGIN
				const steps = [
					...(now.failedStep ? [now.failedStep] : []),
					...compareSteps(old.landed, now.landed),
				]
				const acts = steps.length === 0
				const looks = picture.leftover <= margin
				const moves = motion.lines.length === 0
				return {
					kase,
					pass: pieces.pass && looks && acts && moves,
					margin,
					looks,
					leftover: picture.leftover,
					regions: picture.regions.slice(0, 3),
					pieces,
					steps,
					acts,
					motion: motion.lines,
					moves,
					improvements,
					unanswered: now.unanswered,
					errors: now.errors,
					files: { ...files, strips: motion.strips },
				}
			})
		} finally {
			await browser.close()
		}
	})
	cache.save()

	for (const result of results) {
		const counts = Object.entries(result.pieces.counts)
			.filter(([, count]) => count > 0)
			.map(([kind, count]) => `${count} ${kind}`)
		console.log(
			`${result.pass ? 'PASS' : 'FAIL'}  ${result.kase.id}  ` +
				`pieces ${counts.length === 0 ? 'same' : counts.join(', ')}  ` +
				`leftover ${percent(result.leftover)} of ${percent(result.margin)}${result.looks ? '' : ' (over)'}  ` +
				`acts ${result.acts ? 'same' : 'differ'}  ` +
				`moves ${filmed(result.kase) ? (result.moves ? 'same' : 'differ') : 'not filmed'}`,
		)
		if (result.pass) continue
		for (const step of result.steps) console.log(`  steps: ${step}`)
		for (const line of result.motion) console.log(`  motion: ${line}`)
		for (const strip of result.files.strips) console.log(`  film ${strip}`)
		for (const line of result.pieces.lines.slice(0, 25)) console.log(`  ${line}`)
		if (result.pieces.lines.length > 25) {
			const all = file(NEW, result.kase, '.differences.txt')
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
	console.log(`\n${passed.length} of ${results.length} cases pass. Report: ${report}`)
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
