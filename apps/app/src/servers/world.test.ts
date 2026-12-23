import { expect, it } from 'vitest'

import { initialWorld, worldProperties } from './world.ts'

it('leaves out what was not set, so the server picks its own', () => {
	expect(worldProperties(initialWorld)).toMatchObject({
		gamemode: 'survival',
		hardcore: 'false',
		levelSeed: null,
		generatorSettings: null,
		motd: null,
	})
})

it('writes hardcore as survival with its own key', () => {
	expect(
		worldProperties({ ...initialWorld, gamemode: 'hardcore', difficulty: 'easy' }),
	).toMatchObject({ gamemode: 'survival', hardcore: 'true', difficulty: 'hard' })
})

it('writes the generator settings only of a custom generator', () => {
	const typed = { ...initialWorld, generatorCustom: '{"layers":[]}' }
	expect(worldProperties(typed).generatorSettings).toBeNull()
	expect(worldProperties({ ...typed, generator: 'custom' }).generatorSettings).toBe('{"layers":[]}')
	expect(worldProperties({ ...typed, generator: 'flat' }).generatorSettings).toBe('')
})
