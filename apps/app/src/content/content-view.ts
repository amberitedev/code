import type { Where } from '@amberite/client-runtime/instances'
import type { ContentGroup, Instance } from '@amberite/contracts/engine'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { engineType, itemKey, UNGROUPED } from './content-groups.ts'
import {
	type ContentEntry,
	ContentFilters,
	ContentSort,
	ContentType,
	Environment,
	environmentOf,
	filterOptions,
	offeredFilters,
	passesFilters,
	searchEntries,
	sortEntries,
	sortFields,
} from './content.ts'

/** Everything the list can be grouped by, in the menu's order. */
export const GroupBy = Schema.Literals(['none', 'custom', 'environment'])
export type GroupBy = typeof GroupBy.Type

/** What the App forgets when it closes, as Modrinth's does. Each record is by content type. */
export const VisitView = Schema.Struct({
	/** The tab open last, for an address that names none. */
	type: Schema.NullOr(ContentType),
	sorts: Schema.Record(Schema.String, ContentSort),
	filters: Schema.Record(Schema.String, ContentFilters),
})

/** What stays between runs of the App. */
export const LayoutView = Schema.Struct({
	groupBy: Schema.Record(Schema.String, GroupBy),
	/** Folded sections, as `sectionKey` names them. */
	collapsed: Schema.Array(Schema.String),
})

/** How one instance's content is laid out. */
export const ContentView = Schema.Struct({ ...VisitView.fields, ...LayoutView.fields })
export type ContentView = typeof ContentView.Type

export const defaultContentView: ContentView = {
	type: null,
	sorts: {},
	filters: {},
	groupBy: {},
	collapsed: [],
}

export const DEFAULT_SORT: ContentSort = { field: 'name', direction: 'asc' }

export const sectionKey = (type: ContentType, sectionId: string) => `${type}:${sectionId}`

const decodeContentType = Schema.decodeUnknownOption(ContentType)

/** The type an address names, whichever of Modrinth's two names for shaders it uses. */
const typeOfAddress = (address: string | undefined): ContentType | undefined =>
	Option.getOrUndefined(decodeContentType(address === 'shaderpack' ? 'shader' : address))

/** The tabs an instance has before any content adds its own. */
const baseTypes = (
	where: Where,
	instance: Pick<Instance, 'loader'> | null,
): ReadonlyArray<ContentType> => {
	const server = where._tag === 'Core'
	if (instance?.loader === 'vanilla') return server ? ['datapack'] : ['resourcepack', 'datapack']
	if (instance?.loader === 'paper') return ['plugin', 'datapack']
	return ['mod', 'resourcepack', 'datapack', 'shader']
}

/** Rows of the table under one header. */
export interface ContentSection {
	readonly id: string
	/** The group it shows, or null for ungrouped content and for an environment. */
	readonly group: ContentGroup | null
	readonly entries: ReadonlyArray<ContentEntry>
	readonly collapsed: boolean
}

/** The sections of content grouped by where it runs, in order. */
const SECTIONS = [...Environment.literals, 'unknown'] as const

/** The id of the section `environment` has when content is grouped by it. */
export const environmentSection = (environment: (typeof SECTIONS)[number]) =>
	`environment:${environment}`

const sectionsBy = (
	groupBy: GroupBy,
	entries: ReadonlyArray<ContentEntry>,
	groups: ReadonlyArray<ContentGroup>,
	keepEmpty: (group: ContentGroup) => boolean,
): ReadonlyArray<Omit<ContentSection, 'collapsed'>> => {
	switch (groupBy) {
		case 'none':
			return []
		case 'environment':
			return SECTIONS.map((environment) => ({
				id: environmentSection(environment),
				group: null,
				entries: entries.filter((entry) => (environmentOf(entry) ?? 'unknown') === environment),
			})).filter((section) => section.entries.length > 0)
		case 'custom': {
			const groupOf = new Map(
				groups.flatMap(({ id, itemKeys }) => itemKeys.map((key) => [key, id])),
			)
			const inGroup = (id: string | undefined) =>
				entries.filter(({ row }) => groupOf.get(itemKey(row)) === id)
			return [
				...groups.map((group) => ({ id: group.id, group, entries: inGroup(group.id) })),
				{ id: UNGROUPED, group: null, entries: inGroup(undefined) },
			].filter(({ group, entries }) => entries.length > 0 || (group !== null && keepEmpty(group)))
		}
	}
}

