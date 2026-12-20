// Drives one App through a state in a hidden Chromium and records what it shows.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import { type BrowserContext, chromium, type Page } from 'playwright-core'

import { collect, type Piece } from './elements.ts'
import { areaOf, type Case, type Step } from './states.ts'

/** What the App showed after each step: the route, and which tabs or links read as current. */
export interface Landed {
	readonly path: string
	readonly current: ReadonlyArray<string>
	/** Whether a dialog, such as a modal, is open. */
	readonly dialog: boolean
}

export interface Shown {
	readonly png: Buffer
	/** The pieces in the page's own area. */
	readonly pieces: ReadonlyArray<Piece>
	readonly landed: ReadonlyArray<Landed>
	/** The step that could not be done, said for a person. */
	readonly failedStep: string | null
	/** Calls the fake clients had no answer for. Always empty for the old App. */
	readonly unanswered: ReadonlyArray<string>
	readonly errors: ReadonlyArray<string>
}

const cors = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': '*',
	'access-control-allow-methods': '*',
}

interface Saved {
	readonly status: number
	readonly headers: Record<string, string>
	readonly body: string
}

/**
 * Answers for every request that leaves the machine, kept in `file` so both Apps see the same
 * Modrinth data every run. A request never seen before goes out once and is kept.
 */
export class WebCache {
	private readonly file: string
	private readonly saved: Map<string, Saved>
	fetched = 0

	constructor(file: string) {
		this.file = file
		this.saved = NodeFS.existsSync(file)
			? new Map(Object.entries(JSON.parse(NodeFS.readFileSync(file, 'utf8'))))
			: new Map()
	}

	async attach(context: BrowserContext): Promise<void> {
		await context.route(
			(url) =>
				!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
				!url.hostname.endsWith('.localhost'),
			async (route) => {
				const request = route.request()
				if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
				const key = `${request.method()} ${request.url()} ${request.postData() ?? ''}`
				let saved = this.saved.get(key)
				if (!saved) {
					const response = await route.fetch().catch(() => null)
					if (!response) return route.abort()
					saved = {
						status: response.status(),
						headers: response.headers(),
						body: (await response.body()).toString('base64'),
					}
					this.saved.set(key, saved)
					this.fetched++
				}
				return route.fulfill({
					status: saved.status,
					headers: { ...saved.headers, ...cors },
					body: Buffer.from(saved.body, 'base64'),
				})
			},
		)
	}

	save(): void {
		if (this.fetched === 0) return
		NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true })
		NodeFS.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.saved)))
	}
}

/**
 * A hidden Chromium, dark, with its clock at `time` for every page. Still pictures share one
 * context, where the clock stands still and motion is off. Each film gets a context of its own
 * from `filming`, since `film` steps the clock, and a clock is the whole context's.
 */
export async function openBrowser(cache: WebCache, time: number) {
	const browser = await chromium.launch()
	const open = async (motion: boolean) => {
		const context = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			colorScheme: 'dark',
			reducedMotion: motion ? 'no-preference' : 'reduce',
		})
		await cache.attach(context)
		if (motion) await context.clock.install({ time })
		else await context.clock.setFixedTime(time)
		return context
	}
	return { browser, context: await open(false), filming: () => open(true) }
}

const ROLES = ['tab', 'link', 'button', 'menuitem', 'checkbox', 'radio', 'option'] as const

const describe = (step: Step): string =>
	'click' in step
		? `click "${step.click}"`
		: 'clickText' in step
			? `click the text "${step.clickText}"`
			: 'clickFirst' in step
				? `click the first ${step.clickFirst}`
				: 'hover' in step
					? `point at "${step.hover}"`
					: 'hoverFirst' in step
						? `point at the first ${step.hoverFirst}`
						: 'focus' in step
							? `tab to "${step.focus}"`
							: 'press' in step
								? `press ${step.press}`
								: `type "${step.type}" into the "${step.into}" box`

/** A step that leaves the pointer or focus where the picture should show it. */
const points = (step: Step) => 'hover' in step || 'hoverFirst' in step || 'focus' in step

/** Whatever answers to `name`: a control in any role, or else its exact text. */
const named = (page: Page, name: string) =>
	ROLES.map((role) => page.getByRole(role, { name, exact: true }))
		.reduce((all, next) => all.or(next))
		.or(page.getByText(name, { exact: true }))
		.filter({ visible: true })

