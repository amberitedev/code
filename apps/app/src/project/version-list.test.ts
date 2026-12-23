import type { Version } from '@amberite/contracts/modrinth'
import { expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'

import { compareVersions, NEWEST_FIRST, versionMatches, type VersionSort } from './version-list.ts'

const version = (versionNumber: string, day: number, downloads: number): Version => ({
	id: versionNumber,
	projectId: 'sodium',
	authorId: 'a',
	name: `Sodium ${versionNumber} for Fabric`,
	versionNumber,
	versionType: 'release',
	status: 'listed',
	featured: false,
	datePublished: DateTime.makeUnsafe(day * 86_400_000),
	downloads,
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	dependencies: [],
	files: [],
})

// 0.9.1 is a backport, published after 0.10.0.
const versions = [version('0.10.0', 2, 5), version('0.9.1', 3, 1), version('0.9.0', 1, 9)]

const order = (sort: VersionSort) =>
	versions.toSorted(compareVersions(sort)).map((each) => each.versionNumber)

it('versions sort by date, downloads or number, either way', () => {
	expect(order(NEWEST_FIRST)).toEqual(['0.9.1', '0.10.0', '0.9.0'])
	expect(order({ field: 'published', direction: 'asc' })).toEqual(['0.9.0', '0.10.0', '0.9.1'])
	expect(order({ field: 'downloads', direction: 'desc' })).toEqual(['0.9.0', '0.10.0', '0.9.1'])
	expect(order({ field: 'version', direction: 'asc' })).toEqual(['0.9.0', '0.9.1', '0.10.0'])
})

it('a search finds words from the name and the number together', () => {
	const found = (search: string) =>
		versions.filter((each) => versionMatches(each, search)).map((each) => each.versionNumber)
	expect(found(' FABRIC 0.9 ')).toEqual(['0.9.1', '0.9.0'])
	expect(found('forge')).toEqual([])
	expect(found('')).toHaveLength(3)
})
