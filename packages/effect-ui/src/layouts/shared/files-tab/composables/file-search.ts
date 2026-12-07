import type { FileItem } from '../types.ts'

export function filterFilesBySearch(
	items: ReadonlyArray<FileItem>,
	searchQuery: string,
): FileItem[] {
	if (!searchQuery) return [...items]

	const query = searchQuery.toLowerCase()
	return items.filter((item) => item.name.toLowerCase().includes(query))
}