async function perform(page: Page, step: Step): Promise<void> {
	if ('press' in step) return page.keyboard.press(step.press)
	if ('hoverFirst' in step) {
		await page.locator(step.hoverFirst).filter({ visible: true }).first().hover({ timeout: 5000 })
		return
	}
	if ('hover' in step) {
		await named(page, step.hover)
			.nth(step.last ? -1 : 0)
			.hover({ timeout: 8000 })
			.catch(() => {
				throw new Error(`nothing named "${step.hover}" to point at`)
			})
		return
	}
	if ('focus' in step) {
		// A key first, so the browser shows focus as it does for a keyboard.
		await page.keyboard.press('Tab')
		const field = page
			.getByPlaceholder(new RegExp(step.focus, 'i'))
			.filter({ visible: true })
			.first()
		const target = (await field.count()) > 0 ? field : named(page, step.focus).first()
		await target.focus({ timeout: 8000 }).catch(() => {
			throw new Error(`nothing named "${step.focus}" to tab to`)
		})
		return
	}
	if ('clickText' in step) {
		await page
			.getByText(step.clickText, { exact: true })
			.filter({ visible: true })
			.first()
			.click({ timeout: 5000 })
		return
	}
	if ('clickFirst' in step) {
		await page.locator(step.clickFirst).filter({ visible: true }).first().click({ timeout: 5000 })
		return
	}
	if ('type' in step) {
		const box = page
			.getByPlaceholder(new RegExp(step.into, 'i'))
			.or(page.getByRole('searchbox', { name: new RegExp(step.into, 'i') }))
			.or(page.getByRole('textbox', { name: new RegExp(step.into, 'i') }))
			.filter({ visible: true })
			.first()
		await box.fill(step.type, { timeout: 5000 })
		return
	}
	// One locator for every way to name it, so the click waits for whichever shows up.
	await named(page, step.click)
		.nth(step.last ? -1 : 0)
		.click({ timeout: 8000 })
		.catch(() => {
			throw new Error(`nothing named "${step.click}" to click`)
		})
}

/** Waits for the page to stop loading, as far as a few seconds allow. */
async function settle(page: Page): Promise<void> {
	await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
	await page.waitForTimeout(700)
}

async function landed(page: Page): Promise<Landed> {
	const current = await page
		.locator('[aria-selected="true"], [aria-current="page"], [aria-current="true"]')
		.filter({ visible: true })
		.evaluateAll((elements) =>
			elements.map((element) => (element.textContent ?? '').trim()).filter((text) => text !== ''),
		)
	return {
		path: new URL(page.url()).pathname.replace(/\/instance\/[^/]+/, '/instance/:id'),
		current: [...new Set(current)].sort(),
		dialog: await page
			.locator('[role=dialog], [role=alertdialog], dialog[open]')
			.filter({ visible: true })
			.count()
			.then((count) => count > 0),
	}
}

/** One animation a step started, as the page's Web Animations list it. */
export interface Animated {
	/** What it moves: the element's label or text, or its tag. */
	readonly target: string
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
	/** Each property it animates, with the values it passes through. */
	readonly keyframes: string
	readonly duration: number
	readonly delay: number
	readonly easing: string
	readonly iterations: number | 'forever'
	/** When it began, in milliseconds after the step. */
	readonly start: number
}

export interface Film {
	readonly animations: ReadonlyArray<Animated>
	/** The screen every `FRAME` milliseconds from the step on. */
	readonly frames: ReadonlyArray<Buffer>
}

/** How often `film` steps the clock, and how often it takes a frame, in milliseconds. */
const TICK = 16
export const FRAME = 48
/** How long a film runs at least, so a tooltip's delay is inside it, and at most. */
const [SHORTEST, LONGEST] = [640, 2000]

// Page scripts: text, since they run in the page, where this package has no types.
const FILM_START = `(() => {
	const known = new WeakSet(document.getAnimations())
	window.__parity = { known, born: new WeakMap(), seen: [], start: performance.now() }
})()`
/**
 * Pauses every animation the step started at the time the stepped clock says it has run, so each
 * frame shows the same moment in both Apps however long the screenshot takes. Answers how many
 * finite ones are still running.
 */
const FILM_TICK = `(() => {
	const film = window.__parity
	const now = performance.now()
	const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim().slice(0, 40)
	const name = (element) => {
		if (!(element instanceof Element)) return 'page'
		const said = element.getAttribute('aria-label') || clean(element.textContent)
		return element.tagName.toLowerCase() + (said ? ' "' + said + '"' : '')
	}
	let running = 0
	for (const animation of document.getAnimations()) {
		// One that follows scrolling, not time, has no moment to show.
		if (film.known.has(animation) || animation.timeline !== document.timeline) continue
		const effect = animation.effect
		const timing = effect.getComputedTiming()
		if (!film.born.has(animation)) {
			film.born.set(animation, now)
			const box = effect.target?.getBoundingClientRect?.() ?? { x: 0, y: 0, width: 0, height: 0 }
			const frames = effect.getKeyframes()
			const skip = ['offset', 'computedOffset', 'easing', 'composite']
			const properties = [...new Set(frames.flatMap((frame) => Object.keys(frame).filter((key) => !skip.includes(key))))].sort()
			const easings = frames.map((frame) => frame.easing).filter((easing) => easing && easing !== 'linear')
			film.seen.push({
				target: name(effect.target),
				x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height),
				keyframes: properties.map((property) => property + ' ' + frames.map((frame) => frame[property]).filter((value) => value !== undefined).join(' > ')).join('; '),
				duration: Math.round(timing.duration), delay: Math.round(timing.delay),
				easing: [effect.getTiming().easing, ...easings].join(', '),
				iterations: timing.iterations === Infinity ? 'forever' : timing.iterations,
				start: Math.round(now - film.start),
			})
		}
		const ran = now - film.born.get(animation)
		if (timing.iterations !== Infinity && ran >= timing.endTime) {
			animation.finish()
			continue
		}
		animation.pause()
		animation.currentTime = ran
		if (timing.iterations !== Infinity) running++
	}
	return running
})()`
/** Lets go of what the film still holds: what has an end reaches it, the rest runs on. */
const FILM_END = `(() => {
	const film = window.__parity
	for (const animation of document.getAnimations()) {
		if (film.known.has(animation) || !film.born.has(animation)) continue
		if (animation.effect.getComputedTiming().iterations === Infinity) animation.play()
		else animation.finish()
	}
	return film.seen
})()`

