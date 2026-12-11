// One browser tab on one UI: serves its build, answers it from a world through the fake, drives it
// in virtual time, and records what a capture compares. No dev stack is involved.

import type { Browser, BrowserContext, Page, Request } from 'playwright'

import { type ExternalCache } from './external.ts'
import type { WireCall } from './fake/runtime.ts'
import { ORIGINS } from './fake/world.ts'
import { type AnimationRecord, type AreaSelectors, install, type Tree } from './page.ts'

export type { WireCall }

export type Side = 'old' | 'new'

/**
 * What a state judges. `window` is everything. `page` is the page area alone, so a page can pass
 * before the shell around it is ported: render tree, accessibility tree and animations inside
 * `PAGE_AREA`, and pixels inside its box, which keeps its size anywhere in the window. What the
 * old shell alone reads and writes is let through (see `compare`). Everything else stays
 * page-wide.
 */
export type Area = 'window' | 'page'

/**
 * The page container in both UIs, and what pages teleport out of it: to `body` (modals, menus) and
 * into the shell's own targets. Only the teleported elements count, not the shell's targets.
 */
export const PAGE_AREA: AreaSelectors = {
	box: '.router-view',
	teleports: 'body > :not(#app), #sidebar-teleport-target > *, #teleports > *',
}

export interface Viewport {
	readonly width: number
	readonly height: number
}

export interface StaticFile {
	readonly type: string
	/** On disk, so a run does not hold every build in memory. */
	readonly path: string
}

export interface SessionOptions {
	readonly browser: Browser
	readonly side: Side
	/** The side's built UI, by path. */
	readonly files: ReadonlyMap<string, StaticFile>
	/** The fake with its world, from `fakeScript`. */
	readonly fake: string
	readonly external: ExternalCache
	/** What the page's clock starts at. */
	readonly epoch: number
	readonly viewport: Viewport
	readonly area: Area
	/** A script run in the page before the App's, for the harness's own sensitivity checks. */
	readonly perturb?: string
}

export interface Capture {
	readonly label: string
	readonly png: Buffer
	readonly tree: Tree
	readonly aria: string
	readonly storage: string
	/** History entries, dialogs, clipboard, new windows and the like, in order. */
	readonly effects: ReadonlyArray<string>
	readonly wire: ReadonlyArray<WireCall>
	readonly animations: ReadonlyArray<AnimationRecord>
	/** Uncaught exceptions and `console.error`. */
	readonly errors: ReadonlyArray<string>
	/** Why this capture cannot be trusted: the page never settled. Always a failure. */
	readonly problems: ReadonlyArray<string>
	readonly warnings: ReadonlyArray<string>
}

/** Virtual time that passes after each step, in slices so every timer and answer interleaves. */
const SETTLE_SLICES = 40
export const SLICE_MS = 50
/** The fake clock's frame: it runs animation frame callbacks every 16ms. */
const FRAME_MS = 16
/** How long an answer may take in real time before the capture is unsettled. */
const NETWORK_WAIT_MS = 20_000
/** Rounds of ending animations, for leave transitions that start more when they end. */
const FINISH_ROUNDS = 10

export class Session {
	readonly page: Page
	readonly context: BrowserContext
	private readonly options: SessionOptions
	/** Each request in flight, and when it started in real time. */
	private inflight = new Map<Request, number>()
	/** Requests started so far, to tell a quiet page from one between two requests. */
	private started = 0
	private idleWaiters: Array<() => void> = []
	private wire: Array<WireCall> = []
	private animations: Array<AnimationRecord> = []
	private errors: Array<string> = []
	private problems: Array<string> = []
	private warnings: Array<string> = []
	private properties: ReadonlyArray<string> = []
	/** Virtual time passed since `epoch`, and what the clock was last paused at for new documents. */
	private elapsed = 0
	private paused = 0

	private constructor(context: BrowserContext, page: Page, options: SessionOptions) {
		this.context = context
		this.page = page
		this.options = options
	}

