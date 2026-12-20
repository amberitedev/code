// The picture check, and where the steps land. `elements.ts` has the pieces check.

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
	/** Share of the page's pixels that differ, from 0 to 1. */
	readonly ratio: number
	/** Share that differs outside every piece: what the pieces check cannot explain. */
	readonly leftover: number
	/** The old picture faded, with the different pixels in red. */
	readonly diff: Buffer
	/** Where the differences cluster, biggest first. */
	readonly regions: ReadonlyArray<Box>
	/** Old, new and the red picture side by side, cut to each of the biggest regions. */
	readonly crops: ReadonlyArray<Buffer>
}

/** The average color `png` shows inside a box, as `rgb(r, g, b)`. */
export function averager(png: Buffer) {
	const { data, width, height } = PNG.sync.read(png)
	return (box: Omit<Box, 'pixels'>) => {
		const sum = [0, 0, 0]
		let count = 0
		for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.height); y++) {
			for (let x = Math.max(0, box.x); x < Math.min(width, box.x + box.width); x++) {
				const at = (y * width + x) * 4
				for (let channel = 0; channel < 3; channel++) sum[channel]! += data[at + channel]!
				count++
			}
		}
		return `rgb(${sum.map((value) => Math.round(value / Math.max(1, count))).join(', ')})`
	}
}

const CELL = 16
const PAD = 24

const red = (data: Buffer, at: number) =>
	data[at] === 255 && data[at + 1] === 0 && data[at + 2] === 0

/**
 * Compares the pictures inside `area` only, less the `skipped` boxes. `pieces` are the boxes the
 * pieces check covers.
 */
export function comparePictures(
	oldPng: Buffer,
	newPng: Buffer,
	area: Omit<Box, 'pixels'>,
	pieces: ReadonlyArray<Omit<Box, 'pixels'>>,
	skipped: ReadonlyArray<Omit<Box, 'pixels'>> = [],
): PictureDiff {
	const before = PNG.sync.read(oldPng)
	const after = PNG.sync.read(newPng)
	const { width, height } = before
	const inside = (x: number, y: number, box: Omit<Box, 'pixels'>) =>
		x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
	// Outside the area, the new picture takes the old one's pixels, so nothing there counts.
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (inside(x, y, area) && !skipped.some((box) => inside(x, y, box))) continue
			const at = (y * width + x) * 4
			before.data.copy(after.data, at, at, at + 4)
		}
	}
	const diff = new PNG({ width, height })
	const count = pixelmatch(before.data, after.data, diff.data, width, height, {
		threshold: COLOR_THRESHOLD,
		alpha: 0.25,
	})
	const covered = new Uint8Array(width * height)
	for (const box of pieces) {
		for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.height); y++) {
			covered.fill(
				1,
				y * width + Math.max(0, box.x),
				y * width + Math.min(width, box.x + box.width),
			)
		}
	}
	let left = 0
	for (let index = 0; index < width * height; index++) {
		if (!covered[index] && red(diff.data, index * 4)) left++
	}
	const pixels = area.width * area.height
	const regions = clusters(diff, width, height)
	const crops = regions.slice(0, 3).map((box) => sideBySide([before, after, diff], box))
	return {
		ratio: count / pixels,
		leftover: left / pixels,
		diff: PNG.sync.write(diff),
		regions,
		crops,
	}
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
			if (red(diff.data, at)) {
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
		if (was.dialog !== now.dialog)
			problems.push(
				was.dialog
					? 'no dialog opened, the old App opened one'
					: 'a dialog opened, the old App opened none',
			)
		if (lacking.length > 0) problems.push(`"${lacking.join('", "')}" should read as current`)
		return problems.length === 0 ? [] : [`after step ${index + 1}: ${problems.join('; ')}`]
	})
}

/** A picture cut to `area` and shrunk `by` times, each pixel the average of the ones it covers. */
export function shrink(png: Buffer, area: Omit<Box, 'pixels'>, by: number): PNG {
	const source = PNG.sync.read(png)
	const out = new PNG({ width: Math.floor(area.width / by), height: Math.floor(area.height / by) })
	for (let y = 0; y < out.height; y++) {
		for (let x = 0; x < out.width; x++) {
			const sum = [0, 0, 0]
			for (let dy = 0; dy < by; dy++) {
				for (let dx = 0; dx < by; dx++) {
					const at = ((area.y + y * by + dy) * source.width + area.x + x * by + dx) * 4
					for (let channel = 0; channel < 3; channel++) sum[channel]! += source.data[at + channel]!
				}
			}
			const at = (y * out.width + x) * 4
			for (let channel = 0; channel < 3; channel++)
				out.data[at + channel] = Math.round(sum[channel]! / (by * by))
			out.data[at + 3] = 255
		}
	}
	return out
}

export interface FilmDiff {
	/** Share of pixels that differ in each frame pair, from 0 to 1. */
	readonly ratios: ReadonlyArray<number>
	/** Old, new and the red picture side by side, one row per frame where either App moved. */
	readonly strip: Buffer
}

/**
 * Compares two films frame by frame. Each frame is already cut to the page's area and shrunk,
 * as `shrink` makes them. A film that ends sooner holds its last frame.
 */
export function compareFilms(before: ReadonlyArray<PNG>, after: ReadonlyArray<PNG>): FilmDiff {
	const length = Math.max(before.length, after.length)
	const rows: Array<ReadonlyArray<PNG>> = []
	const ratios: Array<number> = []
	const same = (a: PNG | undefined, b: PNG | undefined) => !!a && !!b && a.data.equals(b.data)
	for (let index = 0; index < length; index++) {
		const old = before[Math.min(index, before.length - 1)]!
		const now = after[Math.min(index, after.length - 1)]!
		const { width, height } = old
		const diff = new PNG({ width, height })
		const count =
			now.width === width && now.height === height
				? pixelmatch(old.data, now.data, diff.data, width, height, {
						threshold: COLOR_THRESHOLD,
						alpha: 0.25,
					})
				: width * height
		ratios.push(count / (width * height))
		// A row only where either App's picture changed, so a still stretch is one row.
		const moved =
			index === 0 ||
			!same(before[index], before[index - 1]) ||
			!same(after[index], after[index - 1])
		if (moved) rows.push([old, now, diff])
	}
	const [cell] = rows[0] ?? []
	if (!cell) return { ratios, strip: PNG.sync.write(new PNG({ width: 1, height: 1 })) }
	const gap = 6
	const out = new PNG({
		width: cell.width * 3 + gap * 2,
		height: rows.length * (cell.height + gap),
	})
	out.data.fill(255)
	rows.forEach((row, index) =>
		row.forEach((picture, column) =>
			PNG.bitblt(
				picture,
				out,
				0,
				0,
				Math.min(picture.width, cell.width),
				Math.min(picture.height, cell.height),
				column * (cell.width + gap),
				index * (cell.height + gap),
			),
		),
	)
	return { ratios, strip: PNG.sync.write(out) }
}
