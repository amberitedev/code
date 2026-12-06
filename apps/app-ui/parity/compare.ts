// Compares two captures of one state. Every difference is a failure: the port matches the old UI
// exactly or it does not.

import type { Page } from 'playwright'

import type { Tree, TreeNode } from './page.ts'
import type { Capture, WireCall } from './session.ts'

export interface Difference {
	readonly kind: 'pixels' | 'tree' | 'aria' | 'wire' | 'animations' | 'errors' | 'page'
	readonly message: string
}

export interface Comparison {
	readonly differences: ReadonlyArray<Difference>
	/**
	 * Differences reported but not failed on: two runs of the old UI already disagree on them.
	 * Which transitions start during a step depends on which frames its renders land in.
	 */
	readonly notes: ReadonlyArray<Difference>
	/** Old, new and a mask of every pixel that differs, when any does. */
	readonly diffPng?: Buffer
	readonly differentPixels: number
}

const MAX_TREE_DIFFERENCES = 40

export async function compare(
	page: Page,
	properties: ReadonlyArray<string>,
	before: Capture,
	after: Capture,
	options: { readonly animations: boolean },
): Promise<Comparison> {
	const differences: Array<Difference> = []
	const { count, diff } = await diffPixels(page, before.png, after.png)
	if (count > 0) differences.push({ kind: 'pixels', message: `${count} pixels differ` })
	differences.push(...comparePage(before.tree, after.tree))
	differences.push(...compareTrees(properties, before.tree, after.tree))
	if (before.aria !== after.aria) {
		differences.push({ kind: 'aria', message: firstLineDifference(before.aria, after.aria) })
	}
	differences.push(...compareWire(before.wire, after.wire))
	// Which animations ran, not how often or on which node. Every node's transition and animation
	// declarations are compared above as part of its computed style.
	const animations = (capture: Capture) =>
		Array.from(
			new Set(
				capture.animations
					.filter((a) => a.duration > 0)
					.map((a) => JSON.stringify({ ...a, target: undefined })),
			),
		).sort()
	const notes = options.animations
		? multisetDifference(animations(before), animations(after)).map((message) => ({
				kind: 'animations' as const,
				message,
			}))
		: []
	for (const error of after.errors) {
		if (!before.errors.includes(error))
			differences.push({ kind: 'errors', message: `new page error: ${error}` })
	}
	return { differences, notes, differentPixels: count, ...(count > 0 ? { diffPng: diff } : {}) }
}

function comparePage(before: Tree, after: Tree): Array<Difference> {
	const out: Array<Difference> = []
	for (const key of ['url', 'title', 'focus'] as const) {
		if (before[key] !== after[key]) {
			out.push({ kind: 'page', message: `${key}: ${String(before[key])} -> ${String(after[key])}` })
		}
	}
	if (before.scroll.join() !== after.scroll.join()) {
		out.push({ kind: 'page', message: `window scroll: ${before.scroll} -> ${after.scroll}` })
	}
	return out
}

/** Names a node by its path of tags and classes in the old tree, for a report. */
function describe(nodes: ReadonlyArray<TreeNode>, index: number): string {
	const parts: Array<string> = []
	let depth = nodes[index]!.d + 1
	for (let i = index; i >= 0 && parts.length < 6; i--) {
		const node = nodes[i]!
		if (node.d >= depth) continue
		depth = node.d
		const classes = node.c ? '.' + node.c.trim().split(/\s+/).slice(0, 3).join('.') : ''
		parts.unshift(node.t === '#text' ? `"${(node.x ?? '').trim().slice(0, 30)}"` : node.t + classes)
	}
	return parts.join(' > ')
}

export function compareTrees(
	properties: ReadonlyArray<string>,
	before: Tree,
	after: Tree,
): Array<Difference> {
	const out: Array<Difference> = []
	const push = (message: string) => {
		if (out.length < MAX_TREE_DIFFERENCES) out.push({ kind: 'tree', message })
	}
	const length = Math.max(before.nodes.length, after.nodes.length)
	for (let i = 0; i < length; i++) {
		const a = before.nodes[i]
		const b = after.nodes[i]
		if (!a || !b) {
			push(
				`node count ${before.nodes.length} -> ${after.nodes.length}; first extra: ${describe(a ? before.nodes : after.nodes, i)}`,
			)
			break
		}
		const where = describe(before.nodes, i)
		if (a.t !== b.t || a.d !== b.d) {
			// Everything after a structural difference is shifted, so it would only repeat this one.
			push(
				`structure at #${i} ${where}: <${a.t}> depth ${a.d} -> <${b.t}> depth ${b.d} (${describe(after.nodes, i)})`,
			)
			break
		}
		if (a.x !== b.x) push(`text at ${where}: ${JSON.stringify(a.x)} -> ${JSON.stringify(b.x)}`)
		if (a.r.join() !== b.r.join()) push(`box at ${where}: [${a.r}] -> [${b.r}]`)
		const attributesA = JSON.stringify(a.a ?? {})
		const attributesB = JSON.stringify(b.a ?? {})
		if (attributesA !== attributesB) {
			const keys = new Set([...Object.keys(a.a ?? {}), ...Object.keys(b.a ?? {})])
			for (const key of keys) {
				const va = a.a?.[key]
				const vb = b.a?.[key]
				if (va !== vb)
					push(`attribute ${key} at ${where}: ${JSON.stringify(va)} -> ${JSON.stringify(vb)}`)
			}
		}
		if (a.s !== undefined && b.s !== undefined) {
			const sa = before.styles[a.s]!
			const sb = after.styles[b.s]!
			if (sa !== sb) {
				const va = sa.split('\u0001')
				const vb = sb.split('\u0001')
				const changed = properties
					.map((name, p) => [name, va[p], vb[p]] as const)
					.filter(([, x, y]) => x !== y)
				push(
					`style at ${where}: ` +
						changed
							.slice(0, 6)
							.map(([name, x, y]) => `${name}: ${x} -> ${y}`)
							.join('; ') +
						(changed.length > 6 ? `; and ${changed.length - 6} more` : ''),
				)
			}
		}
	}
	return out
}

