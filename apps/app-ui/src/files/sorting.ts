import type { InstanceFileItem } from '@amberite/contracts/engine'
import * as Schema from 'effect/Schema'

export const FileSortField = Schema.Literals(['name', 'size', 'created', 'modified'])
export type FileSortField = typeof FileSortField.Type
export const FileViewFilter = Schema.Literals(['all', 'filesOnly', 'foldersOnly'])
export type FileViewFilter = typeof FileViewFilter.Type

/** How a folder's entries are ordered and which kinds show. Folders come first in `all`. */
export const FileSortState = Schema.Struct({
	sortField: FileSortField,
	sortDesc: Schema.Boolean,
	viewFilter: FileViewFilter,
})
export type FileSortState = typeof FileSortState.Type

export const initialFileSortState: FileSortState = {
	sortField: 'name',
	sortDesc: false,
	viewFilter: 'all',
}

export function handleFileSort(state: FileSortState, field: FileSortField): FileSortState {
	if (state.sortField === field) {
		return { ...state, sortDesc: !state.sortDesc }
	}
	return { ...state, sortField: field, sortDesc: false }
}

export function setFileViewFilter(state: FileSortState, viewFilter: FileViewFilter): FileSortState {
	return { ...state, viewFilter }
}

export function sortFileItems(
	items: ReadonlyArray<InstanceFileItem>,
	state: FileSortState,
): InstanceFileItem[] {
	let result = [...items]

	switch (state.viewFilter) {
		case 'filesOnly':
			result = result.filter((item) => item.type !== 'directory')
			break
		case 'foldersOnly':
			result = result.filter((item) => item.type === 'directory')
			break
	}

	result.sort((a, b) => {
		if (state.viewFilter === 'all') {
			if (a.type === 'directory' && b.type !== 'directory') return -1
			if (a.type !== 'directory' && b.type === 'directory') return 1
		}

		switch (state.sortField) {
			case 'modified':
				return state.sortDesc ? a.modified - b.modified : b.modified - a.modified
			case 'created':
				return state.sortDesc ? a.created - b.created : b.created - a.created
			case 'size': {
				const aValue = (a.type === 'directory' ? a.count : a.size) ?? 0
				const bValue = (b.type === 'directory' ? b.count : b.size) ?? 0
				return state.sortDesc ? aValue - bValue : bValue - aValue
			}
			default:
				return state.sortDesc ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name)
		}
	})

	return result
}
