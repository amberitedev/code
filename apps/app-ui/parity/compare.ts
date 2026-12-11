// Compares captures of one state. Every difference is a failure: the port matches the old UI
// exactly or it does not.

import type { Page } from 'playwright'

import type { Tree, TreeNode } from './page.ts'
import type { Area, Capture, WireCall } from './session.ts'

export type Kind =
	| 'pixels'
	| 'tree'
	| 'aria'
	| 'wire'
	| 'animations'
	| 'storage'
	| 'effects'
	| 'errors'
	| 'page'

export interface Difference {
	readonly kind: Kind
	readonly message: string
}

export interface Comparison {
	readonly differences: ReadonlyArray<Difference>
	/** Differences reported but not failed on, each with its reason. */
	readonly notes: ReadonlyArray<Difference>
	/** A mask of every pixel that differs, when any does. */
	readonly diffPng?: Buffer
	readonly differentPixels: number
}

const MAX_TREE_DIFFERENCES = 40

/** Everything `after` does differently from `before`, judged on `area`. */
export async function compare(
	page: () => Promise<Page>,
	properties: ReadonlyArray<string>,
	area: Area,
	before: Capture,
	after: Capture,
): Promise<Comparison> {
	const differences: Array<Difference> = []
	const notes: Array<Difference> = []
	const blurs = area === 'page' ? [...(before.tree.blurs ?? []), ...(after.tree.blurs ?? [])] : []
	const { count, masked, diff } = await diffPixels(
		page,
		before.png,
		after.png,
		area === 'page',
		blurs,
	)
	if (count > 0) differences.push({ kind: 'pixels', message: `${count} pixels differ` })
	if (masked > 0) {
		notes.push({
			kind: 'pixels',
			message: `${masked} differing pixels not compared: a backdrop blur there samples the shell outside the page area`,
		})
	}
	differences.push(...comparePage(before.tree, after.tree))
	differences.push(...compareTrees(properties, before.tree, after.tree))
	if (before.aria !== after.aria) {
		differences.push({ kind: 'aria', message: firstLineDifference(before.aria, after.aria) })
	}
	const stored = (capture: Capture) =>
		capture.storage
			.split('\n')
			.filter(
				(line) =>
					line !== '' &&
					!(area === 'page' && SHELL_ONLY.storage.some((key) => line.startsWith(`${key}=`))),
			)
			.join('\n')
	if (stored(before) !== stored(after)) {
		differences.push({
			kind: 'storage',
			message: firstLineDifference(stored(before), stored(after)),
		})
	}
	if (before.effects.join('\n') !== after.effects.join('\n')) {
		differences.push({
			kind: 'effects',
			message: firstLineDifference(before.effects.join('\n'), after.effects.join('\n')),
		})
	}
	for (const message of compareWire(area, before.wire, after.wire)) {
		differences.push({ kind: 'wire', message })
	}
	const animation = (a: Capture['animations'][number]) => JSON.stringify(a)
	for (const message of multisetDifference(
		before.animations.map(animation),
		after.animations.map(animation),
	)) {
		differences.push({ kind: 'animations', message })
	}
	// Only errors the old UI did not also log: a console nobody reads may get quieter.
	for (const message of multisetDifference(before.errors, after.errors)) {
		if (message.startsWith('extra')) differences.push({ kind: 'errors', message })
	}
	return { differences, notes, differentPixels: count, ...(count > 0 ? { diffPng: diff } : {}) }
}

/**
 * What only the old shell writes, left out of page states while the shell is unported. Delete it
 * when the shell lands: window states judge these exactly all along.
 */
export const SHELL_ONLY = {
	wire: [
		// App.vue: connecting the account's Cores, its friends' users, and `useCoreWatch`.
		/^POST \S+\/cores\/connect /,
		/^POST \S+\/cache\/users /,
		/^WS \S+\/events \{"topic":\{"type":"servers"\},"type":"subscribe"\}$/,
	],
	// By key. Linked servers, theme, account appearance, onboarding, and vue-router's scroll memory.
	storage: [
		'local hosting-instance-metadata',
		'local modrinth-theme',
		'local modrinth-account-appearances',
		'local onboarding-checklist-dismissed',
		'session vue-router:scroll',
	],
}

const wireLine = (call: WireCall) => `${call.method} ${call.url}${call.body ? ` ${call.body}` : ''}`

