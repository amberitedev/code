// The page's pieces: each button, box, heading, run of text and icon, with what it says, where it
// sits and how it is styled. Both Apps' pieces are paired by what they say, so a difference reads
// as "missing", "moved" or "restyled" instead of as a count of red pixels.

import type { Box } from './compare.ts'

export interface Piece {
	/** Only for the report: pieces pair whatever their kind, since a link and a tab look alike. */
	readonly kind: 'control' | 'field' | 'heading' | 'text' | 'image' | 'shape'
	readonly name: string
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
	readonly color: string
	readonly background: string
	/** Weight and size, such as `600 14px`. */
	readonly font: string
}

export type Area = Omit<Box, 'pixels'>

/**
 * A page script that lists the visible pieces whose middle lies in `area`. Text, since it runs in
 * the page, where this package has no types.
 */
export const collect = (area: Area) => `(() => {
	const area = ${JSON.stringify(area)}
	const controls = 'button,a[href],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=option],[role=radio],input[type=checkbox],input[type=radio]'
	const fields = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea,select'
	const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]'
	const images = 'img,svg:not(svg svg),canvas,video'
	const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
	const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
	// Any CSS color as [r, g, b, a], whatever format the browser reports it in.
	const rgbOf = (color) => {
		canvas.clearRect(0, 0, 1, 1)
		canvas.fillStyle = 'rgba(0, 0, 0, 0)'
		canvas.fillStyle = color
		canvas.fillRect(0, 0, 1, 1)
		const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
		return [r, g, b, a / 255]
	}
	const opaque = (color) => !!color && rgbOf(color)[3] > 0
	const over = (top, bottom) => top.slice(0, 3).map((value, index) => value * top[3] + bottom[index] * (1 - top[3]))
	const css = (rgb) => 'rgb(' + rgb.map(Math.round).join(', ') + ')'
	// The color behind an element: its own and its parents' backgrounds, stacked.
	const behind = (element) => {
		const layers = []
		for (let at = element; at; at = at.parentElement) {
			const layer = rgbOf(getComputedStyle(at).backgroundColor)
			if (layer[3] > 0) layers.push(layer)
			if (layer[3] >= 1) break
		}
		return layers.reduceRight((bottom, top) => over(top, bottom), [0, 0, 0])
	}
	const background = (element) => css(behind(element))
	const painted = (style) =>
		opaque(style.backgroundColor) ||
		style.backgroundImage !== 'none' ||
		style.boxShadow !== 'none' ||
		['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style['border' + side + 'Width']) > 0 && opaque(style['border' + side + 'Color']))
	const intersect = (a, b) => {
		const left = Math.max(a.left, b.left)
		const top = Math.max(a.top, b.top)
		const right = Math.min(a.left + a.width, b.left + b.width)
		const bottom = Math.min(a.top + a.height, b.top + b.height)
		return { left, top, width: right - left, height: bottom - top }
	}
	// What a person sees of a piece: its box if it paints one, or else only its text, so a
	// see-through button or table cell can grow without counting. Text cut off by an ellipsis or
	// a clipping parent shows only inside that.
	const ink = (element, style, nodes) => {
		let box = element.getBoundingClientRect()
		if (!painted(style) && nodes.length > 0) {
			let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
			for (const node of nodes) {
				const range = document.createRange()
				range.selectNodeContents(node)
				const rect = range.getBoundingClientRect()
				if (rect.width < 1) continue
				left = Math.min(left, rect.left)
				top = Math.min(top, rect.top)
				right = Math.max(right, rect.right)
				bottom = Math.max(bottom, rect.bottom)
			}
			if (left !== Infinity) box = intersect({ left, top, width: right - left, height: bottom - top }, box)
		}
		for (let at = element, depth = 0; at && depth < 4; at = at.parentElement, depth++) {
			if (getComputedStyle(at).overflowX !== 'visible') box = intersect(box, at.getBoundingClientRect())
		}
		return box
	}
	// Hidden when something that paints, such as a modal's backdrop, lies on top. A see-through
	// layer, such as a link stretched over a whole card, hides nothing.
	const covered = (element, x, y) => {
		const stack = document.elementsFromPoint(x, y)
		const index = stack.findIndex((at) => at === element || element.contains(at) || at.contains(element))
		if (index < 0) return true
		return stack.slice(0, index).some((above) => {
			const style = getComputedStyle(above)
			return painted(style) || style.backdropFilter !== 'none'
		})
	}
	const pieces = []
	// Opacity multiplies down the tree, so a parent at 0 hides its children.
	const faded = (element) => {
		for (let at = element; at; at = at.parentElement) if (Number(getComputedStyle(at).opacity) < 0.05) return true
		return false
	}
	// The color a person sees: a faded parent blends the text into what is behind it.
	const blended = (element, color) => {
		const [r, g, b, a] = rgbOf(color)
		let alpha = a
		for (let at = element; at; at = at.parentElement) alpha *= Number(getComputedStyle(at).opacity)
		return css(over([r, g, b, alpha], behind(element)))
	}
	const add = (element, kind, name, nodes) => {
		const style = getComputedStyle(element)
		if (style.visibility !== 'visible' || faded(element)) return
		// The text's own element paints it, which may be styled apart from a wrapping button.
		const text = nodes.length > 0 ? getComputedStyle(nodes[0].parentElement) : style
		const box = ink(element, style, nodes)
		if (box.width < 2 || box.height < 2) return
		const x = box.left + box.width / 2
		const y = box.top + box.height / 2
		if (x < area.x || x > area.x + area.width || y < area.y || y > area.y + area.height) return
		if (covered(element, x, y)) return
		pieces.push({
			kind,
			name,
			x: Math.round(box.left),
			y: Math.round(box.top),
			width: Math.round(box.width),
			height: Math.round(box.height),
			color: blended(nodes.length > 0 ? nodes[0].parentElement : element, text.color),
			background: background(element),
			font: text.fontWeight + ' ' + text.fontSize,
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
	// unnamed, and its text is listed piece by piece. An icon button is unnamed too, whatever its
	// aria-label says.
	const label = (element) => {
		const nodes = texts(element)
		const lines = new Set(nodes.map((node) => Math.round(node.parentElement.getBoundingClientRect().top / 8)))
		const text = clean(nodes.map((node) => node.textContent).join(' '))
		return lines.size <= 1 && text.length <= 40 ? text : ''
	}
	const named = new Set()
	for (const element of document.querySelectorAll(controls)) {
		const name = label(element)
		if (name) named.add(element)
		// A button that draws nothing itself, such as one that shows only on hover, is only its icon.
		if (name || painted(getComputedStyle(element))) add(element, 'control', name, name ? texts(element) : [])
	}
	for (const element of document.querySelectorAll(fields)) {
		add(element, 'field', clean(element.getAttribute('placeholder')) || clean(element.getAttribute('aria-label')) || clean(element.value), [])
	}
	for (const element of document.querySelectorAll(images)) add(element, 'image', '', [])
	// A drawn shape counts when it stands out from what is behind it.
	const standsOut = (element, style) =>
		style.backgroundImage !== 'none' ||
		style.boxShadow !== 'none' ||
		['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style['border' + side + 'Width']) > 0 && opaque(style['border' + side + 'Color'])) ||
		(!!element.parentElement && Math.hypot(...behind(element).map((value, index) => value - behind(element.parentElement)[index])) > 6)
	// Cards, tables, pills and other drawn shapes, so a box that grows or shrinks counts.
	for (const element of document.querySelectorAll('body *')) {
		if (element.matches(controls + ',' + fields + ',' + images)) continue
		const box = element.getBoundingClientRect()
		if (box.width >= 6 && box.height >= 6 && standsOut(element, getComputedStyle(element))) add(element, 'shape', '', [])
	}
	for (const node of texts(document.body)) {
		const element = node.parentElement
		const control = element.closest(controls)
		if ((control && named.has(control)) || element.closest(fields + ',script,style')) continue
		add(element, element.closest(headings) ? 'heading' : 'text', clean(node.textContent), [node])
	}
	// Text one App splits across elements on a line, such as a highlighted file name, is one piece.
	const merged = []
	for (const piece of pieces) {
		const last = merged[merged.length - 1]
		const gap = last ? piece.x - (last.x + last.width) : -1
		if (last && ['text', 'heading'].includes(last.kind) && last.kind === piece.kind && Math.abs(last.y - piece.y) <= 3 && gap >= -2 && gap <= 6) {
			merged[merged.length - 1] = { ...last, name: last.name + (gap >= 2 ? ' ' : '') + piece.name, width: piece.x + piece.width - last.x, height: Math.max(last.height, piece.height) }
		} else merged.push(piece)
	}
	// A box drawn around a single icon or a text pill is that piece already.
	const same = (a, b) => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2
	return merged.filter((piece) => piece.kind !== 'shape' || !merged.some((other) => other.kind !== 'shape' && same(piece, other)))
})()`

