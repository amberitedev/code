import type { Skin } from '@amberite/contracts/skins'
import { expect, it } from '@effect/vitest'

import { skinSections } from './skins.ts'

const skin = (name: string | null, overrides: Partial<Skin> = {}): Skin => ({
	textureKey: name ?? 'unnamed',
	name,
	section: null,
	variant: 'CLASSIC',
	capeId: null,
	texture: 'https://textures.minecraft.net/texture/0',
	source: 'default',
	isEquipped: false,
	...overrides,
})

const skins = [
	skin('Creaking', { section: 'The Garden Awakens' }),
	skin('Kai'),
	skin('Kai', { variant: 'SLIM' }),
	skin('Alex', { variant: 'SLIM' }),
	skin('Alex'),
	skin('Steve', { variant: 'SLIM' }),
	skin('Steve'),
	skin('Donor', { section: 'Modrinth Pride' }),
	skin(null, { source: 'custom' }),
]

it.for<[search: string, sections: ReadonlyArray<[string, ReadonlyArray<string | null>]>]>([
	// Each default shows once, with its own arms.
	[
		'',
		[
			['saved-skins', [null]],
			['Default skins', ['Steve', 'Alex', 'Kai']],
			['The Garden Awakens', ['Creaking']],
		],
	],
	[' ALEX ', [['Default skins', ['Alex']]]],
	// A section's title keeps all of it, unnamed skins included.
	['garden', [['The Garden Awakens', ['Creaking']]]],
	['saved', [['saved-skins', [null]]]],
	['nothing like it', []],
])('lists the sections for the search "%s"', ([search, sections]) => {
	const shown = skinSections(skins, search, (key) => key)
	expect(shown.map(({ key, skins }) => [key, skins.map(({ name }) => name)])).toEqual(sections)
	expect(
		shown.flatMap(({ skins }) => skins).filter(({ name }) => name === 'Alex'),
	).not.toContainEqual(skin('Alex'))
})
