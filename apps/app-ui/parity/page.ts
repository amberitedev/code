// What runs inside the page. `install` is an init script, so it may use nothing from outside its
// own body; the harness reaches it through `window.__parity`.

export interface TreeNode {
	/** Depth under the tree's root, so two trees compare as flat lists. */
	readonly d: number
	/** Tag name, `#text`, `#shadow`, or a pseudo-element such as `::before`. */
	readonly t: string
	/** Border box, or the text's line boxes, in CSS pixels to 1/64 from the root's corner. */
	readonly r: ReadonlyArray<number>
	/** Index into `Tree.styles`. */
	readonly s?: number
	readonly a?: Readonly<Record<string, string>>
	readonly x?: string
	/** The element's classes, to name it in a report. Never compared. */
	readonly c?: string
}

export interface Tree {
	readonly url: string
	readonly title: string
	/** Index into `nodes` of the focused element, `outside` for one the tree skips. */
	readonly focus: number | 'outside' | null
	readonly scroll: ReadonlyArray<number>
	readonly styles: ReadonlyArray<string>
	readonly nodes: ReadonlyArray<TreeNode>
	/** Every `url(...)` and `src` of the page's own origin, which a capture replaces by content. */
	readonly assets: ReadonlyArray<string>
	/** When the tree is an area's alone: its box element's box in the window. */
	readonly box?: ReadonlyArray<number>
	/**
	 * When the tree is an area's alone: every element with a backdrop blur, as its box from the
	 * area's corner and the blur's radius. Never compared; the pixel diff masks what they blur in.
	 */
	readonly blurs?: ReadonlyArray<ReadonlyArray<number>>
}

interface TreeInput {
	/** Origin-specific prefixes (the local API's secret, the backend) and what to print instead. */
	readonly replace: ReadonlyArray<readonly [string, string]>
	/** Property names to read, in a fixed order. */
	readonly properties: ReadonlyArray<string>
	/** The elements to read instead of the whole document. */
	readonly area?: AreaSelectors
}

/** A part of the window judged alone: its `box` element, then every element `teleports` names. */
export interface AreaSelectors {
	readonly box: string
	readonly teleports: string
}

/** One CSS transition, CSS animation or Web animation, as it was when it started. */
export interface AnimationRecord {
	readonly type: string
	readonly name: string
	/** Which root (`<html>`, or one of the area's), its element indexes, and the pseudo-element. */
	readonly target: string
	/**
	 * Which slice of the capture it started in. None for a scroll-driven one: it follows its
	 * scroller, so when it was made shows nowhere, and that moves with any change to the document.
	 */
	readonly slice?: number
	readonly timing: string
	readonly keyframes: string
}

interface ParityApi {
	readTree(input: TreeInput): Tree
	/** Both storages and the cookies, sorted. */
	readStorage(): string
	/**
	 * Lets `ms` of virtual time pass in steps of one `frame`, painting before each. The fake clock
	 * runs two frames' callbacks back to back where a browser draws between them; a step per
	 * frame puts that draw back. Returns the animations that started and images that never loaded.
	 */
	run(
		ms: number,
		frame: number,
		/** The judged area: animations outside it are left out. */
		area?: AreaSelectors,
	): Promise<{ started: Array<AnimationRecord>; stuck: Array<string> }>
	/** Ends every finite animation and parks every endless one at its start. */
	finish(): number
	/** Shows the document `install` held hidden. */
	show(): void
	/**
	 * Draws two real frames if anything changed, then hands resize and intersection observers
	 * what they saw: they report here, at a fixed point, instead of whenever the browser drew.
	 * Waits for every image load in flight first. Returns the images that never finished.
	 */
	paint(): Promise<Array<string>>
	/** What the page did outside its own document since the last call. Starts `advance`'s slices over. */
	takeEffects(): Array<string>
	propertyNames(): Array<string>
	hashAssets(urls: ReadonlyArray<string>): Promise<Record<string, string>>
}

declare global {
	interface Window {
		__parity: ParityApi
		/** Playwright's fake clock, installed in every document by `clock.pauseAt`. */
		__pwClock: { controller: { runFor(ms: number): Promise<void> } }
	}
}

