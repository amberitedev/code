import { expect, test } from 'vite-plus/test'

import { createContentSearch } from './content-search.ts'

test('returns all items for empty query and fuzzy matches across keys', () => {
	const items = [
		{ name: 'Sodium', slug: 'sodium' },
		{ name: 'Lithium', slug: 'lithium' },
		{ name: 'Iris Shaders', slug: 'iris' },
	]
	const search = createContentSearch<(typeof items)[number]>(['name', 'slug'])

	expect(search(items, '   ')).toEqual(items)
	expect(search(items, 'sodim').map((item) => item.slug)).toEqual(['sodium'])

	const updated = [...items, { name: 'Fabric API', slug: 'fabric-api' }]
	expect(search(updated, 'fabric').map((item) => item.slug)).toEqual(['fabric-api'])
})