/** How far a piece may move or grow, in pixels, before it counts. */
const MOVE = 4
/**
 * How far two colors may be apart before they count, in CIE Lab units (black to white is 100).
 * Calibrated on reviewed screens: a dark tile turning from maroon to gray-green is 17, an icon
 * reviewers could not tell apart was 10.
 */
const COLOR = 12

const LABEL: Record<Piece['kind'], string> = {
	control: 'button or link',
	field: 'text box',
	heading: 'heading',
	text: 'text',
	image: 'icon or image',
	shape: 'box',
}

const said = (piece: Piece) =>
	piece.name === '' ? `unnamed ${LABEL[piece.kind]}` : `${LABEL[piece.kind]} "${piece.name}"`
const at = (piece: Piece) => `at x ${piece.x}, y ${piece.y}`
// Relative times are the fixture's or live, not the page's: "2m ago", "11 days ago" and
// "In 9 minutes" are the same piece.
const ago = /\b(?:\d+\s*[a-z]*\s+ago|in\s+\d+\s+[a-z]+)\b/gi
/**
 * A count or ping alone, such as "972.7K", "6,336" or "52 ms". Modrinth's counts and servers' pings
 * move between the old App's capture and the new App's check, so only their form has to match.
 */
const count = /^[\d.,]+(?=\s*(?:[KMB]|ms)?$)/
const live = (piece: Piece) => count.test(piece.name)
// The kind is left out, since text turned into a button looks the same.
const key = (piece: Piece) =>
	piece.name
		.replace(ago, 'ago')
		.replace(count, '#')
		// A live server number inside a longer line, such as "57 ms US East" or "3,843 recent plays".
		.replace(/\b[\d.,]+[KMB]? (ms|online|recent plays)\b/gi, '# $1')
		.replace(/\s+/g, '')
		.toLowerCase()
