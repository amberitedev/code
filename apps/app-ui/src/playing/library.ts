import type { Instance } from '@amberite/contracts/engine'
import type { InstanceGroups } from '@amberite/contracts/playing'
import { formatLoaderLabel } from '@amberite/effect-ui/utils/loaders'
import * as Schema from 'effect/Schema'

import { byRecentlyPlayed, timePlayed } from './instance.ts'

export const LibrarySort = Schema.Literals([
	'name',
	'lastPlayed',
	'hoursPlayed',
	'created',
	'modified',
	'loader',
	'gameVersion',
])
export type LibrarySort = typeof LibrarySort.Type

export const LibraryGroupBy = Schema.Literals([
	'group',
	'instanceType',
	'loader',
	'gameVersion',
	'none',
])
export type LibraryGroupBy = typeof LibraryGroupBy.Type

/** How the library lays out its instances, kept between visits. */
export const LibraryDisplay = Schema.Struct({
	sortBy: LibrarySort,
	groupBy: LibraryGroupBy,
	collapsed: Schema.Array(Schema.String),
})
export type LibraryDisplay = typeof LibraryDisplay.Type

export const defaultLibraryDisplay: LibraryDisplay = {
	sortBy: 'lastPlayed',
	groupBy: 'none',
	collapsed: [],
}

type InstanceType = 'custom' | 'modpack' | 'server'

const instanceType = ({ link }: Pick<Instance, 'link'>): InstanceType => {
	if (link === null) return 'custom'
	switch (link._tag) {
		case 'ServerProject':
		case 'ServerProjectModpack':
		case 'ModrinthHosting':
			return 'server'
		default:
			return 'modpack'
	}
}

/**
 * A group's `name` is shown as is, except for `instanceType` groups, whose name is the type. Grouped
 * by the user's groups, `id` is the group's own.
 */
export type LibraryGroup = {
	readonly id: string
	readonly name: string
	readonly instances: ReadonlyArray<Instance>
}

/** The `group` grouping's group for instances in none of the user's groups. */
export const UNGROUPED = 'group:none'

const newestFirst = (field: 'created' | 'modified') => (a: Instance, b: Instance) =>
	b[field].epochMilliseconds - a[field].epochMilliseconds

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const sorts: Record<LibrarySort, (a: Instance, b: Instance) => number> = {
	name: (a, b) => numeric(a.name, b.name),
	lastPlayed: byRecentlyPlayed,
	hoursPlayed: (a, b) => timePlayed(b) - timePlayed(a),
	created: newestFirst('created'),
	modified: newestFirst('modified'),
	loader: (a, b) => formatLoaderLabel(a.loader).localeCompare(formatLoaderLabel(b.loader)),
	gameVersion: (a, b) => numeric(a.gameVersion, b.gameVersion),
}

const loaderPriority: Record<string, number> = { fabric: 0, forge: 1, neoforge: 2 }

const groupOf: Record<Exclude<LibraryGroupBy, 'group'>, (instance: Instance) => string> = {
	instanceType,
	loader: (instance) => formatLoaderLabel(instance.loader),
	gameVersion: (instance) => instance.gameVersion,
	none: () => '',
}

const groupOrder: Record<Exclude<LibraryGroupBy, 'group'>, (a: string, b: string) => number> = {
	instanceType: (a, b) => a.localeCompare(b),
	loader: (a, b) =>
		(loaderPriority[a.toLowerCase()] ?? Number.MAX_SAFE_INTEGER) -
			(loaderPriority[b.toLowerCase()] ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b),
	gameVersion: (a, b) => numeric(b, a),
	none: () => 0,
}

/**
 * The instances the library shows, matching `search` by name, sorted and grouped as `display`
 * says. Locked instances are left out, and so are hidden ones, unless `showHidden` lists only
 * them. Grouped by the user's groups, an instance shows
 * in each of its groups, and every group shows, empty or not, with the ungrouped instances, if
 * any, last.
 */
export const libraryGroups = (
	instances: ReadonlyArray<Instance>,
	hidden: ReadonlySet<string>,
	search: string,
	display: Pick<LibraryDisplay, 'sortBy' | 'groupBy'>,
	groups: InstanceGroups,
	showHidden = false,
): ReadonlyArray<LibraryGroup> => {
	const query = search.trim().toLowerCase()
	const shown = instances
		.filter(
			(instance) =>
				!instance.launchBlocked &&
				hidden.has(instance.id) === showHidden &&
				instance.name.toLowerCase().includes(query),
		)
		.toSorted(sorts[display.sortBy])
	const { groupBy } = display
	if (groupBy === 'group') {
		const inGroup = (id: string) =>
			shown.filter((instance) => groups.memberships[instance.id]?.includes(id))
		const ungrouped = shown.filter(
			(instance) => (groups.memberships[instance.id]?.length ?? 0) === 0,
		)
		return [
			...groups.groups.map((group) => ({
				id: group.id,
				name: group.name,
				instances: inGroup(group.id),
			})),
			...(ungrouped.length === 0 ? [] : [{ id: UNGROUPED, name: '', instances: ungrouped }]),
		]
	}
	return Array.from(Map.groupBy(shown, groupOf[groupBy]), ([name, members]) => ({
		id: `${groupBy}:${name}`,
		name,
		instances: members,
	})).sort((a, b) => groupOrder[groupBy](a.name, b.name))
}
