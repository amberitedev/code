// What runs inside the page: the render tree a capture records. Passed to `page.evaluate`, so it
// may use nothing from outside its own body.

export interface TreeNode {
	/** Depth under `<body>`, so two trees compare as flat lists. */
	readonly d: number
	/** Tag name, `#text`, or `::before`/`::after`/`::placeholder` for a pseudo-element. */
	readonly t: string
	/** Border box, or the text's line boxes, in CSS pixels to 1/64. */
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
	/** Every `url(...)` and `src` of the page's own origin, which `capture` replaces by content. */
	readonly assets: ReadonlyArray<string>
}

export interface PageInput {
	/** Origin-specific prefixes (the local API's secret, the backend) and what to print instead. */
	readonly replace: ReadonlyArray<readonly [string, string]>
	/** Property names to read, in a fixed order. */
	readonly properties: ReadonlyArray<string>
}

export function readTree(input: PageInput): Tree {
	// Every attribute of an HTML element that changes what it does or what assistive tech reads.
	const HTML_ATTRIBUTES = [
		'role',
		'href',
		'src',
		'srcset',
		'alt',
		'title',
		'type',
		'name',
		'placeholder',
		'disabled',
		'readonly',
		'required',
		'tabindex',
		'draggable',
		'contenteditable',
		'target',
		'rel',
		'download',
		'open',
		'multiple',
		'accept',
		'autocomplete',
		'spellcheck',
		'maxlength',
		'min',
		'max',
		'step',
		'pattern',
		'loading',
		'inert',
		'hidden',
		'popover',
		'colspan',
		'rowspan',
	]
	const replace = (value: string) => {
		let out = value
		for (const [from, to] of input.replace) out = out.split(from).join(to)
		return out
	}
	const round = (n: number) => Math.round(n * 64) / 64
	const styles: Array<string> = []
	const styleIndex = new Map<string, number>()
	const assets = new Set<string>()
	const origin = location.origin
	const intern = (style: CSSStyleDeclaration | null) => {
		if (!style) return undefined
		const values: Array<string> = []
		for (const property of input.properties) {
			let value = style.getPropertyValue(property)
			if (value.includes('url(')) {
				for (const match of value.matchAll(/url\("([^"]*)"\)/g)) {
					if (match[1]!.startsWith(origin)) assets.add(match[1]!)
				}
			}
			values.push(value)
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
	const rect = (element: Element) => {
		const box = element.getBoundingClientRect()
		return [round(box.x), round(box.y), round(box.width), round(box.height)]
	}
	const nodes: Array<TreeNode> = []
	const indexes = new Map<Node, number>()
	const attributes = (element: Element) => {
		const out: Record<string, string> = {}
		const svg = element instanceof SVGElement
		for (const attribute of Array.from(element.attributes)) {
			const name = attribute.name
			const keep = svg
				? name !== 'class' && name !== 'style' && name !== 'id' && !name.startsWith('data-')
				: HTML_ATTRIBUTES.includes(name) || (name.startsWith('aria-') && !ARIA_REFERENCES.has(name))
			if (!keep) continue
			let value = attribute.value
			if (name === 'src' || name === 'href' || name === 'srcset') {
				if (value.startsWith('/') && !value.startsWith('//')) value = origin + value
				if (value.startsWith(origin) && name === 'src') assets.add(value)
			}
			out[name] = replace(value)
		}
		if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
			out['.value'] = replace(element.value)
			if (element instanceof HTMLInputElement) {
				out['.checked'] = String(element.checked)
				out['.indeterminate'] = String(element.indeterminate)
			}
		}
		if (element instanceof HTMLSelectElement) out['.value'] = element.value
		if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
			out['.scroll'] = `${round(element.scrollLeft)},${round(element.scrollTop)}`
		}
		return Object.keys(out).length > 0 ? out : undefined
	}
	const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'TITLE'])
	const walk = (node: Node, depth: number, path: string) => {
		if (node.nodeType === Node.TEXT_NODE) {
			const range = document.createRange()
			range.selectNodeContents(node)
			const boxes = Array.from(range.getClientRects())
			const text = (node.textContent ?? '').replace(/\s+/g, ' ')
			// Whitespace that draws nothing is markup formatting, not part of the page.
			if (boxes.length === 0 && text.trim() === '') return
			nodes.push({
				d: depth,
				t: '#text',
				r: boxes.flatMap((box) => [
					round(box.x),
					round(box.y),
					round(box.width),
					round(box.height),
				]),
				x: replace(text),
			})
			return
		}
		if (!(node instanceof Element) || SKIP.has(node.tagName)) return
		indexes.set(node, nodes.length)
		nodes.push({
			d: depth,
			t: node.tagName.toLowerCase(),
			r: rect(node),
			s: intern(getComputedStyle(node)),
			a: attributes(node),
			c: node.getAttribute('class') ?? undefined,
		})
		for (const pseudo of ['::before', '::after', '::marker'] as const) {
			const style = getComputedStyle(node, pseudo)
			const content = style.getPropertyValue('content')
			if (content === 'none' || content === 'normal' || content === '') continue
			if (pseudo === '::marker' && style.getPropertyValue('display') !== 'list-item') {
				if (getComputedStyle(node).display !== 'list-item') continue
			}
			nodes.push({ d: depth + 1, t: pseudo, r: [], s: intern(style) })
		}
		if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
			if (node.placeholder) {
				nodes.push({
					d: depth + 1,
					t: '::placeholder',
					r: [],
					s: intern(getComputedStyle(node, '::placeholder')),
				})
			}
		}
		let index = 0
		for (const child of Array.from(node.childNodes)) {
			walk(child, depth + 1, `${path}/${index++}`)
		}
	}
	const ARIA_REFERENCES = new Set([
		'aria-labelledby',
		'aria-describedby',
		'aria-controls',
		'aria-owns',
		'aria-activedescendant',
		'aria-details',
		'aria-errormessage',
		'aria-flowto',
	])
	walk(document.body, 0, 'body')
	const focused = document.activeElement
	return {
		url: replace(location.pathname + location.search + location.hash),
		title: document.title,
		focus: focused && focused !== document.body ? (indexes.get(focused) ?? 'outside') : null,
		scroll: [round(scrollX), round(scrollY)],
		styles,
		nodes,
		assets: Array.from(assets),
	}
}

/** Every longhand property name the browser computes, in its own order. */
export function propertyNames(): Array<string> {
	return Array.from(getComputedStyle(document.documentElement)).filter(
		(name) => !name.startsWith('--'),
	)
}

/** Hashes the content of each of `urls`, so two builds that name one file differently match. */
export async function hashAssets(urls: ReadonlyArray<string>): Promise<Record<string, string>> {
	const out: Record<string, string> = {}
	await Promise.all(
		urls.map(async (url) => {
			try {
				const body = await (await fetch(url)).arrayBuffer()
				const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
				out[url] =
					`asset:${Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')}`
			} catch {
				out[url] = 'asset:unreadable'
			}
		}),
	)
	return out
}
