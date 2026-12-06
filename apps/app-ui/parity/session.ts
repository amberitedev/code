// One browser tab on one UI: opens it on the App's origin, drives it in virtual time, and records
// what a capture compares.

import type { Browser, BrowserContext, CDPSession, Page, Request } from 'playwright'

import { type ExternalCache } from './external.ts'
import { hashAssets, propertyNames, readTree, type Tree } from './page.ts'

export type Side = 'old' | 'new'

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
	/** A script run in the page before the App's, for the harness's own sensitivity checks. */
	readonly perturb?: string
}

export interface WireCall {
	readonly method: string
	readonly url: string
	readonly body?: string
}

export interface AnimationRecord {
	readonly type: string
	readonly name: string
	readonly target: string
	readonly duration: number
	readonly delay: number
	readonly easing: string
	readonly iterations: number
	readonly keyframes: string
}

export interface Capture {
	readonly label: string
	readonly png: Buffer
	readonly tree: Tree
	readonly aria: string
	readonly wire: ReadonlyArray<WireCall>
	readonly animations: ReadonlyArray<AnimationRecord>
	readonly errors: ReadonlyArray<string>
	readonly warnings: ReadonlyArray<string>
}

/** The one moment every run starts from, so dates the UI prints from "now" agree. */
const EPOCH = Date.parse('2026-12-01T12:00:00.000Z')
/** Virtual time that passes after each step, in slices so every timer and answer interleaves. */
const SETTLE_SLICES = 40
const SLICE_MS = 50
/** How long an answer may take in real time before the step is reported as unsettled. */
const NETWORK_WAIT_MS = 20_000
const VIEWPORT = { width: 1280, height: 800 }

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
	private readonly cdp: CDPSession
	private readonly options: SessionOptions
	private readonly appOrigin: string
	private inflight = new Set<Request>()
	/** Requests started so far, to tell a quiet page from one between two requests. */
	private started = 0
	private idleWaiters: Array<() => void> = []
	private wire: Array<WireCall> = []
	private animations: Array<AnimationRecord> = []
	private errors: Array<string> = []
	private warnings: Array<string> = []
	private properties: ReadonlyArray<string> = []
	private readonly clientIds = new Map<string, string>()
	private readonly serverValues = new Set<string>()

	private constructor(
		context: BrowserContext,
		page: Page,
		cdp: CDPSession,
		options: SessionOptions,
	) {
		this.context = context
		this.page = page
		this.cdp = cdp
		this.options = options
		this.appOrigin = new URL(options.tabUrl).origin
	}

	static async open(options: SessionOptions): Promise<Session> {
		const context = await options.browser.newContext({
			viewport: VIEWPORT,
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
				const response = await route.fetch({ url: options.newUiOrigin + url.pathname + url.search })
				await route.fulfill({ response })
			})
		}
		await options.external.attach(context, appOrigin, options.replace)
		if (options.perturb) await context.addInitScript(options.perturb)
		const page = await context.newPage()
		const cdp = await context.newCDPSession(page)
		const session = new Session(context, page, cdp, options)
		session.listen()
		await page.clock.install({ time: EPOCH })
		await page.clock.pauseAt(EPOCH + 1)
		await cdp.send('Animation.enable')
		// CSS animations stand still in real time and move with the virtual clock (see `tick`), so a
		// transition and a timer that waits on it always meet in the same order.
		await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 })
		return session
	}

	private listen(): void {
		const { page, cdp } = this
		page.on('request', (request) => {
			const url = request.url()
			// The UI's own modules count toward settling (a page loads its chunk) but are not wire.
			if (url.startsWith('http')) {
				this.inflight.add(request)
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
			void this.learnServerValues(request)
			if (this.inflight.size === 0) {
				for (const resolve of this.idleWaiters.splice(0)) resolve()
			}
		}
		page.on('requestfinished', done)
		page.on('requestfailed', done)
		page.on('websocket', (socket) => {
			// The dev server's own socket is the UI's tooling, not the App's wire.
			if (new URL(socket.url()).host === new URL(this.appOrigin).host) return
			socket.on('framesent', ({ payload }) => {
				if (typeof payload !== 'string') return
				this.wire.push({
					method: 'WS',
					url: this.normalize(socket.url()),
					body: this.normalizeBody(payload),
				})
			})
		})
		page.on('pageerror', (error) => this.errors.push(this.normalize(error.message)))
		page.on('console', (message) => {
			if (message.type() === 'error' || message.type() === 'warning') {
				this.warnings.push(`${message.type()}: ${this.normalize(message.text()).slice(0, 300)}`)
			}
		})
		cdp.on('Animation.animationStarted', ({ animation }) => {
			void this.recordAnimation(animation)
		})
	}

	private async recordAnimation(animation: {
		type: string
		name: string
		source?: {
			duration: number
			delay: number
			easing: string
			iterations: number
			backendNodeId?: number
			keyframesRule?: { keyframes: Array<{ offset: string; easing: string; style?: string }> }
		}
	}): Promise<void> {
		const source = animation.source
		let target = '?'
		if (source?.backendNodeId !== undefined) {
			try {
				const { object } = await this.cdp.send('DOM.resolveNode', {
					backendNodeId: source.backendNodeId,
				})
				if (object.objectId) {
					const { result } = await this.cdp.send('Runtime.callFunctionOn', {
						objectId: object.objectId,
						functionDeclaration: `function () {
							const parts = []
							let node = this
							while (node && node !== document.body && node.parentNode) {
								parts.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node))
								node = node.parentNode
							}
							return node === document.body ? 'body/' + parts.join('/') : 'detached'
						}`,
						returnByValue: true,
					})
					target = String(result.value)
				}
			} catch {
				target = 'gone'
			}
		}
		this.animations.push({
			type: animation.type,
			name: animation.name,
			target,
			duration: source?.duration ?? 0,
			delay: source?.delay ?? 0,
			easing: source?.easing ?? '',
			iterations: source?.iterations ?? 1,
			keyframes: JSON.stringify(source?.keyframesRule?.keyframes ?? []),
		})
	}

	/** Values a later request may echo, which stay as they are; anything else random is renamed. */
	private async learnServerValues(request: Request): Promise<void> {
		try {
			const response = await request.response()
			const type = response?.headers()['content-type'] ?? ''
			if (!response || !type.includes('json')) return
			const text = await response.text()
			for (const match of text.matchAll(UUID)) this.serverValues.add(match[0])
		} catch {}
	}

	normalize(value: string): string {
		let out = value
		for (const [from, to] of this.options.replace) out = out.split(from).join(to)
		return out
	}

	/**
	 * JSON with sorted keys, and every UUID the client made up (an op id) renamed by order of first
	 * use, so two runs that each draw their own still compare.
	 */
	private normalizeBody(body: string): string {
		let text = body
		try {
			text = JSON.stringify(sortKeys(JSON.parse(body)))
		} catch {}
		text = this.normalize(text)
		return text.replace(UUID, (id) => {
			if (this.serverValues.has(id)) return id
			let name = this.clientIds.get(id)
			if (!name) {
				name = `<client-id-${this.clientIds.size + 1}>`
				this.clientIds.set(id, name)
			}
			return name
		})
	}

	async goto(path: string): Promise<void> {
		const tab = new URL(this.options.tabUrl)
		const url = new URL(path, tab)
		url.hash = tab.hash
		await this.page.goto(url.href, { waitUntil: 'load' })
		if (this.properties.length === 0) this.properties = await this.page.evaluate(propertyNames)
		await this.settle()
	}

	/** Lets virtual time pass in slices, waiting for every answer in between, then ends animations. */
	async settle(slices = SETTLE_SLICES): Promise<void> {
		for (let i = 0; i < slices; i++) {
			await this.networkIdle()
			await this.tick(SLICE_MS)
		}
		await this.networkIdle()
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
			for (const animation of document.getAnimations()) {
				if (animation.timeline !== document.timeline) continue
				const timing = animation.effect?.getComputedTiming()
				if (timing && timing.iterations === Infinity) {
					animation.pause()
					animation.currentTime = 0
				} else {
					animation.finish()
				}
			}
		})
		// Ending an animation can run more of the App (a leave transition removes its element).
		await this.tick(SLICE_MS)
		await this.networkIdle()
	}

	/** Moves timers and every running CSS or Web animation forward by `ms` of virtual time. */
	async tick(ms: number): Promise<void> {
		await this.page.evaluate((ms) => {
			for (const animation of document.getAnimations()) {
				// A scroll-driven animation follows its scroller, not time.
				if (animation.playState !== 'running' || animation.timeline !== document.timeline) continue
				animation.currentTime = Number(animation.currentTime ?? 0) + ms
			}
		}, ms)
		await this.page.clock.runFor(ms)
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
				const pending = Array.from(this.inflight, (request) => this.normalize(request.url()))
				this.warnings.push(`unsettled: still waiting on ${pending.join(', ')}`)
				// A stream (a log tail, an event source) never finishes; stop counting it.
				this.inflight.clear()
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
		const read = () =>
			this.page.evaluate(readTree, { replace: this.options.replace, properties: this.properties })
		let tree = await read()
		// A tree that still changes was captured too early; settle again until two reads agree.
		for (let round = 0; round < 5; round++) {
			await this.settle(4)
			const again = await read()
			if (JSON.stringify(again) === JSON.stringify(tree)) break
			tree = again
			if (round === 4) this.warnings.push('unstable: the page kept changing')
		}
		const hashes = await this.page.evaluate(hashAssets, tree.assets)
		tree = withAssetHashes(tree, hashes)
		const running = await this.page.evaluate(() =>
			document
				.getAnimations()
				.filter((a) => a.playState === 'running')
				.map(
					(a) =>
						`${a.constructor.name} ${'transitionProperty' in a ? a.transitionProperty : 'animationName' in a ? a.animationName : ''}`,
				),
		)
		if (running.length > 0) this.warnings.push(`running at screenshot: ${running.join(', ')}`)
		// A frame can still be rasterizing; two shots in a row that agree are the settled picture.
		let png = await this.page.screenshot({ caret: 'hide', animations: 'allow', scale: 'css' })
		for (let shot = 0; shot < 5; shot++) {
			const again = await this.page.screenshot({ caret: 'hide', animations: 'allow', scale: 'css' })
			if (again.equals(png)) break
			png = again
			if (shot === 4) this.warnings.push('unstable: the screenshot kept changing')
		}
		const aria = this.normalize(await this.page.locator('body').ariaSnapshot())
		const capture: Capture = {
			label,
			png,
			tree,
			aria,
			wire: this.wire.splice(0),
			animations: this.animations.splice(0),
			errors: this.errors.splice(0),
			warnings: this.warnings.splice(0),
		}
		return capture
	}

	async close(): Promise<void> {
		await this.context.close()
	}
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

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
