import { describe, expect, it } from 'vite-plus/test'

import type { FileItem } from '../types.ts'
import {
	handleFileSort,
	initialFileSortState,
	resetFileSort,
	setFileViewFilter,
	sortFileItems,
} from './file-sorting.ts'

const items: FileItem[] = [
	{ name: 'zeta.txt', type: 'file', path: '/zeta.txt', modified: 100, created: 50, size: 10 },
	{ name: 'mods', type: 'directory', path: '/mods', modified: 300, created: 10, count: 5 },
	{ name: 'alpha.txt', type: 'file', path: '/alpha.txt', modified: 200, created: 80, size: 500 },
	{ name: 'config', type: 'directory', path: '/config', modified: 150, created: 90, count: 2 },
]

describe('file-sorting', () => {
	it('keeps directories first in all view and sorts alphabetically by default', () => {
		expect(sortFileItems(items, initialFileSortState).map((i) => i.name)).toEqual([
			'config',
			'mods',
			'alpha.txt',
			'zeta.txt',
		])
	})

	it('toggles direction when clicking the same field and resets when switching fields', () => {
		const descName = handleFileSort(initialFileSortState, 'name')
		expect(descName).toEqual({ sortField: 'name', sortDesc: true, viewFilter: 'all' })
		expect(sortFileItems(items, descName).map((i) => i.name)).toEqual([
			'mods',
			'config',
			'zeta.txt',
			'alpha.txt',
		])

		const sizeAsc = handleFileSort(descName, 'size')
		expect(sizeAsc).toEqual({ sortField: 'size', sortDesc: false, viewFilter: 'all' })
		// Default (sortDesc: false) sorts size descending (largest first), matching the original.
		expect(sortFileItems(items, sizeAsc).map((i) => i.name)).toEqual([
			'mods',
			'config',
			'alpha.txt',
			'zeta.txt',
		])

		expect(resetFileSort()).toEqual(initialFileSortState)
	})

	it('filters to filesOnly and foldersOnly', () => {
		expect(
			sortFileItems(items, setFileViewFilter(initialFileSortState, 'filesOnly')).map((i) => i.name),
		).toEqual(['alpha.txt', 'zeta.txt'])
		expect(
			sortFileItems(items, setFileViewFilter(initialFileSortState, 'foldersOnly')).map(
				(i) => i.name,
			),
		).toEqual(['config', 'mods'])
	})
})
