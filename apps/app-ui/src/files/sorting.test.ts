import { describe, expect, it } from 'vite-plus/test'

import type { InstanceFileItem } from '@amberite/contracts/engine'

import {
	handleFileSort,
	initialFileSortState,
	setFileViewFilter,
	sortFileItems,
} from './sorting.ts'

const file = (name: string, modified: number, created: number, size: number) =>
	({
		name,
		type: 'file',
		path: `/${name}`,
		modified,
		created,
		size,
		count: null,
		readOnly: false,
	}) as const
const folder = (name: string, modified: number, created: number, count: number) =>
	({
		name,
		type: 'directory',
		path: `/${name}`,
		modified,
		created,
		size: null,
		count,
		readOnly: false,
	}) as const

const items: ReadonlyArray<InstanceFileItem> = [
	file('zeta.txt', 100, 50, 10),
	folder('mods', 300, 10, 5),
	file('alpha.txt', 200, 80, 500),
	folder('config', 150, 90, 2),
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
