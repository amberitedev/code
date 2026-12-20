import { describe, expect, it } from 'vite-plus/test'

import { comparePieces, type Piece } from './elements.ts'

const piece = (fields: Partial<Piece> & Pick<Piece, 'name' | 'x' | 'y'>): Piece => ({
	kind: 'text',
	width: 100,
	height: 20,
	color: 'rgb(227, 214, 203)',
	background: 'rgb(32, 26, 22)',
	font: '400 16px',
	...fields,
})

const same = {
	before: (piece: Piece) => piece.background,
	after: (piece: Piece) => piece.background,
}

describe('comparing pieces', () => {
	it('pairs a name with its nearest match, so a renamed author is not taken for the title', () => {
		const title = piece({ kind: 'heading', name: 'Fabulously Optimized', x: 217, y: 247 })
		const before = [piece({ kind: 'control', name: 'Fabulously Optimized', x: 457, y: 247 }), title]
		const after = [title, piece({ kind: 'control', name: 'robotkoer', x: 457, y: 248 })]
		expect(comparePieces(before, after, same).lines).toEqual([
			'reworded: button or link "Fabulously Optimized" reads "robotkoer" at x 457, y 248',
		])
	})

	it('reads relative times as the same piece, as long as one edge stays put', () => {
		const before = [piece({ name: '12m ago', x: 880, y: 272, width: 56 })]
		expect(
			comparePieces(before, [piece({ name: '2m ago', x: 888, y: 272, width: 48 })], same).pass,
		).toBe(true)
		expect(
			comparePieces(before, [piece({ name: '2m ago', x: 858, y: 281, width: 78 })], same).lines,
		).toEqual(['moved: text "2m ago" 22px left, 9px lower, 22px wider'])
	})

	it('reads live counts by their form, and lets the icon beside one move with its width', () => {
		const icon = (x: number) => piece({ kind: 'image', name: '', x, y: 458, width: 20 })
		const before = [icon(870), piece({ name: '6,336', x: 895, y: 458, width: 40 })]
		const after = [icon(858), piece({ name: '16,332', x: 883, y: 458, width: 52 })]
		expect(comparePieces(before, after, same).pass).toBe(true)
		const plays = (name: string) => [piece({ name, x: 300, y: 120, width: 120 })]
		expect(comparePieces(plays('3,843 recent plays'), plays('3,847 recent plays'), same).pass).toBe(
			true,
		)
		expect(
			comparePieces(before, [icon(858), piece({ name: '6.3K', x: 883, y: 458, width: 52 })], same)
				.lines,
		).toEqual([
			'reworded: text "6,336" reads "6.3K" at x 883, y 458',
			'moved: unnamed icon or image 12px left',
		])
	})

	it('pairs unnamed icons by where they sit, and counts one only when it is gone', () => {
		const icon = piece({ kind: 'image', name: '', x: 478, y: 553, width: 16, height: 16 })
		expect(comparePieces([icon], [{ ...icon, x: 480 }], same).pass).toBe(true)
		expect(comparePieces([icon], [], same).lines).toEqual([
			'missing: unnamed icon or image at x 478, y 553',
		])
	})

	it('counts a dark tint a person sees, and not one they cannot', () => {
		const tile = piece({ kind: 'shape', name: '', x: 101, y: 367, width: 138, height: 138 })
		const looks = (color: string) => ({ before: () => 'rgb(73, 45, 46)', after: () => color })
		expect(comparePieces([tile], [tile], looks('rgb(52, 58, 50)')).counts.restyled).toBe(1)
		expect(comparePieces([tile], [tile], looks('rgb(70, 47, 47)')).pass).toBe(true)
	})
})