/**
 * Films the step `act` does: the clock stands still while it acts, then moves `TICK` at a time
 * with a frame every `FRAME`, until the step's animations have ended and `SHORTEST` has passed.
 */
async function film(page: Page, act: () => Promise<void>): Promise<Film> {
	// A little ahead, since the page's clock runs on while the pause is sent.
	await page.clock.pauseAt(((await page.evaluate('Date.now()')) as number) + 100)
	await page.evaluate(FILM_START)
	await act()
	const frames: Array<Buffer> = []
	let quiet = 0
	for (let at = 0; at <= LONGEST; at += TICK) {
		const running = (await page.evaluate(FILM_TICK)) as number
		if (at % FRAME === 0) frames.push(await page.screenshot({ caret: 'hide' }))
		quiet = running === 0 ? quiet + TICK : 0
		if (at >= SHORTEST && quiet > FRAME && at % FRAME === 0) break
		await page.clock.runFor(TICK)
	}
	const animations = (await page.evaluate(FILM_END)) as ReadonlyArray<Animated>
	await page.clock.resume()
	return { animations, frames }
}

/**
 * Opens a case's state in the App at `url(route)`, does its steps, and records the screen. With
 * `filming`, it films each step's motion instead, and the picture is of where the steps ended.
 */
export async function show(
	context: BrowserContext,
	url: (route: string) => string,
	{ state, size }: Case,
	filming = false,
): Promise<Shown & { readonly films: ReadonlyArray<Film> }> {
	const page = await context.newPage()
	await page.setViewportSize({ width: size.width, height: size.height })
	const unanswered = new Set<string>()
	const errors = new Set<string>()
	page.on('console', (message) => {
		const missing = /^\[fixture\] no answer for (.+)$/.exec(message.text())
		if (missing?.[1]) unanswered.add(missing[1])
		// Effect's logger prints a failed view at log level, as "ERROR (#n): ...".
		else if (message.type() === 'error' || /\b(ERROR|FATAL)\b/.test(message.text()))
			errors.add(message.text().slice(0, 300))
	})
	page.on('pageerror', (error) => errors.add(error.message.slice(0, 300)))
	try {
		// The first load compiles the App, which takes minutes while other checkouts build too.
		await page.goto(url(state.at), { timeout: 180_000 })
		await settle(page)
		const steps: Array<Landed> = []
		const films: Array<Film> = []
		let failedStep: string | null = null
		for (const [index, step] of state.steps.entries()) {
			try {
				if (filming) films.push(await film(page, () => perform(page, step)))
				else await perform(page, step)
			} catch (error) {
				const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
				failedStep = `step ${index + 1}, ${describe(step)}: ${reason}`
				if (filming) await page.clock.resume()
				break
			}
			await settle(page)
			steps.push(await landed(page))
		}
		const last = state.steps.at(-1)
		if (!last || !points(last)) {
			// Off every control and out of focus, so no hover or tooltip shows.
			await page.mouse.move(size.width - 1, size.height - 1)
			await page.evaluate('document.activeElement?.blur()')
			// A tooltip from the last click can outlive the mouse; only a pointing step shows one.
			await page.addStyleTag({
				content: '[role=tooltip], .v-popper__popper { display: none !important; }',
			})
		}
		await page.waitForTimeout(600)
		return {
			png: await page.screenshot({ animations: 'disabled', caret: 'hide' }),
			pieces: (await page.evaluate(collect(areaOf(state, size)))) as ReadonlyArray<Piece>,
			landed: steps,
			failedStep,
			unanswered: [...unanswered].sort(),
			errors: [...errors],
			films,
		}
	} finally {
		await page.close()
	}
}

/** Runs `work` over `items`, `limit` at a time, in order of the results. */
export async function pool<T, R>(
	items: ReadonlyArray<T>,
	limit: number,
	work: (item: T) => Promise<R>,
): Promise<Array<R>> {
	const results: Array<R> = []
	let next = 0
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++
				results[index] = await work(items[index]!)
			}
		}),
	)
	return results
}
