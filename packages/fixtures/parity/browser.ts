// Drives one App through a state in a hidden Chromium and records what it shows.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import { type BrowserContext, chromium, type Page } from 'playwright-core'

import { collect, type Piece } from './elements.ts'
import { areaOf, type State, type Step } from './states.ts'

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

/** A hidden Chromium at 1280 by 800, dark, with its clock fixed at `time` for every page. */
export async function openBrowser(cache: WebCache, time: number) {
	const browser = await chromium.launch()
	const context = await browser.newContext({
		viewport: { width: 1280, height: 800 },
		colorScheme: 'dark',
		reducedMotion: 'reduce',
	})
	await cache.attach(context)
	await context.clock.setFixedTime(time)
	return { browser, context }
}

const ROLES = ['tab', 'link', 'button', 'menuitem', 'checkbox', 'radio', 'option'] as const

const describe = (step: Step): string =>
	'click' in step
		? `click "${step.click}"`
		: 'clickText' in step
			? `click the text "${step.clickText}"`
			: 'clickFirst' in step
				? `click the first ${step.clickFirst}`
				: `type "${step.type}" into the "${step.into}" box`

async function perform(page: Page, step: Step): Promise<void> {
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
	const named = ROLES.map((role) => page.getByRole(role, { name: step.click, exact: true })).reduce(
		(all, next) => all.or(next),
	)
	await named
		.or(page.getByText(step.click, { exact: true }))
		.filter({ visible: true })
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

/**
 * Opens `state` in the App at `url(route)`, does its steps, and records the screen.
 */
export async function show(
	context: BrowserContext,
	url: (route: string) => string,
	state: State,
): Promise<Shown> {
	const page = await context.newPage()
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
		await page.goto(url(state.at))
		await settle(page)
		const steps: Array<Landed> = []
		let failedStep: string | null = null
		for (const [index, step] of state.steps.entries()) {
			try {
				await perform(page, step)
			} catch (error) {
				const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
				failedStep = `step ${index + 1}, ${describe(step)}: ${reason}`
				break
			}
			await settle(page)
			steps.push(await landed(page))
		}
		// Off every control and out of focus, so no hover or tooltip shows.
		await page.mouse.move(1279, 799)
		await page.evaluate('document.activeElement?.blur()')
		// A tooltip from the last click can outlive the mouse; no state is meant to show one.
		await page.addStyleTag({
			content: '[role=tooltip], .v-popper__popper { display: none !important; }',
		})
		await page.waitForTimeout(600)
		return {
			png: await page.screenshot({ animations: 'disabled', caret: 'hide' }),
			pieces: (await page.evaluate(collect(areaOf(state)))) as ReadonlyArray<Piece>,
			landed: steps,
			failedStep,
			unanswered: [...unanswered].sort(),
			errors: [...errors],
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
