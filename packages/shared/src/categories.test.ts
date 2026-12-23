import { describe, expect, it } from 'vite-plus/test'

import { sortedCategories } from './categories.ts'

const names = (categories: ReadonlyArray<{ readonly name: string; readonly header: string }>) =>
	sortedCategories(categories, (name) => name).map((c) => `${c.header}/${c.name}`)

describe('sortedCategories', () => {
	it('orders performance impact from Potato to High, not by label', () => {
		const impact = ['high', 'low', 'medium', 'potato'].map((name) => ({
			name,
			header: 'performance impact',
		}))
		expect(names([...impact, { name: 'atmosphere', header: 'features' }])).toEqual([
			'features/atmosphere',
			'performance impact/potato',
			'performance impact/low',
			'performance impact/medium',
			'performance impact/high',
		])
	})

	it('keeps server headers in their own order and Pokémon first', () => {
		expect(
			names([
				{ name: 'survival', header: 'minecraft_server_gameplay' },
				{ name: 'pokemon', header: 'minecraft_server_gameplay' },
				{ name: 'voice', header: 'minecraft_server_features' },
			]),
		).toEqual([
			'minecraft_server_features/voice',
			'minecraft_server_gameplay/pokemon',
			'minecraft_server_gameplay/survival',
		])
	})
})