/**
 * Per step, so writes from separate steps keep their order. Reads (GET, socket frames) compare as
 * a set: how often a list is fetched again follows the Core's live events, which arrive in real
 * time. Every other method compares as a multiset, so a write sent twice is caught.
 */
export function compareWire(
	before: ReadonlyArray<WireCall>,
	after: ReadonlyArray<WireCall>,
): Array<Difference> {
	const line = (call: WireCall) => `${call.method} ${call.url}${call.body ? ` ${call.body}` : ''}`
	const read = (call: WireCall) => call.method === 'GET' || call.method === 'WS'
	const lines = (calls: ReadonlyArray<WireCall>) => [
		...new Set(calls.filter(read).map(line)),
		...calls.filter((call) => !read(call)).map(line),
	]
	return multisetDifference(lines(before), lines(after)).map((message) => ({
		kind: 'wire' as const,
		message,
	}))
}

function multisetDifference(
	before: ReadonlyArray<string>,
	after: ReadonlyArray<string>,
): Array<string> {
	const counts = new Map<string, number>()
	for (const item of before) counts.set(item, (counts.get(item) ?? 0) + 1)
	for (const item of after) counts.set(item, (counts.get(item) ?? 0) - 1)
	const out: Array<string> = []
	for (const [item, count] of counts) {
		if (count > 0) out.push(`missing ${count}x: ${item.slice(0, 400)}`)
		if (count < 0) out.push(`extra ${-count}x: ${item.slice(0, 400)}`)
	}
	return out
}

function firstLineDifference(before: string, after: string): string {
	const a = before.split('\n')
	const b = after.split('\n')
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		if (a[i] !== b[i]) return `line ${i + 1}: ${JSON.stringify(a[i])} -> ${JSON.stringify(b[i])}`
	}
	return 'differs'
}

/** Counts differing pixels in a browser canvas, and draws them red over a dimmed copy of `after`. */
async function diffPixels(
	page: Page,
	before: Buffer,
	after: Buffer,
): Promise<{ count: number; diff: Buffer }> {
	if (before.equals(after)) return { count: 0, diff: Buffer.alloc(0) }
	const result = await page.evaluate(
		async ([a, b]) => {
			const load = async (base64: string) => {
				const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob()
				return createImageBitmap(blob)
			}
			const [ia, ib] = await Promise.all([load(a), load(b)])
			const width = Math.max(ia.width, ib.width)
			const height = Math.max(ia.height, ib.height)
			const read = (image: ImageBitmap) => {
				const canvas = new OffscreenCanvas(width, height)
				const context = canvas.getContext('2d')!
				context.drawImage(image, 0, 0)
				return context.getImageData(0, 0, width, height).data
			}
			const da = read(ia)
			const db = read(ib)
			const canvas = new OffscreenCanvas(width, height)
			const context = canvas.getContext('2d')!
			const out = context.createImageData(width, height)
			let count = 0
			for (let i = 0; i < da.length; i += 4) {
				const same =
					da[i] === db[i] &&
					da[i + 1] === db[i + 1] &&
					da[i + 2] === db[i + 2] &&
					da[i + 3] === db[i + 3]
				if (!same) count++
				out.data[i] = same ? db[i]! * 0.3 : 255
				out.data[i + 1] = same ? db[i + 1]! * 0.3 : 0
				out.data[i + 2] = same ? db[i + 2]! * 0.3 : 0
				out.data[i + 3] = 255
			}
			context.putImageData(out, 0, 0)
			const blob = await canvas.convertToBlob({ type: 'image/png' })
			const bytes = new Uint8Array(await blob.arrayBuffer())
			let binary = ''
			for (const byte of bytes) binary += String.fromCharCode(byte)
			return { count, diff: btoa(binary) }
		},
		[before.toString('base64'), after.toString('base64')] as const,
	)
	return { count: result.count, diff: Buffer.from(result.diff, 'base64') }
}