	static async open(options: SessionOptions): Promise<Session> {
		const context = await options.browser.newContext({
			viewport: options.viewport,
			deviceScaleFactor: 1,
			locale: 'en-US',
			timezoneId: 'UTC',
			colorScheme: 'dark',
			reducedMotion: 'no-preference',
			serviceWorkers: 'block',
		})
		await context.route(`${ORIGINS.page}/**`, async (route) => {
			const { pathname } = new URL(route.request().url())
			// A path with no file is a page of the single-page app.
			const file =
				options.files.get(pathname) ??
				(/\.\w+$/.test(pathname) ? undefined : options.files.get('/index.html'))
			if (!file) return route.fulfill({ status: 404 })
			await route.fulfill({ status: 200, contentType: file.type, path: file.path })
		})
		await options.external.attach(context)
		await context.addInitScript(install)
		await context.addInitScript(options.fake)
		// After the fake, so a planted extra request goes through it like the App's own.
		if (options.perturb) await context.addInitScript(options.perturb)
		// Each document replays the clock's calls, adding the real time between them while it runs.
		// `install` then `pauseAt` would start the frame grid at a random phase, so only `pauseAt`,
		// before any page exists.
		await context.clock.pauseAt(options.epoch)
		const page = await context.newPage()
		const cdp = await context.newCDPSession(page)
		const session = new Session(context, page, options)
		session.listen()
		// CSS animations stand still in real time and move with the virtual clock (see `tick`), so a
		// transition and a timer that waits on it always meet in the same order.
		await cdp.send('Animation.enable')
		await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 })
		return session
	}

	private listen(): void {
		const { page } = this
		page.on('request', (request) => {
			const url = request.url()
			// The UI's own modules count toward settling (a page loads its chunk) but are not wire. An
			// event source never finishes, so it never counts.
			if (url.startsWith('http') && request.resourceType() !== 'eventsource') {
				this.inflight.set(request, Date.now())
				this.started++
			}
			// What the browser loads itself, such as an image from a CDN. The App's own requests go
			// through the fake and are logged there.
			if (url.startsWith(ORIGINS.page) || !url.startsWith('http')) return
			const body = request.postData()
			this.wire.push({
				method: request.method(),
				url,
				...(body ? { body } : {}),
			})
		})
		const done = (request: Request) => {
			if (!this.inflight.delete(request)) return
			if (this.inflight.size === 0) {
				for (const resolve of this.idleWaiters.splice(0)) resolve()
			}
		}
		page.on('requestfinished', done)
		page.on('requestfailed', done)
		page.on('pageerror', (error) => this.errors.push(error.message))
		page.on('console', (message) => {
			const text = message.text().slice(0, 300)
			if (message.type() === 'error') this.errors.push(`console.error: ${text}`)
			if (message.type() === 'warning') this.warnings.push(`warning: ${text}`)
		})
	}

	async goto(path: string): Promise<void> {
		const url = `${ORIGINS.page}${path}#local=${encodeURIComponent(ORIGINS.local)}`
		await this.navigate(() => this.page.goto(url, { waitUntil: 'load' }))
		if (this.properties.length === 0) {
			this.properties = await this.page.evaluate(() => window.__parity.propertyNames())
		}
		await this.show()
	}

	/** Shows a freshly loaded page once its first answers are in, then settles it. */
	private async show(): Promise<void> {
		await this.networkIdle()
		// Every font the page declares, loaded before anything draws: a font that arrives mid-run
		// moves text at whatever virtual time it happened to land.
		await this.page.evaluate(() =>
			Promise.all(Array.from(document.fonts, (font) => font.load().catch(() => undefined))),
		)
		await this.page.evaluate(() => window.__parity.show())
		await this.settle()
	}

	/**
	 * Lets a fixed amount of virtual time pass in slices, waiting for every answer in between, then
	 * ends animations. The same steps always end at the same virtual time on either UI.
	 */
	async settle(): Promise<void> {
		await this.pass(SETTLE_SLICES)
		for (let round = 0; round < FINISH_ROUNDS; round++) {
			await this.quiet()
			await this.page.evaluate(async () => {
				await document.fonts.ready
				await Promise.all(
					Array.from(document.images)
						.filter((image) => !image.complete)
						.map(
							(image) =>
								new Promise((resolve) => {
									image.addEventListener('load', resolve, { once: true })
									image.addEventListener('error', resolve, { once: true })
								}),
						),
				)
			})
			const finished = await this.page.evaluate(() => window.__parity.finish())
			// Ending an animation can run more of the App (a leave transition removes its element).
			await this.tick(SLICE_MS)
			if (finished === 0) break
		}
		await this.networkIdle()
	}

	/** Lets `slices` of virtual time pass, waiting for every answer and a real frame before each. */
	async pass(slices: number): Promise<void> {
		for (let i = 0; i < slices; i++) {
			await this.quiet()
			await this.tick(SLICE_MS)
		}
	}

	/** Every answer in, then every observer told: what the page does next depends only on time. */
	private async quiet(): Promise<void> {
		await this.networkIdle()
		await this.paint()
	}

	private async paint(): Promise<void> {
		const stuck = await this.page.evaluate(() => window.__parity.paint())
		for (const src of stuck) this.problems.push(`unsettled: the image ${src} never loaded`)
	}

	async reload(): Promise<void> {
		await this.navigate(() => this.page.reload({ waitUntil: 'load' }))
		await this.show()
	}

	/** Opens a new document at the virtual time this one reached. */
	private async navigate(open: () => Promise<unknown>): Promise<void> {
		if (this.elapsed !== this.paused) {
			await this.context.clock.pauseAt(this.options.epoch + this.elapsed)
			this.paused = this.elapsed
		}
		await open()
	}

	/** Moves timers and every running CSS or Web animation forward by `ms` of virtual time. */
	async tick(ms: number): Promise<void> {
		// The clock's own `runFor` would keep an init script per call for the next document to
		// replay, so the page runs it; navigating carries the time over instead (see `navigate`).
		const { started, stuck } = await this.page.evaluate(
			([ms, frame, area]) => window.__parity.run(ms, frame, area),
			[ms, FRAME_MS, this.options.area === 'page' ? PAGE_AREA : undefined] as const,
		)
		for (const src of stuck) this.problems.push(`unsettled: the image ${src} never loaded`)
		this.animations.push(...started)
		this.elapsed += ms
	}

	/**
	 * Waits until nothing is in flight and three round trips through the page in a row start
	 * nothing new: an answer's handler may await more work before it sends the next request.
	 */
	private async networkIdle(): Promise<void> {
		let quiet = 0
		while (quiet < 3) {
			const started = this.started
			await this.answers()
			await this.page.evaluate(
				() =>
					new Promise<void>((resolve) => {
						const channel = new MessageChannel()
						channel.port1.onmessage = () => resolve()
						channel.port2.postMessage(null)
					}),
			)
			quiet = this.inflight.size === 0 && this.started === started ? quiet + 1 : 0
		}
	}

	private answers(): Promise<void> {
		if (this.inflight.size === 0) return Promise.resolve()
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				const now = Date.now()
				for (const [request, since] of this.inflight) {
					if (now - since < NETWORK_WAIT_MS) continue
					this.inflight.delete(request)
					this.problems.push(`unsettled: no answer to ${request.url()}`)
				}
				resolve()
			}, NETWORK_WAIT_MS)
			this.idleWaiters.push(() => {
				clearTimeout(timer)
				resolve()
			})
		})
	}

	/** Records the page as it is now, and everything it did since the last capture. */
	async capture(label: string): Promise<Capture> {
		const page = this.options.area === 'page'
		const input = { replace: [], properties: this.properties, ...(page ? { area: PAGE_AREA } : {}) }
		const read = () => this.page.evaluate((input) => window.__parity.readTree(input), input)
		// No virtual time passes here, so only a late answer can change the page between reads.
		let tree = await read()
		for (let round = 0; ; round++) {
			await this.networkIdle()
			const again = await read()
			if (JSON.stringify(again) === JSON.stringify(tree)) break
			tree = again
			if (round === 4) {
				this.problems.push('unstable: the page kept changing with the clock stopped')
				break
			}
		}
		const hashes = await this.page.evaluate((urls) => window.__parity.hashAssets(urls), tree.assets)
		tree = withAssetHashes(tree, hashes)
		const [x = 0, y = 0, width = 0, height = 0] = tree.box ?? []
		const clip = tree.box ? { clip: { x, y, width, height } } : {}
		// A frame can still be rasterizing; two shots in a row that agree are the settled picture.
		const shoot = () =>
			this.page.screenshot({ caret: 'hide', animations: 'allow', scale: 'css', ...clip })
		let png = await shoot()
		for (let shot = 0; ; shot++) {
			const again = await shoot()
			if (again.equals(png)) break
			png = again
			if (shot === 4) {
				this.problems.push('unstable: the screenshot kept changing')
				break
			}
		}
		const roots = page
			? [this.page.locator(PAGE_AREA.box), ...(await this.page.locator(PAGE_AREA.teleports).all())]
			: [this.page.locator('body')]
		const aria = (await Promise.all(roots.map((root) => root.ariaSnapshot()))).join('\n')
		const storage = await this.page.evaluate(() => window.__parity.readStorage())
		const effects = await this.page.evaluate(() => window.__parity.takeEffects())
		const fake = await this.page.evaluate(() => ({
			wire: window.__fake.takeWire(),
			problems: window.__fake.takeProblems(),
		}))
		return {
			label,
			png,
			tree,
			aria,
			storage,
			effects,
			wire: [...fake.wire, ...this.wire.splice(0)],
			animations: this.animations.splice(0),
			errors: this.errors.splice(0),
			problems: [...this.problems.splice(0), ...fake.problems],
			warnings: this.warnings.splice(0),
		}
	}

	async close(): Promise<void> {
		await this.context.close()
	}
}

function withAssetHashes(tree: Tree, hashes: Readonly<Record<string, string>>): Tree {
	const swap = (value: string) => {
		let out = value
		for (const [url, hash] of Object.entries(hashes)) out = out.split(url).join(hash)
		return out
	}
	return {
		...tree,
		styles: tree.styles.map(swap),
		nodes: tree.nodes.map((node) =>
			node.a
				? { ...node, a: Object.fromEntries(Object.entries(node.a).map(([k, v]) => [k, swap(v)])) }
				: node,
		),
		assets: [],
	}
}
