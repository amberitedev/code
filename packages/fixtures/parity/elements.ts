// The page's pieces, element by element: what each one says, where it sits and its colors. Both
// Apps' pieces are paired by what they say, so a difference reads as "missing", "moved" or
// "recolored" instead of as a count of red pixels.

import type { Box } from './compare.ts'

export interface Piece {
	/** Only for the report: pieces pair whatever their kind, since a link and a tab look alike. */
	readonly kind: 'control' | 'field' | 'heading' | 'text'
	readonly name: string
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
	readonly color: string
	readonly background: string
}

export type Area = Omit<Box, 'pixels'>

/**
 * A page script that lists the visible pieces whose middle lies in `area`. Text, since it runs in
 * the page, where this package has no types.
 */
export const collect = (area: Area) => `(() => {
	const area = ${JSON.stringify(area)}
	const controls = 'button,a[href],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=option],[role=radio]'
	const fields = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea,select'
	const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]'
	const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
	const opaque = (color) => color && color !== 'transparent' && !/rgba\\(.*,\\s*0\\)$/.test(color)
	const background = (element) => {
		for (let at = element; at; at = at.parentElement) {
			const color = getComputedStyle(at).backgroundColor
			if (opaque(color)) return color
		}
		return 'rgb(0, 0, 0)'
	}
	const pieces = []
	const add = (element, kind, name) => {
		const box = element.getBoundingClientRect()
		if (box.width < 1 || box.height < 1) return
		const x = box.left + box.width / 2
		const y = box.top + box.height / 2
		if (x < area.x || x > area.x + area.width || y < area.y || y > area.y + area.height) return
		const style = getComputedStyle(element)
		if (style.visibility !== 'visible' || Number(style.opacity) === 0) return
		// Hidden behind a modal's backdrop, or another layer.
		const hit = document.elementFromPoint(x, y)
		if (!hit || !(hit === element || element.contains(hit) || hit.contains(element))) return
		pieces.push({
			kind,
			name,
			x: Math.round(box.left),
			y: Math.round(box.top),
			width: Math.round(box.width),
			height: Math.round(box.height),
			color: style.color,
			background: background(element),
		})
	}
	// Text a person can see: screen-reader-only text sits in a 1px box.
	const shown = (node) => {
		const box = node.parentElement?.getBoundingClientRect()
		return !!box && box.width > 2 && box.height > 2 && !!clean(node.textContent)
	}
	const texts = (root) => {
		const found = []
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
		for (let node = walker.nextNode(); node; node = walker.nextNode()) if (shown(node)) found.push(node)
		return found
	}
	// A button whose text sits on one line is named by it. A bigger one, such as a whole row, is
	// unnamed, and its text is listed piece by piece.
	const label = (element) => {
		const nodes = texts(element)
		const lines = new Set(nodes.map((node) => Math.round(node.parentElement.getBoundingClientRect().top / 8)))
		const text = clean(nodes.map((node) => node.textContent).join(' '))
		return lines.size <= 1 && text.length <= 40 ? text : ''
	}
	const named = new Set()
	for (const element of document.querySelectorAll(controls)) {
		// An icon button is unnamed, whatever its aria-label says.
		const name = label(element)
		if (name) named.add(element)
		add(element, 'control', name)
	}
	for (const element of document.querySelectorAll(fields)) {
		add(element, 'field', clean(element.getAttribute('placeholder')) || clean(element.getAttribute('aria-label')) || clean(element.value))
	}
	for (const element of document.querySelectorAll(headings)) add(element, 'heading', clean(texts(element).map((node) => node.textContent).join(' ')))
	const seen = new Set()
	for (const node of texts(document.body)) {
		const element = node.parentElement
		if (seen.has(element)) continue
		seen.add(element)
		const control = element.closest(controls)
		if ((control && named.has(control)) || element.closest(fields + ',' + headings + ',script,style')) continue
		const own = [...element.childNodes].filter((child) => child.nodeType === 3).map((child) => child.textContent).join(' ')
		add(element, 'text', clean(own))
	}
	// Text one App splits across elements on a line, such as a highlighted file name, is one piece.
	const merged = []
	for (const piece of pieces) {
		const last = merged[merged.length - 1]
		const gap = last ? piece.x - (last.x + last.width) : -1
		if (last && last.kind === 'text' && piece.kind === 'text' && Math.abs(last.y - piece.y) <= 3 && gap >= -2 && gap <= 6) {
			merged[merged.length - 1] = { ...last, name: last.name + (gap >= 2 ? ' ' : '') + piece.name, width: piece.x + piece.width - last.x, height: Math.max(last.height, piece.height) }
		} else merged.push(piece)
	}
	return merged
})()`

/** How far a piece may move or grow, in pixels, before it counts. */
const MOVE = 4
/** How far two colors may be apart, out of 441 (black to white), before they count. */
const COLOR = 40

const LABEL: Record<Piece['kind'], string> = {
	control: 'button or link',
	field: 'box',
	heading: 'heading',
	text: 'text',
}

const said = (piece: Piece) =>
	piece.name === '' ? `unnamed ${LABEL[piece.kind]}` : `${LABEL[piece.kind]} "${piece.name}"`