const middle = (piece: Piece) => [piece.x + piece.width / 2, piece.y + piece.height / 2] as const
const distance = (a: Piece, b: Piece) => {
	const [ax, ay] = middle(a)
	const [bx, by] = middle(b)
	return Math.hypot(ax - bx, ay - by)
}
/** An `rgb(r, g, b)` color in CIE Lab, where distance follows what the eye sees. */
function lab(color: string): ReadonlyArray<number> {
	const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map((value) => {
		const channel = Number(value) / 255
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
	})
	const f = (value: number) => (value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116)
	const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047)
	const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722)
	const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883)
	return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const colorApart = (a: string, b: string) => {
	const [x, y] = [lab(a), lab(b)]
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
		readonly restyled: number
	}
	/** The differences in words, worst first. */
	readonly lines: ReadonlyArray<string>
}

/** How far apart an unnamed piece and its partner may sit, in pixels between their middles. */
const NEAR = 32

/** Pairs what `fits`, nearest pairs first across the whole page, so one piece can't take another's partner. */
function pairUp(
	olds: ReadonlyArray<Piece>,
	nows: ReadonlySet<Piece>,
	fits: (old: Piece, now: Piece) => boolean,
): Array<readonly [Piece, Piece]> {
	const candidates = olds
		.flatMap((old) => [...nows].filter((now) => fits(old, now)).map((now) => [old, now] as const))
		.sort(([a, b], [c, d]) => distance(a, b) - distance(c, d))
	const taken = new Set<Piece>()
	return candidates.filter(([old, now]) => {
		if (taken.has(old) || taken.has(now)) return false
		taken.add(old).add(now)
		return true
	})
}

/**
 * Pairs the old App's pieces with the new one's: first by what they say, then what is left by
 * where it sits, as reworded (two unnamed pieces there are the same piece). Whatever has no
 * partner is missing or extra.
 */
