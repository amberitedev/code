import { describe, expect, it } from 'vite-plus/test'

import type { Animated } from './browser.ts'
import { compareMotion } from './motion.ts'

const animated = (fields: Partial<Animated>): Animated => ({
	target: 'div "Survival"',
	x: 64,
	y: 337,
	width: 80,
	height: 30,
	keyframes: 'opacity 0 > 1',
	duration: 100,
	delay: 0,
	easing: 'ease-out',
	iterations: 1,
	start: 336,
	...fields,
})

describe('comparing motion', () => {
	it('pairs animations by what they move and where, and says how the timing differs', () => {
		expect(
			compareMotion(
				[animated({})],
				[animated({ x: 70, duration: 150, easing: 'ease-in-out', start: 0 })],
			),
		).toEqual([
			'animates differently: opacity on div "Survival" at x 70, y 337: runs 150ms ease-in-out, ' +
				'the old App 100ms ease-out; begins 0ms after the step, the old App 336ms',
		])
	})

	it('counts a CSS delay and a JavaScript wait alike', () => {
		const old = animated({ start: 386 })
		expect(compareMotion([old], [animated({ delay: 50 })])).toEqual([])
	})

	it('pairs a move written as transform with one written as translate, by timing', () => {
		const old = animated({ keyframes: 'transform translate(-19px, -8px) > translate(0px)' })
		expect(compareMotion([old], [animated({ keyframes: 'translate -19px -8px > none' })])).toEqual(
			[],
		)
	})

	it('reads a fade caught a frame in as starting where the old one did', () => {
		expect(
			compareMotion([animated({})], [animated({ keyframes: 'opacity 0.0030777 > 1' })]),
		).toEqual([])
	})

	it('leaves out visibility, which only flips with a fade', () => {
		expect(compareMotion([animated({ keyframes: 'visibility hidden > visible' })], [])).toEqual([])
	})

	it('reads a scale of none as a scale of 1', () => {
		const old = animated({ keyframes: 'scale 0.9 > 1' })
		expect(compareMotion([old], [animated({ keyframes: 'scale 0.9 > none' })])).toEqual([])
	})

	it('owes no animation that repeats forever, and flags one the new App adds', () => {
		const spinner = animated({ keyframes: 'rotate 0deg > 360deg', iterations: 'forever' })
		expect(compareMotion([spinner], [])).toEqual([])
		expect(compareMotion([], [spinner])).toEqual([
			'repeats forever, which the repo does not allow: rotate on div "Survival" at x 64, y 337',
		])
	})

	it('says twenty cards that fade alike in one line', () => {
		const cards = Array.from({ length: 20 }, (_, index) =>
			animated({ target: `a "Card ${index}"`, y: index * 100 }),
		)
		expect(compareMotion(cards, [])).toEqual([
			'missing animation: opacity on a "Card 19" at x 64, y 1900, opacity 0 > 1, 100ms ease-out ' +
				'(and 19 more like it)',
		])
	})
})
