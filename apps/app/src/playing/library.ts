import type { ListedInstance } from '@amberite/client-runtime/instanceList'
import type { Instance, WorkflowRun } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID, type InstanceGroups } from '@amberite/contracts/playing'
import type { SortKind } from '@amberite/ui/components/base/SortMenu'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import * as Schema from 'effect/Schema'

import { lastActive, timePlayed } from './instance.ts'

/** What is installed, on this computer or a Core, and the shares this computer can install. */
export const LibraryTab = Schema.Literals(['installed', 'cloud'])
export type LibraryTab = typeof LibraryTab.Type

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

/** How one tab lays out its entries. */
export const LibraryDisplay = Schema.Struct({
	sort: Schema.Struct({ field: LibrarySort, direction: Schema.Literals(['asc', 'desc']) }),
	groupBy: LibraryGroupBy,
	collapsed: Schema.Array(Schema.String),
	/** How many of the user's groups come before the ungrouped instances. Last unless set. */
	ungroupedAt: Schema.optional(Schema.Number),
})
export type LibraryDisplay = typeof LibraryDisplay.Type

/** The values each filter keeps, none keeping every entry. */
export const LibraryFilters = Schema.Record(LibraryFilter, Schema.Array(Schema.String))
export type LibraryFilters = typeof LibraryFilters.Type

/** What the library shows and how. The tabs share the search and the filters. */
export const LibraryView = Schema.Struct({
	tab: LibraryTab,
	search: Schema.String,
	filters: LibraryFilters,
	displays: Schema.Struct({ installed: LibraryDisplay, cloud: LibraryDisplay }),
	/** How many cards Jump in shows. All of them unless set. */
	jumpCount: Schema.optional(Schema.Number),
})
export type LibraryView = typeof LibraryView.Type

export const defaultLibraryView: LibraryView = {
	tab: 'installed',
	search: '',
	filters: { instanceType: [], gameVersion: [], loader: [], sharing: [], owner: [] },
	displays: {
		installed: {
			sort: { field: 'lastPlayed', direction: 'desc' },
			groupBy: 'group',
			collapsed: [],
		},
		cloud: { sort: { field: 'name', direction: 'asc' }, groupBy: 'none', collapsed: [] },
	},
}

/** The sorts each tab offers, in order. A share has no dates or playtime on this computer. */
export const tabSorts: Record<LibraryTab, ReadonlyArray<LibrarySort>> = {
	installed: LibrarySort.literals,
	cloud: ['name', 'loader', 'gameVersion'],
}

export const sortKinds: Record<LibrarySort, SortKind> = {
	name: 'alphabetical',
	lastPlayed: 'date',
	hoursPlayed: 'numeric',
	created: 'date',
	modified: 'date',
	loader: 'alphabetical',
	gameVersion: 'numeric',
}

/** The groupings each tab offers, in order. */
export const tabGroupBys: Record<LibraryTab, ReadonlyArray<LibraryGroupBy>> = {
	installed: ['none', 'group', 'instanceType', 'loader', 'gameVersion'],
	cloud: ['none', 'loader', 'gameVersion'],
}

/** The tab that lists `entry`. */
const tabOf = (entry: ListedInstance): LibraryTab =>
	entry._tag === 'Share' ? 'cloud' : 'installed'

export const tabEntries = (entries: ReadonlyArray<ListedInstance>, tab: LibraryTab) =>
	entries.filter((entry) => tabOf(entry) === tab)

/** Where the library's entries are: `cloud` when nothing is installed and something could be. */
export const LibraryHoldings = Schema.Literals(['installed', 'cloud', 'nothing'])
export type LibraryHoldings = typeof LibraryHoldings.Type

export const holdingsOf = (entries: ReadonlyArray<ListedInstance>): LibraryHoldings =>
	entries.some((entry) => tabOf(entry) === 'installed')
		? 'installed'
		: entries.length > 0
			? 'cloud'
			: 'nothing'

/**
 * The tab to show once the holdings go from `was`, null before they were known, to `now`. Cloud
 * opens while only it has something, and Installed again with the first instance.
 */
