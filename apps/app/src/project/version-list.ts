import type { Version } from '@amberite/contracts/modrinth'
import type { SortMode } from '@amberite/ui/components/base/SortMenu'
import * as Schema from 'effect/Schema'

export const VersionSort = Schema.Struct({
	field: Schema.Literals(['published', 'downloads', 'version']),
	direction: Schema.Literals(['asc', 'desc']),
})
export type VersionSort = typeof VersionSort.Type

export const NEWEST_FIRST: VersionSort = { field: 'published', direction: 'desc' }

const comparators: Record<VersionSort['field'], (a: Version, b: Version) => number> = {
	published: (a, b) => a.datePublished.epochMilliseconds - b.datePublished.epochMilliseconds,
	downloads: (a, b) => a.downloads - b.downloads,
	version: (a, b) =>
		a.versionNumber.localeCompare(b.versionNumber, undefined, {
			numeric: true,
			sensitivity: 'base',
		}),
}

/** Orders versions for `toSorted`, reading the numbers in version numbers: 0.9 comes before 0.10. */
export const compareVersions = ({ field, direction }: SortMode<VersionSort['field']>) => {
	const compare = comparators[field]
	return direction === 'asc' ? compare : (a: Version, b: Version) => compare(b, a)
}

/** Whether a version's name or number has every word of `search`. */
export const versionMatches = (version: Version, search: string) => {
	const text = `${version.versionNumber} ${version.name}`.toLowerCase()
	return search
		.toLowerCase()
		.split(/\s+/)
		.every((word) => text.includes(word))
}