const at = (piece: Piece) => `at x ${piece.x}, y ${piece.y}`
// Relative times are the fixture's, not the page's: "2m ago" and "1m ago" are the same piece.
const ago = /\b\d+\s*[a-z]*\s+ago\b/gi
// The kind is left out, since text turned into a button looks the same.
const key = (piece: Piece) => piece.name.replace(ago, 'ago').replace(/\s+/g, '').toLowerCase()
const middle = (piece: Piece) => [piece.x + piece.width / 2, piece.y + piece.height / 2] as const
const distance = (a: Piece, b: Piece) => {
	const [ax, ay] = middle(a)
	const [bx, by] = middle(b)
	return Math.hypot(ax - bx, ay - by)
}
const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
const colorApart = (a: string, b: string) => {
	const [x, y] = [rgb(a), rgb(b)]
	return Math.hypot(...x.map((value, index) => value - (y[index] ?? 0)))
}

export interface PieceDiff {
	readonly pass: boolean
	/** Each kind of difference, counted. */
	readonly counts: {
		readonly missing: number
		readonly extra: number
		readonly reworded: number
		readonly moved: number
		readonly recolored: number
	}
	/** The differences in words, worst first. */
	readonly lines: ReadonlyArray<string>
}

/**
 * Pairs the old App's pieces with the new one's: first by what they say, nearest first, then
 * what is left by where it sits, as reworded (two icons there are the same piece). Whatever has no
 * partner is missing or extra.
 */
export function comparePieces(
	before: ReadonlyArray<Piece>,
	after: ReadonlyArray<Piece>,
): PieceDiff {
	const free = new Set(after)
	const pairs: Array<readonly [Piece, Piece]> = []
	const unpaired: Array<Piece> = []
	for (const old of before) {
		let best: Piece | undefined
		for (const now of free) {
			if (
				old.name !== '' &&
				key(now) === key(old) &&
				(!best || distance(old, now) < distance(old, best))
			)
				best = now
		}
		if (best) {
			free.delete(best)
			pairs.push([old, best])
		} else unpaired.push(old)
	}
	const reworded: Array<string> = []
	const missing: Array<string> = []
	for (const old of unpaired) {
		let best: Piece | undefined
		for (const now of free) {
			if (distance(old, now) <= 24 && (!best || distance(old, now) < distance(old, best)))
				best = now
		}
		if (best && best.name === '' && old.name === '') {
			free.delete(best)
			pairs.push([old, best])
		} else if (best) {
			free.delete(best)
			reworded.push(`reworded: ${said(old)} reads "${best.name}" ${at(best)}`)
		} else missing.push(`missing: ${said(old)} ${at(old)}`)
	}
	const extra = [...free].map((now) => `extra: ${said(now)} ${at(now)}`)

	// One change above a block moves all of it, so moves that share a shift are one line.
	const shifts = new Map<string, Array<Piece>>()
	const recolored: Array<string> = []
	for (const [old, now] of pairs) {
		const [dx, dy, dw, dh] = [
			now.x - old.x,
			now.y - old.y,
			now.width - old.width,
			now.height - old.height,
		]
		if ([dx, dy, dw, dh].some((delta) => Math.abs(delta) > MOVE)) {
			const shift = [
				dx === 0 ? '' : `${Math.abs(dx)}px ${dx > 0 ? 'right' : 'left'}`,
				dy === 0 ? '' : `${Math.abs(dy)}px ${dy > 0 ? 'lower' : 'higher'}`,
				dw === 0 ? '' : `${Math.abs(dw)}px ${dw > 0 ? 'wider' : 'narrower'}`,
				dh === 0 ? '' : `${Math.abs(dh)}px ${dh > 0 ? 'taller' : 'shorter'}`,
			]
				.filter(Boolean)
				.join(', ')
			shifts.set(shift, [...(shifts.get(shift) ?? []), now])
		}
		const text = colorApart(old.color, now.color) > COLOR
		const fill = colorApart(old.background, now.background) > COLOR
		if (text || fill) {
			recolored.push(
				`recolored: ${said(now)} ${at(now)}: ` +
					[
						text ? `text ${old.color} → ${now.color}` : '',
						fill ? `background ${old.background} → ${now.background}` : '',
					]
						.filter(Boolean)
						.join(', '),
			)
		}
	}
	const moved = [...shifts].map(([shift, pieces]) =>
		pieces.length === 1
			? `moved: ${said(pieces[0]!)} ${shift}`
			: `moved: ${pieces.length} pieces ${shift}, among them ${pieces
					.slice(0, 3)
					.map(said)
					.join(', ')}`,
	)
	const movedCount = [...shifts.values()].reduce((sum, pieces) => sum + pieces.length, 0)
	const counts = {
		missing: missing.length,
		extra: extra.length,
		reworded: reworded.length,
		moved: movedCount,
		recolored: recolored.length,
	}
	return {
		pass: Object.values(counts).every((count) => count === 0),
		counts,
		lines: [...missing, ...extra, ...reworded, ...moved, ...recolored],
	}
}