export const shellOnly = (call: WireCall) =>
	SHELL_ONLY.wire.some((pattern) => pattern.test(wireLine(call)))

/**
 * Fetching the same thing again fewer times is invisible; more times is a regression. Writes must
 * match exactly. On the page area the shell's reads can't be told from the page's, so a read only
 * has to be one the old UI made too, no more times than it did; writes, but for `SHELL_ONLY`'s,
 * still match exactly.
 */
function compareWire(
	area: Area,
	before: ReadonlyArray<WireCall>,
	after: ReadonlyArray<WireCall>,
): Array<string> {
	if (area === 'window') return exactly(before.map(wireLine), after.map(wireLine))
	const read = (call: WireCall) => call.method === 'GET'
	const reads = multisetDifference(
		before.filter(read).map(wireLine),
		after.filter(read).map(wireLine),
	)
	const writes = (calls: ReadonlyArray<WireCall>) =>
		calls.filter((call) => !read(call) && !shellOnly(call)).map(wireLine)
	return [
		...reads.filter((message) => message.startsWith('extra')),
		...exactly(writes(before), writes(after)),
	]
}

function exactly(before: ReadonlyArray<string>, after: ReadonlyArray<string>): Array<string> {
	const distinct = multisetDifference([...new Set(before)], [...new Set(after)])
	if (distinct.length > 0) return distinct
	return multisetDifference(before, after).filter(
		(message) => !/^missing \d+x: (GET|WS) /.test(message),
	)
}

function comparePage(before: Tree, after: Tree): Array<Difference> {
	const out: Array<Difference> = []
	const size = (tree: Tree) => tree.box?.slice(2).join('x')
	if (size(before) !== size(after)) {
		out.push({ kind: 'page', message: `page area size: ${size(before)} -> ${size(after)}` })
	}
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

/** Names a node by its path of tags and classes, for a report. */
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

/**
 * Lines the two trees up by tag and depth (a longest common subsequence), so one missing node is
 * reported once and every node after it is still compared with its match.
 */
function align(a: ReadonlyArray<TreeNode>, b: ReadonlyArray<TreeNode>): Array<[number, number]> {
	const key = (node: TreeNode) => `${node.d} ${node.t}`
	let start = 0
	while (start < a.length && start < b.length && key(a[start]!) === key(b[start]!)) start++
	let endA = a.length
	let endB = b.length
	while (endA > start && endB > start && key(a[endA - 1]!) === key(b[endB - 1]!)) {
		endA--
		endB--
	}
	const pairs: Array<[number, number]> = []
	for (let i = 0; i < start; i++) pairs.push([i, i])
	const n = endA - start
	const m = endB - start
	if (n > 0 && m > 0) {
		// lengths[i][j]: the longest common run of a[start+i..] and b[start+j..].
		const lengths = new Uint32Array((n + 1) * (m + 1))
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				lengths[i * (m + 1) + j] =
					key(a[start + i]!) === key(b[start + j]!)
						? lengths[(i + 1) * (m + 1) + j + 1]! + 1
						: Math.max(lengths[(i + 1) * (m + 1) + j]!, lengths[i * (m + 1) + j + 1]!)
			}
		}
		let i = 0
		let j = 0
		while (i < n && j < m) {
			if (key(a[start + i]!) === key(b[start + j]!)) {
				pairs.push([start + i, start + j])
				i++
				j++
			} else if (lengths[(i + 1) * (m + 1) + j]! >= lengths[i * (m + 1) + j + 1]!) i++
			else j++
		}
	}
	for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k])
	return pairs
}

