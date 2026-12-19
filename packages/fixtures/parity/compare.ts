// The three checks: the picture, the pieces (accessibility roles and names) and where the steps land.

import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'

import type { Landed } from './browser.ts'

/** How far two pixels' colors may be apart before they count as different, from 0 to 1. */
const COLOR_THRESHOLD = 0.15

export interface Box {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
	/** Different pixels inside it. */
	readonly pixels: number
}

export interface PictureDiff {
	/** Share of pixels that differ, from 0 to 1. */
	readonly ratio: number
	/** The old picture faded, with the different pixels in red. */
	readonly diff: Buffer
	/** Where the differences cluster, biggest first. */
	readonly regions: ReadonlyArray<Box>
	/** Old, new and the red picture side by side, cut to each of the biggest regions. */
	readonly crops: ReadonlyArray<Buffer>
}

const CELL = 16
const PAD = 24

/** The title bar and left rail, which the shell's own states check. */
export const SHELL = [
	{ x: 0, y: 0, width: 1280, height: 48 },
	{ x: 0, y: 0, width: 64, height: 800 },
]

/** Compares the pictures, counting nothing inside `ignore`. */
export function comparePictures(
	oldPng: Buffer,
	newPng: Buffer,
	ignore: ReadonlyArray<Omit<Box, 'pixels'>> = [],
): PictureDiff {
	const before = PNG.sync.read(oldPng)
	const after = PNG.sync.read(newPng)
	const { width, height } = before
	for (const box of ignore)
		PNG.bitblt(before, after, box.x, box.y, box.width, box.height, box.x, box.y)
	const diff = new PNG({ width, height })
	const count = pixelmatch(before.data, after.data, diff.data, width, height, {
		threshold: COLOR_THRESHOLD,
		alpha: 0.25,
	})
	const regions = clusters(diff, width, height)
	const crops = regions.slice(0, 3).map((box) => sideBySide([before, after, diff], box))
	return { ratio: count / (width * height), diff: PNG.sync.write(diff), regions, crops }
}

/** Groups different pixels by touching 16px cells, so one changed control is one region. */
function clusters(diff: PNG, width: number, height: number): Array<Box> {
	const columns = Math.ceil(width / CELL)
	const rows = Math.ceil(height / CELL)
	const cells = new Uint32Array(columns * rows)
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 4
			// pixelmatch paints differences pure red.
			if (diff.data[at] === 255 && diff.data[at + 1] === 0 && diff.data[at + 2] === 0) {
				cells[Math.floor(y / CELL) * columns + Math.floor(x / CELL)]!++
			}
		}
	}
	const seen = new Uint8Array(cells.length)
	const boxes: Array<Box> = []
	for (let start = 0; start < cells.length; start++) {
		if (cells[start] === 0 || seen[start]) continue
		let [left, top, right, bottom, pixels] = [columns, rows, 0, 0, 0]
		const queue = [start]
		seen[start] = 1
		while (queue.length > 0) {
			const cell = queue.pop()!
			const [cx, cy] = [cell % columns, Math.floor(cell / columns)]
			left = Math.min(left, cx)
			right = Math.max(right, cx)
			top = Math.min(top, cy)
			bottom = Math.max(bottom, cy)
			pixels += cells[cell]!
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					const [nx, ny] = [cx + dx, cy + dy]
					if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue
					const next = ny * columns + nx
					if (cells[next] !== 0 && !seen[next]) {
						seen[next] = 1
						queue.push(next)
					}
				}
			}
		}
		const x = left * CELL
		const y = top * CELL
		boxes.push({
			x,
			y,
			width: Math.min(width, (right + 1) * CELL) - x,
			height: Math.min(height, (bottom + 1) * CELL) - y,
			pixels,
		})
	}
	return boxes.sort((a, b) => b.pixels - a.pixels)
}

