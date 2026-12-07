import Fuse from 'fuse.js'

export interface ContentSearchOptions {
	readonly threshold?: number
	readonly distance?: number
}

/**
 * Fuzzy search over a list of content items, reusing the Fuse index while `items` is unchanged.
 * Route query persistence (`queryParam`) belongs in the page's route search schema via `Router.patchSearch`.
 */
export function createContentSearch<T>(
	keys: ReadonlyArray<string>,
	options?: ContentSearchOptions,
) {
	const fuse = new Fuse<T>([], {
		keys: [...keys],
		threshold: options?.threshold ?? 0.4,
		distance: options?.distance ?? 100,
	})
	let indexed: ReadonlyArray<T> | undefined

	return (items: ReadonlyArray<T>, query: string): T[] => {
		const trimmed = query.trim()
		if (!trimmed) return [...items]
		if (indexed !== items) {
			fuse.setCollection(items)
			indexed = items
		}
		return fuse.search(trimmed).map(({ item }) => item)
	}
}

export function searchContent<T>(
	items: ReadonlyArray<T>,
	keys: ReadonlyArray<string>,
	query: string,
	options?: ContentSearchOptions,
): T[] {
	const trimmed = query.trim()
	if (!trimmed) return [...items]
	const fuse = new Fuse(items, {
		keys: [...keys],
		threshold: options?.threshold ?? 0.4,
		distance: options?.distance ?? 100,
	})
	return fuse.search(trimmed).map(({ item }) => item)
}
