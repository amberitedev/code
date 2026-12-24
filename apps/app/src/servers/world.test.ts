import { expect, it } from 'vitest'

import { initialWorld, worldProperties } from './world.ts'

it('leaves out what was not set, so the server picks its own', () => {
	expect(worldProperties(initialWorld, true)).toMatchObject({
		gamemode: 'survival',
		hardcore: 'false',
		levelSeed: null,
		generatorSettings: null,
		motd: null,
	})
})

it('writes only what was changed on a server that plays already', () => {
	expect(worldProperties({ difficulty: 'hard' }, false)).toMatchObject({
		difficulty: 'hard',
		gamemode: null,
		hardcore: null,
	})
})

it('writes hardcore as survival with its own key', () => {
	expect(
		worldProperties({ ...initialWorld, gamemode: 'hardcore', difficulty: 'easy' }, true),
	).toMatchObject({ gamemode: 'survival', hardcore: 'true', difficulty: 'hard' })
})

it('writes the generator settings only of a custom generator', () => {
	const typed = { ...initialWorld, generatorCustom: '{"layers":[]}' }
	expect(worldProperties(typed, true).generatorSettings).toBeNull()
	expect(worldProperties({ ...typed, generator: 'custom' }, true).generatorSettings).toBe(
		'{"layers":[]}',
	)
	expect(worldProperties({ ...typed, generator: 'flat' }, true).generatorSettings).toBe('')
	const lines = {
		...typed,
		generator: 'custom',
		generatorCustom: '{\n\t"layers": []\r\n}',
	} as const
	expect(worldProperties(lines, true).generatorSettings).toBe('{ "layers": [] }')
})

it('leaves how the world was made alone on a server that has one', () => {
	expect(worldProperties({ ...initialWorld, seed: 'new' }, false)).toMatchObject({
		gamemode: 'survival',
		levelSeed: null,
		levelType: null,
		generateStructures: null,
		generatorSettings: null,
	})
})