export const followHoldings = (
	tab: LibraryTab,
	was: LibraryHoldings | null,
	now: LibraryHoldings,
): LibraryTab => {
	if (now === 'cloud') return 'cloud'
	return was === 'cloud' && now === 'installed' ? 'installed' : tab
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
				type: 'modpack' as const,
				loader: share.loader,
				gameVersion: share.gameVersion,
				shared: true,
				mine: share.owned,
				// This computer has no dates for it, so the Cloud tab does not sort by them.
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

/** The longest group name the desktop host takes. */
export const MAX_GROUP_NAME_LENGTH = 256

const by = (field: 'lastActive' | 'timePlayed' | 'created' | 'modified') => (a: Facts, b: Facts) =>
	a[field] - b[field]

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Each sort ascending. */
const sorts: Record<LibrarySort, (a: Facts, b: Facts) => number> = {
	name: (a, b) => numeric(a.name, b.name),
	lastPlayed: by('lastActive'),
	hoursPlayed: by('timePlayed'),
	created: by('created'),
	modified: by('modified'),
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

/** Whether the search is in use, which opens every group. */
export const isSearching = ({ search }: Pick<LibraryView, 'search'>) => search.trim() !== ''

/** Whether the search or a filter narrows the library. */
export const isNarrowed = (search: string, filters: LibraryFilters) =>
	isSearching({ search }) || Object.values(filters).some((values) => values.length > 0)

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

/** The filters that apply on `tab`: what is not installed has no instance type to pick by. */
export const tabFilters = (filters: LibraryFilters, tab: LibraryTab): LibraryFilters =>
	tab === 'cloud' ? { ...filters, instanceType: [] } : filters

/**
 * The entries of the view's tab that match its search and filters, sorted and grouped as the tab
 * says. By group, an entry shows in each of its groups, the ungrouped come where the user put them,
 * and every group but an empty Favorites shows unless the search or a filter narrows the library.
 */
export const libraryGroups = (
	entries: ReadonlyArray<ListedInstance>,
	view: LibraryView,
	groups: InstanceGroups,
): ReadonlyArray<LibraryGroup> => {
	const { sort, groupBy } = view.displays[view.tab]
	const picked = tabFilters(view.filters, view.tab)
	const query = view.search.trim().toLowerCase()
	const filters = LibraryFilter.literals.filter((filter) => picked[filter].length > 0)
	const sign = sort.direction === 'asc' ? 1 : -1
	const shown = tabEntries(entries, view.tab)
		.map((entry) => ({ entry, facts: factsOf(entry) }))
		.filter(
			({ facts }) =>
				facts.name.toLowerCase().includes(query) &&
				filters.every((filter) => picked[filter].includes(filterValueOf[filter](facts))),
		)
		.toSorted((a, b) => sign * sorts[sort.field](a.facts, b.facts))
	if (groupBy === 'group') {
		const narrowed = isNarrowed(view.search, picked)
		const groupsOf = (id: string) => groups.memberships[id] ?? []
		const members = (keep: (groupIds: ReadonlyArray<string>) => boolean) =>
			shown.filter(({ entry }) => keep(groupsOf(entry.id))).map(({ entry }) => entry)
		const ungrouped = members((ids) => ids.length === 0)
		const named = groups.groups.map(({ id, name }) => ({
			id,
			name,
			entries: members((ids) => ids.includes(id)),
		}))
		const own = named.filter(({ id }) => id !== FAVORITES_GROUP_ID)
		return [
			...named.filter(({ id }) => id === FAVORITES_GROUP_ID),
			...withUngrouped(own, view.displays[view.tab].ungroupedAt, {
				id: UNGROUPED,
				name: '',
				entries: ungrouped,
			}),
		].filter(
			({ id, entries }) =>
				entries.length > 0 || (!narrowed && id !== FAVORITES_GROUP_ID && id !== UNGROUPED),
		)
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

const withUngrouped = <A>(own: ReadonlyArray<A>, at: number | undefined, ungrouped: A) =>
	own.toSpliced(at ?? own.length, 0, ungrouped)

/**
 * The order of the user's groups, and the place of the ungrouped instances among them, once the
 * groups that show are in the order `shown`. Those the search hides keep their places.
 */
export const reorderGroups = (
	own: ReadonlyArray<string>,
	ungroupedAt: number | undefined,
	shown: ReadonlyArray<string>,
): { readonly own: ReadonlyArray<string>; readonly ungroupedAt: number | undefined } => {
	const moved = shown.values()
	const order = withUngrouped(own, ungroupedAt, UNGROUPED).map((id) =>
		shown.includes(id) ? (moved.next().value ?? id) : id,
	)
	const at = order.indexOf(UNGROUPED)
	return {
		own: order.filter((id) => id !== UNGROUPED),
		// The last place stays the last one when another group is made.
		ungroupedAt: at === own.length ? undefined : at,
	}
}

/** A card picked in the library. An instance in two groups has a card in each. */
export const LibraryPick = Schema.Struct({ groupId: Schema.String, id: Schema.String })
export type LibraryPick = typeof LibraryPick.Type

/** The picked cards, and the one a shift-click picks from. */
export const LibrarySelection = Schema.Struct({
	picks: Schema.Array(LibraryPick),
	anchor: Schema.NullOr(LibraryPick),
})
export type LibrarySelection = typeof LibrarySelection.Type

/** The card's own key: an instance has a card in each of its groups. */
export const pickKey = ({ groupId, id }: LibraryPick) => `${groupId}:${id}`

export const noSelection: LibrarySelection = { picks: [], anchor: null }

const samePick = (a: LibraryPick | null, b: LibraryPick) =>
	a !== null && a.groupId === b.groupId && a.id === b.id

export const isPicked = ({ picks }: LibrarySelection, pick: LibraryPick) =>
	picks.some((other) => samePick(other, pick))

/** The cards of `groups` a click can pick, in order: a folded group shows none. */
export const pickableCards = (
	groups: ReadonlyArray<LibraryGroup>,
	view: Pick<LibraryView, 'search' | 'tab' | 'displays'>,
): ReadonlyArray<LibraryPick> => {
	const { groupBy, collapsed } = view.displays[view.tab]
	const folded = groupBy === 'none' || isSearching(view) ? [] : collapsed
	return groups
		.filter(({ id }) => !folded.includes(id))
		.flatMap((group) =>
			group.entries
				.filter((entry) => entry._tag !== 'Server')
				.map(({ id }) => ({ groupId: group.id, id })),
		)
}

/**
 * The selection after a click on `pick`, which turns it around. With `range` every one of `cards`,
 * the pickable cards in order, from the anchor to it goes the same way.
 */
export const togglePick = (
	selection: LibrarySelection,
	cards: ReadonlyArray<LibraryPick>,
	pick: LibraryPick,
	range: boolean,
): LibrarySelection => {
	const { picks, anchor } = selection
	const from = range ? cards.findIndex((card) => samePick(anchor, card)) : -1
	const to = cards.findIndex((card) => samePick(card, pick))
	const ranged = from !== -1 && to !== -1
	const turned = ranged ? cards.slice(Math.min(from, to), Math.max(from, to) + 1) : [pick]
	const others = picks.filter((other) => !turned.some((card) => samePick(card, other)))
	const removing = isPicked(selection, pick)
	return {
		picks: removing ? others : [...others, ...turned],
		anchor: ranged || removing ? null : pick,
	}
}

/** The selection without the cards whose entry is gone. */
export const keepListed = (
	selection: LibrarySelection,
	entries: ReadonlyArray<ListedInstance>,
): LibrarySelection => {
	const ids = new Set(entries.map(({ id }) => id))
	return {
		picks: selection.picks.filter(({ id }) => ids.has(id)),
		anchor: selection.anchor !== null && ids.has(selection.anchor.id) ? selection.anchor : null,
	}
}

/** The groups an instance gets, all of them. */
export const GroupMembership = Schema.Struct({
	instanceId: Schema.String,
	groupIds: Schema.Array(Schema.String),
})
export type GroupMembership = typeof GroupMembership.Type

/**
 * What changes when `cards` move to the group `to`, or out of their groups for `UNGROUPED`. An
 * instance leaves only the groups of its moved cards, none when it is a `copy`, and one that is in
 * `to` already stays put.
 */
export const moveCards = (
	memberships: InstanceGroups['memberships'],
	cards: ReadonlyArray<LibraryPick>,
	to: string,
	copy = false,
): ReadonlyArray<GroupMembership> =>
	Array.from(
		Map.groupBy(cards, ({ id }) => id),
		([instanceId, moved]) => {
			const groupIds = memberships[instanceId] ?? []
			const left = groupIds.filter((id) => copy || !moved.some(({ groupId }) => groupId === id))
			if (to === UNGROUPED) return left.length < groupIds.length && { instanceId, groupIds: left }
			return !groupIds.includes(to) && { instanceId, groupIds: [...left, to] }
		},
	).filter((change) => change !== false)

/**
 * What changes so that, of `instanceIds`, only `members` are in the group `to`. For `UNGROUPED` the
 * members leave every group, and the others stay where they are.
 */
export const setMembers = (
	memberships: InstanceGroups['memberships'],
	instanceIds: ReadonlyArray<string>,
	members: ReadonlyArray<string>,
	to: string,
): ReadonlyArray<GroupMembership> =>
	instanceIds.flatMap((instanceId) => {
		const groupIds = memberships[instanceId] ?? []
		const member = members.includes(instanceId)
		if (to === UNGROUPED) return member && groupIds.length > 0 ? [{ instanceId, groupIds: [] }] : []
		if (groupIds.includes(to) === member) return []
		return [
			{ instanceId, groupIds: member ? [...groupIds, to] : groupIds.filter((id) => id !== to) },
		]
	})

/** A share on its way in: its instance once the install started, and whether its run was seen. */
export const ShareInstall = Schema.Struct({
	shareId: Schema.String,
	instanceId: Schema.NullOr(Schema.String),
	seen: Schema.Boolean,
})
export type ShareInstall = typeof ShareInstall.Type

/**
 * The installs still going, from the runs on this computer. The instance is listed only partway
 * into its run, and the run itself a moment after it starts, so an install ends when its run
 * failed, or was seen and is gone.
 */
export const installsAfter = (
	installs: ReadonlyArray<ShareInstall>,
	runs: ReadonlyArray<Pick<WorkflowRun, 'instanceId' | 'status'>>,
): ReadonlyArray<ShareInstall> =>
	installs.flatMap((install) => {
		if (install.instanceId === null) return [install]
		const run = runs.find(({ instanceId }) => instanceId === install.instanceId)
		if (run === undefined) return install.seen ? [] : [install]
		return run.status._tag === 'Running' ? [{ ...install, seen: true }] : []
	})