function compareTrees(
	properties: ReadonlyArray<string>,
	before: Tree,
	after: Tree,
): Array<Difference> {
	const out: Array<Difference> = []
	let more = 0
	const push = (message: string) => {
		if (out.length < MAX_TREE_DIFFERENCES) out.push({ kind: 'tree', message })
		else more++
	}
	const pairs = align(before.nodes, after.nodes)
	const matchedA = new Set(pairs.map(([i]) => i))
	const matchedB = new Set(pairs.map(([, j]) => j))
	before.nodes.forEach((_, i) => {
		if (!matchedA.has(i)) push(`missing node ${describe(before.nodes, i)}`)
	})
	after.nodes.forEach((_, j) => {
		if (!matchedB.has(j)) push(`extra node ${describe(after.nodes, j)}`)
	})
	for (const [i, j] of pairs) {
		const a = before.nodes[i]!
		const b = after.nodes[j]!
		const where = describe(before.nodes, i)
		if (a.x !== b.x) push(`text at ${where}: ${JSON.stringify(a.x)} -> ${JSON.stringify(b.x)}`)
		if (a.r.join() !== b.r.join()) push(`box at ${where}: [${a.r}] -> [${b.r}]`)
		const keys = new Set([...Object.keys(a.a ?? {}), ...Object.keys(b.a ?? {})])
		for (const key of keys) {
			const va = a.a?.[key]
			const vb = b.a?.[key]
			if (va !== vb) {
				push(`attribute ${key} at ${where}: ${JSON.stringify(va)} -> ${JSON.stringify(vb)}`)
			}
		}
		if (a.s === undefined || b.s === undefined) continue
		const sa = before.styles[a.s]!
		const sb = after.styles[b.s]!
		if (sa === sb) continue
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
	if (more > 0) out.push({ kind: 'tree', message: `and ${more} more tree differences` })
	return out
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

/**
 * Counts differing pixels in a browser canvas, and draws them red over a dimmed copy of `after`.
 * On the page area, `blurs` (`Tree.blurs`) that cross its edge mask a band inside that edge, as wide
 * as the blur reaches (3 radii): those pixels blend in the shell outside. Masked differences are
 * counted apart and drawn blue.
 */
async function diffPixels(
	page: () => Promise<Page>,
	before: Buffer,
	after: Buffer,
	pageArea: boolean,
	blurs: ReadonlyArray<ReadonlyArray<number>>,
): Promise<{ count: number; masked: number; diff: Buffer }> {
	if (before.equals(after)) return { count: 0, masked: 0, diff: Buffer.alloc(0) }
	const result = await (
		await page()
	).evaluate(
		async ([a, b, pageArea, blurs]) => {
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
			// The shell around the page area, unported while pages are, shows through its rounded,
			// anti-aliased corners and edges: off by one per channel, or anything in a corner.
			const tolerance = pageArea ? 1 : 0
			const corner = pageArea ? 12 : 0
			const inCorner = (x: number, y: number) =>
				(x < corner || x >= width - corner) && (y < corner || y >= height - corner)
			const mask = new Uint8Array(width * height)
			const fill = (x0: number, y0: number, x1: number, y1: number) => {
				for (let y = Math.max(0, Math.floor(y0)); y < Math.min(height, Math.ceil(y1)); y++) {
					for (let x = Math.max(0, Math.floor(x0)); x < Math.min(width, Math.ceil(x1)); x++) {
						mask[y * width + x] = 1
					}
				}
			}
			for (const [x = 0, y = 0, w = 0, h = 0, radius = 0] of blurs) {
				const reach = Math.ceil(3 * radius)
				if (x < 0) fill(0, y, reach, y + h)
				if (x + w > width) fill(width - reach, y, width, y + h)
				if (y < 0) fill(x, 0, x + w, reach)
				if (y + h > height) fill(x, height - reach, x + w, height)
			}
			let count = 0
			let masked = 0
			for (let i = 0; i < da.length; i += 4) {
				const same =
					inCorner((i / 4) % width, Math.floor(i / 4 / width)) ||
					(Math.abs(da[i]! - db[i]!) <= tolerance &&
						Math.abs(da[i + 1]! - db[i + 1]!) <= tolerance &&
						Math.abs(da[i + 2]! - db[i + 2]!) <= tolerance &&
						Math.abs(da[i + 3]! - db[i + 3]!) <= tolerance)
				const hidden = !same && mask[i / 4] === 1
				if (hidden) masked++
				else if (!same) count++
				out.data[i] = same ? db[i]! * 0.3 : hidden ? 0 : 255
				out.data[i + 1] = same ? db[i + 1]! * 0.3 : 0
				out.data[i + 2] = same ? db[i + 2]! * 0.3 : hidden ? 255 : 0
				out.data[i + 3] = 255
			}
			context.putImageData(out, 0, 0)
			const blob = await canvas.convertToBlob({ type: 'image/png' })
			const bytes = new Uint8Array(await blob.arrayBuffer())
			let binary = ''
			for (const byte of bytes) binary += String.fromCharCode(byte)
			return { count, masked, diff: btoa(binary) }
		},
		[before.toString('base64'), after.toString('base64'), pageArea, blurs] as const,
	)
	return { count: result.count, masked: result.masked, diff: Buffer.from(result.diff, 'base64') }
}
