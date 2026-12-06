// One browser tab on one UI: opens it on the App's origin, drives it in virtual time, and records
// what a capture compares.

import type { Browser, BrowserContext, Page, Request } from 'playwright'

import { type ExternalCache } from './external.ts'
import { type AnimationRecord, install, type Tree } from './page.ts'

export type Side = 'old' | 'new'

export interface Viewport {
	readonly width: number
	readonly height: number
}

export interface SessionOptions {
	readonly browser: Browser
	readonly side: Side
	/** `http://alice.localhost:1474/#local=...`, the tab the runner prints. */
	readonly tabUrl: string
	/** Where the new UI's server listens; requests for the App's origin go there for `new`. */
	readonly newUiOrigin: string
	readonly external: ExternalCache
	/** Text to swap out of every recorded value, longest first: the local secret and the like. */
	readonly replace: ReadonlyArray<readonly [string, string]>
	/** What the page's clock starts at. */
	readonly epoch: number
	readonly viewport: Viewport
	/** A script run in the page before the App's, for the harness's own sensitivity checks. */
	readonly perturb?: string
}

export interface WireCall {
	readonly method: string
	readonly url: string
	readonly body?: string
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
	/**
	 * What servers pushed over sockets, and when sockets closed: input from the real stack in real
	 * time, which can make a UI fetch again. Not compared; it says whether two runs had one input.
	 */
	readonly live: ReadonlyArray<string>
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

/** Requests the harness never records: the UI's own modules and assets, and its dev server. */
function isUiRequest(url: string, appOrigin: string): boolean {
	return (
		url.startsWith(appOrigin) ||
		url.startsWith('ws://') ||
		url.startsWith('data:') ||
		url.startsWith('blob:')
	)
}

export class Session {
	readonly page: Page
	readonly context: BrowserContext
	private readonly options: SessionOptions
	private readonly appOrigin: string
	/** Each request in flight, and when it started in real time. */
	private inflight = new Map<Request, number>()
	/** Requests started so far, to tell a quiet page from one between two requests. */
	private started = 0
	private idleWaiters: Array<() => void> = []
	private wire: Array<WireCall> = []
	private live: Array<string> = []
	private animations: Array<AnimationRecord> = []
	private errors: Array<string> = []
	private problems: Array<string> = []
	private warnings: Array<string> = []
	private properties: ReadonlyArray<string> = []

	private constructor(context: BrowserContext, page: Page, options: SessionOptions) {
		this.context = context
		this.page = page
		this.options = options
		this.appOrigin = new URL(options.tabUrl).origin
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
		const appOrigin = new URL(options.tabUrl).origin
		if (options.side === 'new') {
			// The App only answers its frontend's origin, so the new UI is served under that same origin.
			await context.route(`${appOrigin}/**`, async (route) => {
				const url = new URL(route.request().url())
				const response = await route.fetch({
					url: options.newUiOrigin + url.pathname + url.search,
				})
				await route.fulfill({ response })
			})
		}
		await options.external.attach(context)
		await context.addInitScript(install)
		if (options.perturb) await context.addInitScript(options.perturb)
		const page = await context.newPage()
		const cdp = await context.newCDPSession(page)
		const session = new Session(context, page, options)
		session.listen()
		await page.clock.install({ time: options.epoch })
		await page.clock.pauseAt(options.epoch + 1)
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
			if (isUiRequest(url, this.appOrigin)) return
			const body = request.postData()
			this.wire.push({
				method: request.method(),
				url: this.normalize(url),
				...(body ? { body: this.normalizeBody(body) } : {}),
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
		page.on('websocket', (socket) => {
			// The dev server's own socket is the UI's tooling, not the App's wire.
			if (new URL(socket.url()).host === new URL(this.appOrigin).host) return
			const url = this.normalize(socket.url())
			socket.on('framereceived', ({ payload }) => {
				this.live.push(
					`${url} ${typeof payload === 'string' ? this.normalizeBody(payload) : 'binary'}`,
				)
			})
			socket.on('close', () => this.live.push(`${url} closed`))
			socket.on('framesent', ({ payload }) => {
				this.wire.push({
					method: 'WS',
					url: this.normalize(socket.url()),
					body:
						typeof payload === 'string'
							? this.normalizeBody(payload)
							: `binary ${payload.toString('base64')}`,
				})
			})
		})
		page.on('pageerror', (error) => this.errors.push(this.normalize(error.message)))
		page.on('console', (message) => {
			const text = this.normalize(message.text()).slice(0, 300)
			if (message.type() === 'error') this.errors.push(`console.error: ${text}`)
			if (message.type() === 'warning') this.warnings.push(`warning: ${text}`)
		})
	}

	normalize(value: string): string {
		let out = value
		for (const [from, to] of this.options.replace) out = out.split(from).join(to)
		return out
	}

	private normalizeBody(body: string): string {
		let text = body
		try {
			text = JSON.stringify(sortKeys(JSON.parse(body)))
		} catch {}
		return this.normalize(text)
	}

	async goto(path: string): Promise<void> {
		const tab = new URL(this.options.tabUrl)
		const url = new URL(path, tab)
		url.hash = tab.hash
		await this.page.goto(url.href, { waitUntil: 'load' })
		if (this.properties.length === 0) {
			this.properties = await this.page.evaluate(() => window.__parity.propertyNames())
		}
		await this.show()
	}

	/** Shows a freshly loaded page once its first answers are in, then settles it. */
	private async show(): Promise<void> {
		await this.networkIdle()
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
		await this.page.evaluate(() => window.__parity.paint())
	}

	async reload(): Promise<void> {
		await this.page.reload({ waitUntil: 'load' })
		await this.show()
	}

	/** Moves timers and every running CSS or Web animation forward by `ms` of virtual time. */
	async tick(ms: number): Promise<void> {
		// The fake clock runs two frames' callbacks back to back where a browser draws between
		// them. Steps of one frame each, with a draw between, put that draw back.
		for (let left = ms; left > 0; left -= FRAME_MS) {
			const step = Math.min(FRAME_MS, left)
			if (left < ms) await this.page.evaluate(() => window.__parity.paint())
			this.animations.push(
				...(await this.page.evaluate((step) => window.__parity.advance(step), step)),
			)
			await this.page.clock.runFor(step)
		}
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
					this.problems.push(`unsettled: no answer to ${this.normalize(request.url())}`)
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
		const input = { replace: this.options.replace, properties: this.properties }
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
		// A frame can still be rasterizing; two shots in a row that agree are the settled picture.
		const shoot = () => this.page.screenshot({ caret: 'hide', animations: 'allow', scale: 'css' })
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
		const aria = this.normalize(await this.page.locator('body').ariaSnapshot())
		const storage = this.normalize(await this.page.evaluate(() => window.__parity.readStorage()))
		const effects = (await this.page.evaluate(() => window.__parity.takeEffects())).map((line) =>
			this.normalize(line),
		)
		return {
			label,
			png,
			tree,
			aria,
			storage,
			effects,
			wire: this.wire.splice(0),
			live: this.live.splice(0),
			animations: this.animations.splice(0),
			errors: this.errors.splice(0),
			problems: this.problems.splice(0),
			warnings: this.warnings.splice(0),
		}
	}

	async close(): Promise<void> {
		await this.context.close()
	}
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys)
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([key, inner]) => [key, sortKeys(inner)]),
		)
	}
	return value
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