export function comparePieces(
	before: ReadonlyArray<Piece>,
	after: ReadonlyArray<Piece>,
	/** The average color each App's picture shows inside a piece's box. */
	looks: { readonly before: (piece: Piece) => string; readonly after: (piece: Piece) => string },
): PieceDiff {
	const free = new Set(after)
	const pairs = pairUp(before, free, (old, now) => old.name !== '' && key(old) === key(now))
	for (const [, now] of pairs) free.delete(now)
	const paired = new Set(pairs.map(([old]) => old))
	const unpaired = before.filter((old) => !paired.has(old))
	const reworded: Array<string> = []
	// Close middles, or the same corner: a box that only grew keeps its corner.
	const there = (old: Piece, now: Piece) =>
		distance(old, now) <= NEAR ||
		(Math.abs(old.x - now.x) <= MOVE && Math.abs(old.y - now.y) <= MOVE)
	for (const [old, now] of pairUp(unpaired, free, there)) {
		free.delete(now)
		paired.add(old)
		if (old.name === '' && now.name === '') pairs.push([old, now])
		else reworded.push(`reworded: ${said(old)} reads "${now.name}" ${at(now)}`)
	}
	const missing = unpaired
		.filter((old) => !paired.has(old))
		.map((old) => `missing: ${said(old)} ${at(old)}`)
	const extra = [...free].map((now) => `extra: ${said(now)} ${at(now)}`)

	// A count's width is the data's, and what sits beside it on its line moves with it.
	const countPairs = pairs.filter(([old]) => live(old))
	const besideCount = (old: Piece, dx: number) =>
		countPairs.some(
			([was, now]) =>
				old.y < was.y + was.height &&
				was.y < old.y + old.height &&
				Math.min(Math.abs(old.x + old.width - was.x), Math.abs(was.x + was.width - old.x)) <= 16 &&
				Math.abs(dx) <= Math.abs(now.width - was.width) + MOVE,
		)

	// One change above a block moves all of it, so moves that share a shift are one line.
	const shifts = new Map<string, Array<Piece>>()
	const restyled: Array<string> = []
	for (const [old, now] of pairs) {
		const [dx, dy, dw, dh] = [
			now.x - old.x,
			now.y - old.y,
			now.width - old.width,
			now.height - old.height,
		]
		// A relative time's or a count's width is the data's, so it only has to keep one edge in place.
		const anchored =
			(/ ago\b/i.test(old.name) || live(old)) && Math.min(Math.abs(dx), Math.abs(dx + dw)) <= MOVE
		const deltas = anchored
			? [dy, dh]
			: Math.abs(dw) <= MOVE && besideCount(old, dx)
				? [dy, dw, dh]
				: [dx, dy, dw, dh]
		if (deltas.some((delta) => Math.abs(delta) > MOVE)) {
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
		const [oldWeight = 0, oldSize = 0] = old.font.split(' ').map(parseFloat)
		const [weight = 0, size = 0] = now.font.split(' ').map(parseFloat)
		const changes = [
			// An icon's color is only its currentColor, which it may not use.
			old.name !== '' && colorApart(old.color, now.color) > COLOR
				? `text ${old.color} → ${now.color}`
				: '',
			colorApart(old.background, now.background) > COLOR
				? `background ${old.background} → ${now.background}`
				: '',
			// Only text shows its font.
			old.name === '' || oldWeight === weight ? '' : `weight ${oldWeight} → ${weight}`,
			old.name === '' || Math.abs(oldSize - size) <= 0.5 ? '' : `size ${oldSize}px → ${size}px`,
			// An icon or box can change what it shows, such as its picture or tint, with no style change.
			(old.kind === 'image' || old.kind === 'shape') &&
			colorApart(looks.before(old), looks.after(now)) > COLOR
				? `looks ${looks.before(old)} → ${looks.after(now)} on average`
				: '',
		].filter(Boolean)
		if (changes.length > 0)
			restyled.push(`restyled: ${said(now)} ${at(now)}: ${changes.join(', ')}`)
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
		restyled: restyled.length,
	}
	return {
		pass: Object.values(counts).every((count) => count === 0),
		counts,
		lines: [...missing, ...extra, ...reworded, ...moved, ...restyled],
	}
}
