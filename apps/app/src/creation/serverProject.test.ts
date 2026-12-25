import type { Version } from '@amberite/contracts/modrinth'
import * as DateTime from 'effect/DateTime'
import { expect, it } from 'vitest'

import { serverLoadersFor, serverVersionOf } from './serverProject.ts'

it('runs a Bukkit plugin on Paper', () => {
	expect(serverLoadersFor('plugin', ['spigot', 'bukkit'])).toEqual(['paper'])
})

it('runs a data pack on vanilla, whatever else it is published for', () => {
	expect(serverLoadersFor('datapack', ['datapack', 'fabric'])).toEqual(['vanilla'])
})

it('runs a mod on its own loaders', () => {
	expect(serverLoadersFor('mod', ['quilt', 'fabric'])).toEqual(['fabric', 'quilt'])
})

it('sets a server up with the newest version that runs on one', () => {
	const version = (id: string, day: number, loaders: Array<string>): Version => ({
		id,
		projectId: 'mod',
		authorId: 'someone',
		name: id,
		versionNumber: id,
		versionType: 'release',
		status: 'listed',
		featured: false,
		datePublished: DateTime.makeUnsafe(Date.UTC(2026, 0, day)),
		downloads: 0,
		loaders,
		gameVersions: ['1.21.1'],
		dependencies: [],
		files: [],
	})
	const versions = [
		version('old', 1, ['fabric']),
		version('newest-for-servers', 2, ['fabric']),
		version('players-only', 3, ['fabric']),
		version('no-server-loader', 4, ['liteloader']),
	]
	const extras = [{ id: 'players-only', minecraftMod: { environment: 'client_only' as const } }]
	expect(serverVersionOf('mod', versions, extras, 'alpha')?.id).toBe('newest-for-servers')
})