/** Everything the Content tab shows of `entries`, worked out from how it is laid out. */
export const layOut = ({
	where,
	instance,
	entries,
	view,
	address,
	searches,
	groups,
	retained,
	createdGroups,
	sides = false,
	servers = false,
}: {
	readonly where: Where
	readonly instance: Pick<Instance, 'loader' | 'sharedInstance'> | null
	readonly entries: ReadonlyArray<ContentEntry>
	readonly view: ContentView
	/** The type the address names, if it names one. */
	readonly address: string | undefined
	/** What is searched for on each tab. */
	readonly searches: Readonly<Record<string, string>>
	readonly groups: ReadonlyArray<ContentGroup>
	/** Paths that stay listed though the filters no longer let them through. */
	readonly retained: ReadonlyArray<string>
	/** Groups made while filtering, which show though they are empty. */
	readonly createdGroups: ReadonlyArray<string>
	/** Each file can be turned on or off for the server and for its players. */
	readonly sides?: boolean
	/** Servers run it beside the players, so each file says when it is for one of them only. */
	readonly servers?: boolean
}) => {
	const base = baseTypes(where, instance)
	const types = [
		...base,
		...ContentType.literals.filter(
			(type) => !base.includes(type) && entries.some((entry) => entry.type === type),
		),
	]
	const available = (type: ContentType | null | undefined) =>
		type !== null && type !== undefined && types.includes(type) ? type : undefined
	const type =
		available(typeOfAddress(address)) ??
		available(view.type) ??
		types.find((each) => entries.some((entry) => entry.type === each)) ??
		types[0] ??
		'mod'

	const items = entries.filter((entry) => entry.type === type)
	const member = instance?.sharedInstance?.role === 'member'
	const options = filterOptions(items, { member, sides, local: where._tag === 'Local' })
	const filters = offeredFilters(view.filters[type] ?? {}, options)
	const search = searches[type] ?? ''
	const filtering = search.trim() !== '' || Object.keys(filters).length > 0
	const sort = view.sorts[type] ?? DEFAULT_SORT
	const shown = searchEntries(sortEntries(items, sort), search).filter(
		(entry) => retained.includes(entry.row.path) || passesFilters(entry, filters),
	)

	// Modrinth keeps no groups for resource packs, whose order is the game's to set.
	const groupable = type !== 'resourcepack'
	const groupOptions = GroupBy.literals.filter(
		(option) =>
			option !== 'environment' || items.some((entry) => environmentOf(entry) !== undefined),
	)
	const kept = view.groupBy[type] ?? 'none'
	const groupBy = groupable && groupOptions.includes(kept) ? kept : 'none'
	const typeGroups = groups.filter((group) => group.projectType === engineType(type))
	const sections = sectionsBy(
		groupBy,
		shown,
		typeGroups,
		({ id }) => !filtering || createdGroups.includes(id),
	).map((section): ContentSection => ({
		...section,
		collapsed: !filtering && view.collapsed.includes(sectionKey(type, section.id)),
	}))
	const grouped = sections.length > 0
	return {
		types,
		type,
		items,
		search,
		filters,
		filterOptions: options,
		filtering,
		sort,
		sortFields: sortFields(items),
		sides,
		servers,
		/** What the search and filters leave, in order. */
		shown,
		groupable,
		groupOptions,
		groupBy,
		groups: typeGroups,
		/** Empty when the rows are one plain list. */
		sections,
		/** The rows on screen from top to bottom, which a Shift-click picks a run of. */
		rows: grouped
			? sections.flatMap((section) => (section.collapsed ? [] : section.entries))
			: shown,
	}
}