function sideBySide(pictures: ReadonlyArray<PNG>, box: Box): Buffer {
	const source = pictures[0]!
	const x = Math.max(0, box.x - PAD)
	const y = Math.max(0, box.y - PAD)
	const width = Math.min(source.width, box.x + box.width + PAD) - x
	const height = Math.min(source.height, box.y + box.height + PAD) - y
	const gap = 8
	const out = new PNG({ width: width * pictures.length + gap * (pictures.length - 1), height })
	out.data.fill(255)
	pictures.forEach((picture, index) =>
		PNG.bitblt(picture, out, x, y, width, height, index * (width + gap), 0),
	)
	return PNG.sync.write(out)
}

interface Piece {
	readonly role: string
	readonly name: string
}

/**
 * The roles and names in a Playwright aria snapshot, one per element. Roles that read the same
 * to a person count as one: the old App marks its tabs as links and its search fields as text
 * boxes.
 */
function pieces(aria: string): Array<Piece> {
	const alike: Record<string, string> = { tab: 'tab', link: 'tab', searchbox: 'textbox' }
	return aria.split('\n').flatMap((line) => {
		const match = /^\s*- (\w+)(?: "((?:[^"\\]|\\.)*)")?/.exec(line)
		if (!match?.[1] || !COUNTED.includes(match[1])) return []
		return [{ role: alike[match[1]] ?? match[1], name: (match[2] ?? '').trim() }]
	})
}

const COUNTED = ['tab', 'link', 'button', 'heading', 'textbox', 'searchbox', 'checkbox', 'list']

export interface PieceDiff {
	readonly pass: boolean
	/** Role counts that differ, as "button 214 → 26". */
	readonly counts: ReadonlyArray<string>
	/** Named pieces the old App has and the new one lacks, and the other way. */
	readonly missing: ReadonlyArray<string>
	readonly extra: ReadonlyArray<string>
}

/** At most `slack` named pieces missing, and at most `slack` added. */
export function comparePieces(oldAria: string, newAria: string, slack = 2): PieceDiff {
	const before = pieces(oldAria)
	const after = pieces(newAria)
	const roles = [...new Set([...before, ...after].map((piece) => piece.role))].sort()
	const tally = (list: ReadonlyArray<Piece>, role: string) =>
		list.filter((piece) => piece.role === role).length
	const counts = roles.flatMap((role) => {
		const [was, now] = [tally(before, role), tally(after, role)]
		return was === now ? [] : [`${role === 'tab' ? 'tab or link' : role} ${was} → ${now}`]
	})
	// Spacing inside a name is layout, not wording.
	const key = (piece: Piece) => `${piece.role} ${piece.name.replace(/\s+/g, '').toLowerCase()}`
	const label = (piece: Piece) =>
		`${piece.role === 'tab' ? 'tab or link' : piece.role} "${piece.name}"`
	const lacking = (from: ReadonlyArray<Piece>, to: ReadonlyArray<Piece>) => {
		const left = to.filter((piece) => piece.name !== '').map(key)
		return [
			...new Set(
				from
					.filter((piece) => piece.name !== '')
					.filter((piece) => {
						const at = left.indexOf(key(piece))
						if (at === -1) return true
						left.splice(at, 1)
						return false
					})
					.map(label),
			),
		]
	}
	const missing = lacking(before, after)
	const extra = lacking(after, before)
	return { pass: missing.length <= slack && extra.length <= slack, counts, missing, extra }
}

/** Where each step should have landed and did not, said for a person. */
export function compareSteps(
	before: ReadonlyArray<Landed>,
	after: ReadonlyArray<Landed>,
): Array<string> {
	return before.flatMap((was, index) => {
		const now = after[index]
		if (!now) return []
		const problems: Array<string> = []
		if (was.path !== now.path) problems.push(`went to ${now.path}, the old App to ${was.path}`)
		const lacking = was.current.filter((name) => !now.current.includes(name))
		if (lacking.length > 0) problems.push(`"${lacking.join('", "')}" should read as current`)
		return problems.length === 0 ? [] : [`after step ${index + 1}: ${problems.join('; ')}`]
	})
}
