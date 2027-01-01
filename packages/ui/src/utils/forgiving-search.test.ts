import { expect, it } from 'vitest'

import { forgivingSearch } from './forgiving-search.ts'

const entries = [
	{ title: 'Memory allocation', keywords: ['RAM'], place: 'Launch', description: 'Maximum memory' },
	{ title: 'Java arguments', keywords: ['JVM'], place: 'Launch', description: 'Passed to Java' },
	{ title: 'Width', place: 'Launch', description: 'The width of the game window' },
	{ title: 'System window frame', place: 'Appearance', description: 'Title bar and controls' },
	{ title: '語言設定', place: 'Appearance' },
]
const titles = (query: string) => forgivingSearch(entries, query).map(({ title }) => title)

it.each([
	['the start of a word', 'mem', ['Memory allocation']],
	['another name', 'ram', ['Memory allocation']],
	['a typo', 'memroy', ['Memory allocation']], // typos:ignore
	['a typo in an unfinished word', 'argumant', ['Java arguments']], // typos:ignore
	['a title before a description', 'window', ['System window frame', 'Width']],
	['every word, in any order', 'arg java', ['Java arguments']],
	['a page', 'appear', ['System window frame', '語言設定']],
	['part of a title without spaces', '設定', ['語言設定']],
])('finds %s', (_, query, found) => expect(titles(query)).toEqual(found))

it.each([
	['a short word one letter off', 'rum'],
	['a typo that only a description has', 'maxinum'], // typos:ignore
	['a word that matches nothing beside one that does', 'java banana'],
	['only spaces', '  '],
])('leaves out %s', (_, query) => expect(titles(query)).toEqual([]))
