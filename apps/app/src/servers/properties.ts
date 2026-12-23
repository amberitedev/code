import { KnownProperties, type Properties } from '@amberite/contracts/core'
import * as Struct from 'effect/Struct'

export type PropertyKey = keyof KnownProperties

/** Changed values: the Core's name for a key it knows, or the file's name for another. */
export type PropertyChanges = Readonly<Record<string, string>>

const isKnown = (key: string): key is PropertyKey => key in KnownProperties.fields

const unchanged = Object.fromEntries(
	Struct.keys(KnownProperties.fields).map((key) => [key, null]),
) as { readonly [K in PropertyKey]: null }

/** A change of only these known properties, as `SetProperties` takes it: null keeps the file's. */
export const knownProperties = (changes: Partial<KnownProperties>): KnownProperties => ({
	...unchanged,
	...changes,
})

/** Every property the file has, by the key a change names it with. */
export const savedProperties = ({ known, custom }: Properties): PropertyChanges => ({
	...custom,
	...Object.fromEntries(
		Object.entries(known).flatMap(([key, value]) => (value === null ? [] : [[key, value]])),
	),
})

/** What differs from the file, for `SetProperties`, or null when nothing does. */
export const propertiesPatch = (saved: PropertyChanges, changes: PropertyChanges) => {
	const changed = Object.entries(changes).filter(([key, value]) => saved[key] !== value)
	return changed.length === 0
		? null
		: {
				known: knownProperties(Object.fromEntries(changed.filter(([key]) => isKnown(key)))),
				custom: Object.fromEntries(changed.filter(([key]) => !isKnown(key))),
			}
}

export const GAMEMODES = ['survival', 'creative', 'hardcore'] as const
export type Gamemode = (typeof GAMEMODES)[number]

export const gamemodeOf = (properties: PropertyChanges): Gamemode =>
	properties['hardcore'] === 'true'
		? 'hardcore'
		: properties['gamemode'] === 'creative'
			? 'creative'
			: 'survival'

/** Hardcore is survival with a file key of its own, always on hard. */
export const gamemodeProperties = (gamemode: Gamemode) =>
	gamemode === 'hardcore'
		? { gamemode: 'survival', hardcore: 'true', difficulty: 'hard' }
		: { gamemode, hardcore: 'false' }

/** "Max Tick Time" for `maxTickTime`. */
export const propertyName = (key: PropertyKey) =>
	`${key.charAt(0).toUpperCase()}${key.slice(1).replace(/([A-Z])/g, ' $1')}`

/** Whether a search finds the property, by its name in the file or as shown, or by its value. */
export const matchesProperty = (search: string, key: string, value: string) => {
	const plain = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '')
	const query = plain(search)
	return query === '' || plain(key).includes(query) || plain(value).includes(query)
}
