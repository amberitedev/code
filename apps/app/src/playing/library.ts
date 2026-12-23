import type { ListedInstance } from '@amberite/client-runtime/instanceList'
import type { Instance } from '@amberite/contracts/engine'
import type { InstanceGroups } from '@amberite/contracts/playing'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import * as Schema from 'effect/Schema'

import { lastActive, timePlayed } from './instance.ts'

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
	groupBy: 'group',
	collapsed: [],
	filters: { instanceType: [], gameVersion: [], loader: [], sharing: [], owner: [] },
}

type InstanceType = 'custom' | 'modpack' | 'server' | 'notInstalled'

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

/** What the library sorts, groups and filters an entry by, whatever kind it is. */
const factsOf = (entry: ListedInstance) => {
	switch (entry._tag) {
		case 'Local': {
			const { instance } = entry
			return {
				name: instance.name,
				type: instanceType(instance),
				loader: instance.loader,
				gameVersion: instance.gameVersion,
				shared: instance.sharedInstance !== null,
				mine: instance.sharedInstance?.role !== 'member',
				lastActive: lastActive(instance),
				timePlayed: timePlayed(instance),
				created: instance.created.epochMilliseconds,
				modified: instance.modified.epochMilliseconds,
			}
		}
		case 'Server': {
			const { server } = entry
			const created = server.createdAt.epochMilliseconds
			return {
				name: server.name,
				type: 'server' as const,
				loader: server.gameVersion === null ? '' : (server.loader ?? 'vanilla'),
				gameVersion: server.gameVersion ?? '',
				shared: server.sharedInstanceId !== null,
				mine: true,
				lastActive: server.runningSince?.epochMilliseconds ?? created,
				timePlayed: 0,
				created,
				modified: created,
			}
		}
		case 'Share': {
			const { share } = entry
			return {
				name: share.name,
				type: 'notInstalled' as const,
				loader: share.loader,
				gameVersion: share.gameVersion,
				shared: true,
				mine: share.owned,
				// This machine has no dates for it, so it comes after what is installed.
				lastActive: 0,
				timePlayed: 0,
				created: 0,
				modified: 0,
			}
		}
	}
}
type Facts = ReturnType<typeof factsOf>

/**
 * A group's `name` is shown as is, except for `instanceType` groups, whose name is the type. Grouped
 * by the user's groups, `id` is the group's own.
 */
export type LibraryGroup = {
	readonly id: string
	readonly name: string
	readonly entries: ReadonlyArray<ListedInstance>
}

/** The `group` grouping's group for entries in none of the user's groups. */
export const UNGROUPED = 'group:none'

const mostFirst =
	(field: 'lastActive' | 'timePlayed' | 'created' | 'modified') => (a: Facts, b: Facts) =>
		b[field] - a[field]

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const sorts: Record<LibrarySort, (a: Facts, b: Facts) => number> = {
	name: (a, b) => numeric(a.name, b.name),
	lastPlayed: mostFirst('lastActive'),
	hoursPlayed: mostFirst('timePlayed'),
	created: mostFirst('created'),
	modified: mostFirst('modified'),
	loader: (a, b) => formatLoaderLabel(a.loader).localeCompare(formatLoaderLabel(b.loader)),
	gameVersion: (a, b) => numeric(a.gameVersion, b.gameVersion),
}

const filterValueOf: Record<LibraryFilter, (facts: Facts) => string> = {
	instanceType: (facts) => facts.type,
	gameVersion: (facts) => facts.gameVersion,
	loader: (facts) => facts.loader,
	sharing: (facts) => (facts.shared ? 'shared' : 'notShared'),
	owner: (facts) => (facts.mine ? 'me' : 'others'),
}

/** The values the entries have for `filter`, each once. */
export const filterValues = (entries: ReadonlyArray<ListedInstance>, filter: LibraryFilter) => [
	...new Set(entries.map((entry) => filterValueOf[filter](factsOf(entry)))),
]

/** Whether the search or a filter narrows the library. */
export const isNarrowed = (search: string, filters: LibraryDisplay['filters']) =>
	search.trim() !== '' || Object.values(filters).some((values) => values.length > 0)

const loaderPriority: Record<string, number> = { fabric: 0, forge: 1, neoforge: 2 }

const groupOf: Record<Exclude<LibraryGroupBy, 'group'>, (facts: Facts) => string> = {
	instanceType: (facts) => facts.type,
	loader: (facts) => formatLoaderLabel(facts.loader),
	gameVersion: (facts) => facts.gameVersion,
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

/** The entries that can show: not hidden, and not locked. */
export const visibleEntries = (
	entries: ReadonlyArray<ListedInstance>,
	hidden: ReadonlySet<string>,
): ReadonlyArray<ListedInstance> =>
	entries.filter(
		(entry) => !hidden.has(entry.id) && !(entry._tag === 'Local' && entry.instance.launchBlocked),
	)

/**
 * The `visibleEntries` that match `search` and the filters, sorted and grouped as `display` says.
 * By group, an entry shows in each of its groups, the ungrouped come last, and every group shows
 * unless the search or a filter narrows the library.
 */
export const libraryGroups = (
	entries: ReadonlyArray<ListedInstance>,
	search: string,
	display: Pick<LibraryDisplay, 'sortBy' | 'groupBy' | 'filters'>,
	groups: InstanceGroups,
): ReadonlyArray<LibraryGroup> => {
	const query = search.trim().toLowerCase()
	const filters = LibraryFilter.literals.filter((filter) => display.filters[filter].length > 0)
	const shown = entries
		.map((entry) => ({ entry, facts: factsOf(entry) }))
		.filter(
			({ facts }) =>
				facts.name.toLowerCase().includes(query) &&
				filters.every((filter) => display.filters[filter].includes(filterValueOf[filter](facts))),
		)
		.toSorted((a, b) => sorts[display.sortBy](a.facts, b.facts))
	const { groupBy } = display
	if (groupBy === 'group') {
		const narrowed = isNarrowed(search, display.filters)
		const groupsOf = (id: string) => groups.memberships[id] ?? []
		const members = (keep: (groupIds: ReadonlyArray<string>) => boolean) =>
			shown.filter(({ entry }) => keep(groupsOf(entry.id))).map(({ entry }) => entry)
		const ungrouped = members((ids) => ids.length === 0)
		return [
			...groups.groups
				.map(({ id, name }) => ({ id, name, entries: members((ids) => ids.includes(id)) }))
				.filter((group) => !narrowed || group.entries.length > 0),
			...(ungrouped.length === 0 ? [] : [{ id: UNGROUPED, name: '', entries: ungrouped }]),
		]
	}
	return Array.from(
		Map.groupBy(shown, ({ facts }) => groupOf[groupBy](facts)),
		([name, members]) => ({
			id: `${groupBy}:${name}`,
			name,
			entries: members.map(({ entry }) => entry),
		}),
	).sort((a, b) => groupOrder[groupBy](a.name, b.name))
}
