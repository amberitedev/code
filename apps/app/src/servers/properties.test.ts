import { expect, test } from 'vitest'

import {
	gamemodeOf,
	gamemodeProperties,
	knownProperties,
	matchesProperty,
	propertiesPatch,
	savedProperties,
} from './properties.ts'

const saved = savedProperties({
	known: knownProperties({ gamemode: 'survival', hardcore: 'false', maxPlayers: '20' }),
	custom: { 'enable-query': 'false' },
})

test('a save writes only what differs from the file, custom keys apart', () => {
	expect(
		propertiesPatch(saved, { maxPlayers: '20', motd: 'Hi', 'enable-query': 'true' }),
	).toStrictEqual({ known: knownProperties({ motd: 'Hi' }), custom: { 'enable-query': 'true' } })
	expect(propertiesPatch(saved, { maxPlayers: '20' })).toBeNull()
})

test('hardcore is written as survival on hard, and leaving it turns the key off', () => {
	const hardcore = gamemodeProperties('hardcore')
	expect(hardcore).toStrictEqual({ gamemode: 'survival', hardcore: 'true', difficulty: 'hard' })
	expect(gamemodeOf({ ...saved, ...hardcore })).toBe('hardcore')
	expect(gamemodeOf({ ...saved, ...hardcore, ...gamemodeProperties('creative') })).toBe('creative')
})

test('a search finds a property by the name the file, the wiki or the page gives it', () => {
	for (const search of ['max-players', 'max players', 'max_players', '20'])
		expect(matchesProperty(search, 'maxPlayers', '20')).toBe(true)
	expect(matchesProperty('motd', 'maxPlayers', '20')).toBe(false)
})
