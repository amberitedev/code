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

export const LibraryFilter = Schema.Literals([
	'instanceType',
	'gameVersion',
	'loader',
	'sharing',
	'owner',
])
export type LibraryFilter = typeof LibraryFilter.Type

/** How the library lays out its instances, kept between visits. */
export const LibraryDisplay = Schema.Struct({
	sortBy: LibrarySort,
	groupBy: LibraryGroupBy,
	collapsed: Schema.Array(Schema.String),
	/** The values each filter keeps, none keeping every instance. */
	filters: Schema.Record(LibraryFilter, Schema.Array(Schema.String)),
})
export type LibraryDisplay = typeof LibraryDisplay.Type

export const defaultLibraryDisplay: LibraryDisplay = {
	sortBy: 'lastPlayed',
	groupBy: 'none',
	collapsed: [],
	filters: { instanceType: [], gameVersion: [], loader: [], sharing: [], owner: [] },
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

/** The value of an instance each filter picks from. */
export const filterValue: Record<LibraryFilter, (instance: Instance) => string> = {
	instanceType,
	gameVersion: (instance) => instance.gameVersion,
	loader: (instance) => instance.loader,
	sharing: (instance) => (instance.sharedInstance === null ? 'notShared' : 'shared'),
	owner: (instance) => (instance.sharedInstance?.role === 'member' ? 'others' : 'me'),
}

/** Whether the search or a filter narrows the library. */
export const isNarrowed = (search: string, filters: LibraryDisplay['filters']) =>
	search.trim() !== '' || Object.values(filters).some((values) => values.length > 0)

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
 * The instances the library shows, matching `search` and the filters, sorted and grouped as
 * `display` says, without hidden or locked ones. By group, an instance shows in each of its groups,
 * the ungrouped come last, and every group shows unless the search or a filter narrows the library.
 */
export const libraryGroups = (
	instances: ReadonlyArray<Instance>,
	hidden: ReadonlySet<string>,
	search: string,
	display: Pick<LibraryDisplay, 'sortBy' | 'groupBy' | 'filters'>,
	groups: InstanceGroups,
): ReadonlyArray<LibraryGroup> => {
	const query = search.trim().toLowerCase()
	const filters = LibraryFilter.literals.filter((filter) => display.filters[filter].length > 0)
	const shown = instances
		.filter(
			(instance) =>
				!instance.launchBlocked &&
				!hidden.has(instance.id) &&
				instance.name.toLowerCase().includes(query) &&
				filters.every((filter) => display.filters[filter].includes(filterValue[filter](instance))),
		)
		.toSorted(sorts[display.sortBy])
	const { groupBy } = display
	if (groupBy === 'group') {
		const narrowed = isNarrowed(search, display.filters)
		const inGroup = (id: string) =>
			shown.filter((instance) => groups.memberships[instance.id]?.includes(id))
		const ungrouped = shown.filter(
			(instance) => (groups.memberships[instance.id]?.length ?? 0) === 0,
		)
		return [
			...groups.groups
				.map((group) => ({ id: group.id, name: group.name, instances: inGroup(group.id) }))
				.filter((group) => !narrowed || group.instances.length > 0),
			...(ungrouped.length === 0 ? [] : [{ id: UNGROUPED, name: '', instances: ungrouped }]),
		]
	}
	return Array.from(Map.groupBy(shown, groupOf[groupBy]), ([name, members]) => ({
		id: `${groupBy}:${name}`,
		name,
		instances: members,
	})).sort((a, b) => groupOrder[groupBy](a.name, b.name))
}