export function install(): void {
	// Kept before Playwright's clock replaces it: its init script runs after this one.
	const realFrame = window.requestAnimationFrame.bind(window)
	// Kept before the fake replaces it, so hashing an image asks the network, not the world.
	const realFetch = window.fetch.bind(window)
	const realTimeout = window.setTimeout.bind(window)
	const realClearTimeout = window.clearTimeout.bind(window)

	// Observers report in the browser's real frames, which land between the fake clock's timers
	// at random. Their reports wait here until `paint` hands them over at a fixed point.
	const reports: Array<() => void> = []
	window.ResizeObserver = class extends ResizeObserver {
		constructor(callback: ResizeObserverCallback) {
			super((entries) => reports.push(() => callback.call(this, entries, this)))
		}
	}
	window.IntersectionObserver = class extends IntersectionObserver {
		constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
			super((entries) => reports.push(() => callback.call(this, entries, this)), options)
		}
	}
	// Whether anything could have moved since the last real frame, so idle frames cost nothing.
	let dirty = true
	const touch = () => {
		dirty = true
	}
	new MutationObserver(touch).observe(document, {
		subtree: true,
		childList: true,
		attributes: true,
		characterData: true,
	})
	for (const type of [
		'load',
		'scroll',
		'resize',
		'input',
		'pointermove',
		'pointerdown',
		'pointerup',
		'keydown',
		'focusin',
		'focusout',
	]) {
		addEventListener(type, touch, true)
	}
	document.fonts.addEventListener('loadingdone', touch)

	// Images load in real time, so a load handler would run at whatever virtual time the bytes
	// arrived. Each load that started waits for `paint` instead, in the document or not (an
	// `Image` made to probe pixels).
	const IMAGE_WAIT_MS = 10_000
	const loading = new Set<HTMLImageElement>()
	const watched = new WeakSet<HTMLImageElement>()
	const track = (image: HTMLImageElement) => {
		loading.add(image)
		if (watched.has(image)) return
		watched.add(image)
		const done = () => {
			loading.delete(image)
			touch()
		}
		image.addEventListener('load', done)
		image.addEventListener('error', done)
	}
	for (const name of ['src', 'srcset'] as const) {
		const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, name)!
		Object.defineProperty(HTMLImageElement.prototype, name, {
			...descriptor,
			set(this: HTMLImageElement, value: string) {
				descriptor.set!.call(this, value)
				track(this)
			},
		})
	}
	// Set through markup or `setAttribute`: a moved image that already loaded starts no load.
	new MutationObserver((records) => {
		for (const record of records) {
			const images =
				record.type === 'attributes'
					? [record.target]
					: Array.from(record.addedNodes).flatMap((node) =>
							node instanceof Element
								? [node, ...Array.from(node.getElementsByTagName('img'))]
								: [],
						)
			for (const image of images) {
				if (image instanceof HTMLImageElement && image.getAttribute('src') && !image.complete) {
					track(image)
				}
			}
		}
	}).observe(document, { subtree: true, childList: true, attributeFilter: ['src', 'srcset'] })

	// Hidden until the load's first answers are in. A load renders across several tasks, and
	// whether the browser draws between two of them is up to real time; a drawn element that then
	// changes class starts a transition. Hidden elements have no style to transition from.
	const hold = new CSSStyleSheet()
	hold.replaceSync('html { display: none !important }')
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, hold]

	// One seeded sequence, so code that draws random numbers draws the same ones every run.
	let seed = 0x9e3779b9
	Math.random = () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	// Ids too: an op's id is sent and matched against the events that end it. Their own sequence,
	// so drawing an id does not move `Math.random`'s.
	let idSeed = 0x85ebca6b
	const nextByte = () => {
		idSeed = (Math.imul(idSeed, 1664525) + 1013904223) | 0
		return (idSeed >>> 24) & 0xff
	}
	crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
		if (array) {
			const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
			for (let i = 0; i < bytes.length; i++) bytes[i] = nextByte()
		}
		return array
	}
	crypto.randomUUID = () => {
		const bytes = crypto.getRandomValues(new Uint8Array(16))
		bytes[6] = (bytes[6]! & 0x0f) | 0x40
		bytes[8] = (bytes[8]! & 0x3f) | 0x80
		const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
		return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
	}

	// Tailwind 4 writes colors as oklab/oklch where Tailwind 3 wrote rgb. What reaches the screen is
	// an 8-bit sRGB pixel, so both are compared as that.
	const toSrgb = (x: number) => {
		const v = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
		return Math.min(255, Math.max(0, Math.round(v * 255)))
	}
	const oklab = (L: number, a: number, b: number, alpha: string | undefined) => {
		const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
		const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
		const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
		const r = toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
		const g = toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
		const bl = toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
		return alpha === undefined || Number(alpha) === 1
			? `rgb(${r}, ${g}, ${bl})`
			: `rgba(${r}, ${g}, ${bl}, ${Number(alpha)})`
	}
	const NUMBER = '([-\\d.e]+)'
	const OKLAB = new RegExp(`oklab\\(${NUMBER} ${NUMBER} ${NUMBER}(?: / ${NUMBER})?\\)`, 'g')
	const OKLCH = new RegExp(`oklch\\(${NUMBER} ${NUMBER} ${NUMBER}(?: / ${NUMBER})?\\)`, 'g')
	/** A computed value as it draws: serialization-only differences removed. */
	const value = (property: string, raw: string) => {
		let out = raw
		if (out.includes('okl')) {
			out = out
				.replace(OKLAB, (_, L: string, a: string, b: string, alpha?: string) =>
					oklab(Number(L), Number(a), Number(b), alpha),
				)
				.replace(OKLCH, (_, L: string, C: string, h: string, alpha?: string) => {
					const radians = (Number(h) * Math.PI) / 180
					return oklab(
						Number(L),
						Number(C) * Math.cos(radians),
						Number(C) * Math.sin(radians),
						alpha,
					)
				})
		}
		// A shadow layer with no offset, blur, spread or color paints nothing. Tailwind 4 stacks five
		// of them where Tailwind 3 stacked three.
		if ((property === 'box-shadow' || property === 'boxShadow') && out !== 'none') {
			const layers = out
				.split(/,(?![^(]*\))/)
				.map((layer) => layer.trim())
				.filter((layer) => !/^rgba\(\d+, \d+, \d+, 0\) 0px 0px 0px 0px$/.test(layer))
			out = layers.length === 0 ? 'none' : layers.join(', ')
		}
		return out
	}

	/** What is read: the whole document, or the area's box element (null when absent) and teleports. */
	const rootsOf = (area: AreaSelectors | undefined): Array<Element | null> =>
		area
			? [document.querySelector(area.box), ...Array.from(document.querySelectorAll(area.teleports))]
			: [document.documentElement]

	/** The root an element is under and its indexes from there: what an animation runs on. */
	const pathOf = (element: Element | null, roots: ReadonlyArray<Element | null>) => {
		const parts: Array<number> = []
		let node = element
		while (node && !roots.includes(node) && node.parentElement) {
			parts.unshift(Array.prototype.indexOf.call(node.parentElement.children, node))
			node = node.parentElement
		}
		const root = node ? roots.indexOf(node) : -1
		return root === -1 ? undefined : [root, ...parts].join('/')
	}

	const effects: Array<string> = []
	const record = (line: string) => {
		effects.push(line.slice(0, 500))
	}
	const { pushState, replaceState } = history
	history.pushState = function (state, unused, url) {
		record(`history push ${url == null ? '(same)' : new URL(url, location.href).href}`)
		return pushState.call(this, state, unused, url)
	}
	history.replaceState = function (state, unused, url) {
		// Replacing an entry with the same URL only rewrites its state, which nobody sees.
		if (url != null && new URL(url, location.href).href !== location.href) {
			record(`history replace ${new URL(url, location.href).href}`)
		}
		return replaceState.call(this, state, unused, url)
	}
	window.open = (url, target) => {
		record(`window.open ${String(url)} ${String(target ?? '')}`)
		return null
	}
	window.alert = (message) => record(`alert ${String(message)}`)
	window.confirm = (message) => {
		record(`confirm ${String(message)}`)
		return false
	}
	window.prompt = (message) => {
		record(`prompt ${String(message)}`)
		return null
	}
	window.print = () => record('print')
	if (navigator.clipboard) {
		navigator.clipboard.writeText = async (text) => record(`clipboard ${text}`)
		navigator.clipboard.write = async (items) =>
			record(`clipboard items ${items.map((item) => item.types.join('+')).join(',')}`)
	}
	const execCommand = document.execCommand.bind(document)
	document.execCommand = (command, ...rest) => {
		record(`execCommand ${command}`)
		return execCommand(command, ...rest)
	}
	if ('Notification' in window) {
		const Original = window.Notification
		window.Notification = class extends Original {
			constructor(title: string, options?: NotificationOptions) {
				super(title, options)
				record(`notification ${title} ${options?.body ?? ''}`)
			}
		}
	}
	addEventListener(
		'click',
		(event) => {
			const anchor = (event.target as Element | null)?.closest?.('a[download]')
			if (anchor)
				record(`download ${anchor.getAttribute('download')} ${anchor.getAttribute('href')}`)
		},
		true,
	)

	const seen = new WeakSet<Animation>()
	let slice = 0
	/** Nothing for one outside `area`. The path is taken now, as the document keeps changing. */
	const describeAnimation = (
		animation: Animation,
		area: AreaSelectors | undefined,
	): AnimationRecord | undefined => {
		const effect = animation.effect instanceof KeyframeEffect ? animation.effect : undefined
		const path = pathOf(effect?.target ?? null, rootsOf(area))
		if (area && path === undefined) return undefined
		const name =
			animation instanceof CSSTransition
				? animation.transitionProperty
				: animation instanceof CSSAnimation
					? animation.animationName
					: animation.id
		const timing = effect?.getTiming()
		const keyframes = (effect?.getKeyframes() ?? []).map((frame) =>
			Object.fromEntries(
				Object.entries(frame)
					.filter(([key]) => key !== 'offset')
					.sort(([a], [b]) => (a < b ? -1 : 1))
					.map(([key, raw]) => [key, typeof raw === 'string' ? value(key, raw) : raw]),
			),
		)
		return {
			type: animation.constructor.name,
			name,
			target: `${path ?? 'detached'}${effect?.pseudoElement ?? ''}`,
			...(animation.timeline === document.timeline ? { slice } : {}),
			timing: JSON.stringify(timing ?? {}),
			keyframes: JSON.stringify(keyframes),
		}
	}

	const HTML_ATTRIBUTES = new Set([
		'role',
		'href',
		'src',
		'srcset',
		'sizes',
		'alt',
		'title',
		'lang',
		'dir',
		'translate',
		'type',
		'name',
		'placeholder',
		'disabled',
		'readonly',
		'required',
		'autofocus',
		'tabindex',
		'accesskey',
		'draggable',
		'contenteditable',
		'inputmode',
		'enterkeyhint',
		'autocapitalize',
		'target',
		'rel',
		'download',
		'referrerpolicy',
		'action',
		'method',
		'enctype',
		'open',
		'multiple',
		'accept',
		'capture',
		'autocomplete',
		'spellcheck',
		'minlength',
		'maxlength',
		'size',
		'cols',
		'rows',
		'wrap',
		'min',
		'max',
		'step',
		'pattern',
		'label',
		'datetime',
		'start',
		'reversed',
		'scope',
		'abbr',
		'loading',
		'decoding',
		'width',
		'height',
		'poster',
		'controls',
		'autoplay',
		'loop',
		'muted',
		'playsinline',
		'sandbox',
		'allow',
		'inert',
		'hidden',
		'popover',
		'colspan',
		'rowspan',
	])
	// Present or absent is all they say; `disabled=""` and `disabled="disabled"` are one thing.
	const BOOLEAN_ATTRIBUTES = new Set([
		'disabled',
		'readonly',
		'required',
		'autofocus',
		'open',
		'multiple',
		'reversed',
		'controls',
		'autoplay',
		'loop',
		'muted',
		'playsinline',
		'inert',
	])
	// Name other elements by id. Ids are made up per framework, so each points at a node index.
	const REFERENCES = new Set([
		'for',
		'form',
		'list',
		'headers',
		'popovertarget',
		'aria-labelledby',
		'aria-describedby',
		'aria-controls',
		'aria-owns',
		'aria-activedescendant',
		'aria-details',
		'aria-errormessage',
		'aria-flowto',
	])
	const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'TITLE'])

	const readTree = (input: TreeInput): Tree => {
		const replace = (text: string) => {
			let out = text
			for (const [from, to] of input.replace) out = out.split(from).join(to)
			return out
		}
		const round = (n: number) => Math.round(n * 64) / 64
		const origin = location.origin
		const styles: Array<string> = []
		const styleIndex = new Map<string, number>()
		const assets = new Set<string>()
		const intern = (style: CSSStyleDeclaration) => {
			const values: Array<string> = []
			for (const property of input.properties) {
				const raw = style.getPropertyValue(property)
				if (raw.includes('url(')) {
					for (const match of raw.matchAll(/url\("([^"]*)"\)/g)) {
						if (match[1]!.startsWith(origin)) assets.add(match[1]!)
					}
				}
				values.push(value(property, raw))
			}
			const key = replace(values.join('\u0001'))
			let index = styleIndex.get(key)
			if (index === undefined) {
				index = styles.length
				styles.push(key)
				styleIndex.set(key, index)
			}
			return index
		}
		const [root, ...teleports] = rootsOf(input.area)
		if (!root) throw new Error(`Nothing matches ${input.area?.box}, the area this state judges`)
		const corner = input.area ? root.getBoundingClientRect() : { x: 0, y: 0 }
		const rect = (element: Element) => {
			const box = element.getBoundingClientRect()
			return [round(box.x - corner.x), round(box.y - corner.y), round(box.width), round(box.height)]
		}

		const nodes: Array<TreeNode> = []
		const indexes = new Map<Node, number>()
		/** Reference attributes, resolved to node indexes once every node has one. */
		const references: Array<{ node: number; name: string; ids: string }> = []
		const attributes = (element: Element, at: number) => {
			const out: Record<string, string> = {}
			const svg = element instanceof SVGElement
			for (const attribute of Array.from(element.attributes)) {
				// Effect UI can't set namespaced attributes, so its icons write `href` for `xlink:href`.
				const name = attribute.name === 'xlink:href' ? 'href' : attribute.name
				if (REFERENCES.has(name)) {
					references.push({ node: at, name, ids: attribute.value })
					continue
				}
				const keep = svg
					? name !== 'class' && name !== 'style' && name !== 'id' && !name.startsWith('data-')
					: HTML_ATTRIBUTES.has(name) ||
						name.startsWith('aria-') ||
						(name === 'value' &&
							!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement))
				if (!keep) continue
				let text = attribute.value
				if (BOOLEAN_ATTRIBUTES.has(name) || (name === 'hidden' && text !== 'until-found')) text = ''
				if (name === 'rel') text = text.split(/\s+/).filter(Boolean).sort().join(' ')
				if (name === 'src' || name === 'href' || name === 'srcset' || name === 'poster') {
					if (text.startsWith('/') && !text.startsWith('//')) text = origin + text
					if (text.startsWith(origin) && (name === 'src' || name === 'poster')) assets.add(text)
				}
				// An svg's own `url(#id)` and `href="#id"` name ids, which differ per framework.
				if (svg) text = text.replace(/url\(#[^)]*\)/g, 'url(#)').replace(/^#.+/, '#')
				out[name] = replace(text)
			}
			if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
				out['.value'] = replace(element.value)
				if (element instanceof HTMLInputElement) {
					out['.type'] = element.type
					out['.checked'] = String(element.checked)
					out['.indeterminate'] = String(element.indeterminate)
				}
			}
			if (element instanceof HTMLButtonElement) out['.type'] = element.type
			if (element instanceof HTMLSelectElement) out['.value'] = element.value
			if (element instanceof HTMLOptionElement) out['.selected'] = String(element.selected)
			if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
				out['.scroll'] = `${round(element.scrollLeft)},${round(element.scrollTop)}`
			}
			const layer = [':modal', ':popover-open', ':fullscreen'].filter((s) => element.matches(s))
			if (layer.length > 0) out['.top-layer'] = layer.join(' ')
			return out
		}
		const preserved = (element: Element) =>
			/^(pre|pre-wrap|pre-line|break-spaces)$/.test(getComputedStyle(element).whiteSpace)

		/** Records a run of adjacent text nodes as one: frameworks split text around their anchors. */
		const text = (run: Array<Node>, parent: Element, depth: number) => {
			const boxes: Array<number> = []
			for (const node of run) {
				const range = document.createRange()
				range.selectNodeContents(node)
				for (const box of Array.from(range.getClientRects())) {
					boxes.push(
						round(box.x - corner.x),
						round(box.y - corner.y),
						round(box.width),
						round(box.height),
					)
				}
			}
			let content = run.map((node) => node.textContent ?? '').join('')
			if (!preserved(parent)) content = content.replace(/\s+/g, ' ')
			// Whitespace that draws nothing is markup formatting, not part of the page.
			if (boxes.length === 0 && content.trim() === '') return
			nodes.push({ d: depth, t: '#text', r: boxes, x: replace(content) })
		}
		const children = (parent: Element | ShadowRoot, host: Element, depth: number) => {
			let run: Array<Node> = []
			for (const child of Array.from(parent.childNodes)) {
				if (child.nodeType === Node.TEXT_NODE) {
					run.push(child)
					continue
				}
				// Comments are anchors; text either side of one reads as one piece.
				if (child.nodeType === Node.COMMENT_NODE) continue
				if (run.length > 0) text(run, host, depth)
				run = []
				if (child instanceof Element) walk(child, depth)
			}
			if (run.length > 0) text(run, host, depth)
		}
		const pseudo = (element: Element, name: string, depth: number) => {
			nodes.push({ d: depth, t: name, r: [], s: intern(getComputedStyle(element, name)) })
		}
		const walk = (element: Element, depth: number) => {
			if (SKIP.has(element.tagName)) return
			const at = nodes.length
			indexes.set(element, at)
			const own = attributes(element, at)
			const classes = element.getAttribute('class')
			nodes.push({
				d: depth,
				t: element.tagName.toLowerCase(),
				r: rect(element),
				s: intern(getComputedStyle(element)),
				...(Object.keys(own).length > 0 ? { a: own } : {}),
				...(classes ? { c: classes } : {}),
			})
			const layer = own['.top-layer'] ?? ''
			if (layer.includes(':modal') || layer.includes(':popover-open')) {
				pseudo(element, '::backdrop', depth + 1)
			}
			for (const name of ['::before', '::after', '::marker'] as const) {
				const style = getComputedStyle(element, name)
				const content = style.getPropertyValue('content')
				if (content === 'none' || content === 'normal' || content === '') continue
				if (name === '::marker' && getComputedStyle(element).display !== 'list-item') continue
				pseudo(element, name, depth + 1)
			}
			if (
				(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
				element.placeholder
			) {
				pseudo(element, '::placeholder', depth + 1)
			}
			if (element.shadowRoot) {
				nodes.push({ d: depth + 1, t: '#shadow', r: [] })
				children(element.shadowRoot, element, depth + 2)
			}
			children(element, element, depth + 1)
		}
		walk(root, 0)
		for (const teleport of teleports) if (teleport) walk(teleport, 0)

		const resolved = nodes.map((node) => node)
		for (const { node, name, ids } of references) {
			const target = ids
				.split(/\s+/)
				.filter(Boolean)
				.map((id) => {
					const element = document.getElementById(id)
					const index = element ? indexes.get(element) : undefined
					return index === undefined ? (element ? 'outside' : 'missing') : `#${index}`
				})
				.join(' ')
			resolved[node] = { ...resolved[node]!, a: { ...resolved[node]!.a, [name]: target } }
		}
		const blurs: Array<ReadonlyArray<number>> = []
		if (input.area) {
			const radiusOf = (filter: unknown) => {
				let radius = 0
				if (typeof filter !== 'string') return radius
				for (const match of filter.matchAll(/blur\(([\d.]+)px\)/g)) radius += Number(match[1])
				return radius
			}
			for (const element of Array.from(document.body.querySelectorAll('*'))) {
				// Mid-transition the computed value lags what is painted, so take the most it animates to.
				const radius = Math.max(
					radiusOf(getComputedStyle(element).backdropFilter),
					...element
						.getAnimations()
						.flatMap(({ effect }) =>
							effect instanceof KeyframeEffect ? effect.getKeyframes() : [],
						)
						.map((keyframe) => radiusOf(keyframe['backdropFilter'])),
				)
				if (radius > 0) blurs.push([...rect(element), radius])
			}
		}
		const focused = document.activeElement
		return {
			url: replace(location.pathname + location.search + location.hash),
			title: document.title,
			focus: focused && focused !== document.body ? (indexes.get(focused) ?? 'outside') : null,
			scroll: [round(scrollX), round(scrollY)],
			styles,
			nodes: resolved,
			assets: Array.from(assets),
			...(input.area
				? { box: [round(corner.x), round(corner.y), ...rect(root).slice(2)], blurs }
				: {}),
		}
	}

	const api: ParityApi = {
		readTree,
		readStorage() {
			const entries = (storage: Storage) =>
				Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
					.sort()
					.map((key) => `${key}=${storage.getItem(key)}`)
			return [
				...entries(localStorage).map((line) => `local ${line}`),
				...entries(sessionStorage).map((line) => `session ${line}`),
				...document.cookie
					.split('; ')
					.filter(Boolean)
					.sort()
					.map((line) => `cookie ${line}`),
			].join('\n')
		},
		async run(ms, frame, area) {
			const started: Array<AnimationRecord> = []
			const stuck: Array<string> = []
			for (let left = ms; left > 0; left -= frame) {
				const step = Math.min(frame, left)
				stuck.push(...(await api.paint()))
				// `getAnimations` flushes style first, so an animation starts in the step its cause
				// landed in, not whenever the browser next drew.
				for (const animation of document.getAnimations()) {
					if (!seen.has(animation)) {
						seen.add(animation)
						const record = describeAnimation(animation, area)
						if (record) started.push(record)
					}
					// A scroll-driven animation follows its scroller, not time.
					if (animation.playState !== 'running' || animation.timeline !== document.timeline) {
						continue
					}
					animation.currentTime = Number(animation.currentTime ?? 0) + step
					dirty = true
				}
				slice++
				await window.__pwClock.controller.runFor(step)
			}
			return { started, stuck }
		},
		finish() {
			let finished = 0
			for (const animation of document.getAnimations()) {
				if (animation.timeline !== document.timeline || animation.playState !== 'running') continue
				const timing = animation.effect?.getComputedTiming()
				if (timing && timing.iterations === Infinity) {
					animation.pause()
					animation.currentTime = 0
				} else {
					animation.finish()
					finished++
				}
			}
			return finished
		},
		async paint() {
			// A lazy image off screen starts no load until it scrolls in.
			const waiting = Array.from(loading).filter((image) => image.loading !== 'lazy')
			const stuck = await new Promise<Array<string>>((resolve) => {
				// Reported once, then no longer waited for.
				const timer = realTimeout(() => {
					const stuck = waiting.filter((image) => loading.has(image))
					for (const image of stuck) loading.delete(image)
					resolve(stuck.map((image) => image.src))
				}, IMAGE_WAIT_MS)
				const check = () => {
					if (waiting.some((image) => loading.has(image))) return
					realClearTimeout(timer)
					resolve([])
				}
				for (const image of waiting) {
					image.addEventListener('load', check, { once: true })
					image.addEventListener('error', check, { once: true })
				}
				check()
			})
			if (dirty) {
				dirty = false
				await new Promise((resolve) => realFrame(() => realFrame(resolve)))
			}
			for (const report of reports.splice(0)) {
				try {
					report()
				} catch (error) {
					reportError(error)
				}
			}
			return stuck
		},
		show() {
			touch()
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== hold)
		},
		takeEffects() {
			slice = 0
			return effects.splice(0)
		},
		propertyNames() {
			return Array.from(getComputedStyle(document.documentElement)).filter(
				(name) => !name.startsWith('--'),
			)
		},
		async hashAssets(urls) {
			const out: Record<string, string> = {}
			await Promise.all(
				urls.map(async (url) => {
					try {
						const body = await (await realFetch(url)).arrayBuffer()
						const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
						out[url] =
							`asset:${Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')}`
					} catch {
						out[url] = 'asset:unreadable'
					}
				}),
			)
			return out
		},
	}
	window.__parity = api
}
