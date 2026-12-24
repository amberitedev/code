import { expect, it } from 'vitest'

import { serverLoadersFor } from './ProjectSearch.ts'

it('runs a Bukkit plugin on Paper', () => {
	expect(serverLoadersFor('plugin', ['spigot', 'bukkit'])).toEqual(['paper'])
})

it('runs a data pack on vanilla, whatever else it is published for', () => {
	expect(serverLoadersFor('datapack', ['datapack', 'fabric'])).toEqual(['vanilla'])
})

it('runs a mod on its own loaders', () => {
	expect(serverLoadersFor('mod', ['quilt', 'fabric'])).toEqual(['fabric', 'quilt'])
})
