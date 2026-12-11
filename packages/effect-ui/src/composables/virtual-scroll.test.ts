import { expect, test } from 'vite-plus/test'

import { virtualRange } from './virtual-scroll.ts'

const viewport = (scrollTop: number) => ({
	scrollTop,
	viewportHeight: 200,
	containerOffset: 100,
	listBottom: 0,
})

test('before the list is measured, the first items render', () => {
	expect(virtualRange(100, null, { itemHeight: 20 })).toEqual({
		start: 0,
		end: 20,
		top: 0,
		totalHeight: 2000,
	})
})

test('the rows in view render with a buffer on each side, and none past the end', () => {
	// 300px scrolled, 100px of it above the list: row 10 is at the top, 10 rows fit.
	expect(virtualRange(100, viewport(300), { itemHeight: 20 })).toEqual({
		start: 5,
		end: 25,
		top: 100,
		totalHeight: 2000,
	})
	expect(virtualRange(30, viewport(700), { itemHeight: 20 })).toMatchObject({ start: 10, end: 30 })
})

test('a disabled window renders every item', () => {
	expect(virtualRange(100, viewport(300), { itemHeight: 20, enabled: false })).toMatchObject({
		start: 0,
		end: 100,
		top: 0,
	})
})
