import type { FileItem } from '../types.ts'

export function toggleFileSelection(
	selectedItems: ReadonlyArray<string>,
	path: string,
): ReadonlyArray<string> {
	return selectedItems.includes(path)
		? selectedItems.filter((item) => item !== path)
		: [...selectedItems, path]
}

export function selectAllFiles(items: ReadonlyArray<FileItem>): ReadonlyArray<string> {
	return items.map((item) => item.path)
}

export function deselectAllFiles(): ReadonlyArray<string> {
	return []
}

export function areAllFilesSelected(
	selectedItems: ReadonlyArray<string>,
	items: ReadonlyArray<FileItem>,
): boolean {
	return items.length > 0 && selectedItems.length === items.length
}

export function areSomeFilesSelected(
	selectedItems: ReadonlyArray<string>,
	items: ReadonlyArray<FileItem>,
): boolean {
	return selectedItems.length > 0 && selectedItems.length < items.length
}

export function toggleSelectAllFiles(
	selectedItems: ReadonlyArray<string>,
	items: ReadonlyArray<FileItem>,
): ReadonlyArray<string> {
	return areAllFilesSelected(selectedItems, items) ? deselectAllFiles() : selectAllFiles(items)
}
