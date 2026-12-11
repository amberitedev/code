import { expect, test } from 'vite-plus/test'

import { navigationScroll, type ScrollEntry } from './use-viewport-scroll-restore.ts'

const page = (fullPath: string, options: Partial<ScrollEntry> = {}): ScrollEntry => ({
	seq: 1,
	path: fullPath.split('?')[0]!,
	fullPath,
	pop: false,
	saveScroll: false,
	manualScroll: false,
	...options,
})

const browse = page('/browse/mod?q=sodium', { saveScroll: true })
const project = page('/project/sodium')

test('a page that saves its scroll keeps its offset, and back returns to it', () => {
	const left = navigationScroll(browse, project, new Map(), 1200)
	expect(left).toEqual({ saved: new Map([['/browse/mod?q=sodium', 1200]]), top: 0 })

	const back = navigationScroll(project, { ...browse, pop: true }, left!.saved, 0)
	expect(back?.top).toBe(1200)
})

test('a new visit to a page that saves its scroll starts at the top', () => {
	const saved = new Map([['/browse/mod?q=sodium', 1200]])
	expect(navigationScroll(project, browse, saved, 0)?.top).toBe(0)
	// Back to an offset never saved, such as one from before a reload.
	expect(navigationScroll(project, { ...browse, pop: true }, new Map(), 0)?.top).toBe(0)
})

test('other pages scroll to the top, even on back, and save nothing', () => {
	const settings = page('/skins')
	const next = navigationScroll(project, { ...settings, pop: true }, new Map(), 500)
	expect(next).toEqual({ saved: new Map(), top: 0 })
})

test('a page that handles its own scroll is left alone', () => {
	const home = page('/', { manualScroll: true })
	expect(navigationScroll(browse, home, new Map(), 300)).toEqual({
		saved: new Map([['/browse/mod?q=sodium', 300]]),
		top: null,
	})
})

test('a change of search on the same path does nothing', () => {
	expect(
		navigationScroll(browse, page('/browse/mod?q=iris', { saveScroll: true }), new Map(), 300),
	).toBe(undefined)
})
