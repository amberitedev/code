import type { Where } from '@amberite/client-runtime/instances'
import type { ContentRow } from '@amberite/contracts/engine'
import type { Project, TeamMember, Version } from '@amberite/contracts/modrinth'
import { normalizeProjectType } from '@amberite/ui/utils/common-messages'

/** A row of the content list, named from Modrinth when Modrinth knows its file. */
export interface ContentEntry {
	readonly row: ContentRow
	readonly title: string
	readonly project: Project | undefined
	readonly version: Version | undefined
	/** The project's owner: its organization's name is not fetched, so a team's owner stands in. */
	readonly owner: TeamMember | undefined
	/** `mod`, `resourcepack`, `shader`, `datapack` or `plugin`. */
	readonly type: string
}

/** Lookups the list has finished so far; a missing one leaves its row named by its file. */
export interface Names {
	readonly projects: ReadonlyMap<string, Project>
	readonly versions: ReadonlyMap<string, Version>
	readonly teams: ReadonlyMap<string, ReadonlyArray<TeamMember>>
}

/** The member who owns a team: its `Owner`, else its first member. */
const ownerOf = (members: ReadonlyArray<TeamMember> | undefined) =>
	members?.find((member) => member.role === 'Owner') ?? members?.[0]

export const toEntry = (row: ContentRow, names: Names): ContentEntry => {
	const project = row.project_id === null ? undefined : names.projects.get(row.project_id)
	return {
		row,
		title: project?.title ?? row.embedded_metadata?.name ?? row.file_name,
		project,
		version: row.version_id === null ? undefined : names.versions.get(row.version_id),
		owner: project === undefined ? undefined : ownerOf(names.teams.get(project.team)),
		type: normalizeProjectType(row.project_type),
	}
}

export const ContentSort = ['alphabetical-asc', 'alphabetical-desc', 'newest', 'oldest'] as const
export type ContentSort = (typeof ContentSort)[number]

const byName = (a: ContentEntry, b: ContentEntry) =>
	a.title.toLowerCase().localeCompare(b.title.toLowerCase()) ||
	a.row.file_name.localeCompare(b.row.file_name)

/** When the file was added, as the old list sorted it: its last change on disk. */
const added = (entry: ContentEntry) => entry.row.modified ?? ''

export const sortEntries = (entries: ReadonlyArray<ContentEntry>, sort: ContentSort) =>
	[...entries].sort((a, b) => {
		switch (sort) {
			case 'alphabetical-asc':
				return byName(a, b)
			case 'alphabetical-desc':
				return byName(b, a)
			case 'newest':
				return added(b).localeCompare(added(a)) || byName(a, b)
			case 'oldest':
				return added(a).localeCompare(added(b)) || byName(a, b)
		}
	})

/** The filters a list offers: its project types, most common first, then `disabled` and `enabled`. */
export const filterOptions = (entries: ReadonlyArray<ContentEntry>) => {
	const counts = new Map<string, number>()
	for (const { type } of entries) counts.set(type, (counts.get(type) ?? 0) + 1)
	const types = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!)
	const enabled = entries.some(({ row }) => row.enabled)
	const disabled = entries.some(({ row }) => !row.enabled)
	return [...types, ...(enabled && disabled ? (['enabled', 'disabled'] as const) : [])]
}

/**
 * The entries the search and filters let through. Type filters keep any of their types; `enabled`
 * and `disabled` keep that state. The search matches the title, the owner and the file name.
 */
export const applyFilters = (
	entries: ReadonlyArray<ContentEntry>,
	filters: ReadonlyArray<string>,
	search: string,
) => {
	const types = filters.filter((filter) => filter !== 'enabled' && filter !== 'disabled')
	const query = search.trim().toLowerCase()
	return entries.filter(
		(entry) =>
			(types.length === 0 || types.includes(entry.type)) &&
			(!filters.includes('enabled') || entry.row.enabled) &&
			(!filters.includes('disabled') || !entry.row.enabled) &&
			(query === '' ||
				[entry.title, entry.owner?.user.username, entry.row.file_name].some((text) =>
					text?.toLowerCase().includes(query),
				)),
	)
}

/** The filters after the pills asked for `next`: picking `enabled` drops `disabled`, and back. */
export const pickFilters = (previous: ReadonlyArray<string>, next: ReadonlyArray<string>) => {
	const added = next.find((filter) => !previous.includes(filter))
	const opposite = added === 'enabled' ? 'disabled' : added === 'disabled' ? 'enabled' : null
	return next.filter((filter) => filter !== opposite)
}

/** The ids each lookup needs, once each. */
export const projectIds = (rows: ReadonlyArray<ContentRow>) => [
	...new Set(rows.flatMap(({ project_id }) => (project_id === null ? [] : [project_id]))),
]
/** The installed versions and the ones they update to, which Update all shows. */
export const versionIds = (rows: ReadonlyArray<ContentRow>) => [
	...new Set(
		rows.flatMap(({ version_id, update_version_id }) =>
			[version_id, update_version_id].filter((id) => id !== null),
		),
	),
]

/** What to do about a file a running server or game holds, as Windows holds their jars. */
export const heldFile = (where: Where, title: string) =>
	where._tag === 'Core'
		? `Stop the server to change ${title}.`
		: `Close Minecraft to change ${title}.`

/** The Filter menu's categories: Environment always offers its four, the rest only what applies. */
export type MetadataKey = 'environment' | 'updates' | 'open_source' | 'external'

const ENVIRONMENTS = ['client', 'server', 'client_and_server', 'singleplayer'] as const

// Licenses Modrinth counts as open source, without their `-only` or `-or-later` suffix.
const OPEN_SOURCE = new Set([
	'0BSD',
	'AFL-3.0',
	'AGPL-3.0',
	'Apache-2.0',
	'Artistic-2.0',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'BSL-1.0',
	'CDDL-1.0',
	'ECL-2.0',
	'EPL-1.0',
	'EPL-2.0',
	'EUPL-1.1',
	'EUPL-1.2',
	'GPL-2.0',
	'GPL-3.0',
	'ISC',
	'LGPL-2.1',
	'LGPL-3.0',
	'MIT',
	'MPL-2.0',
	'NCSA',
	'OSL-3.0',
	'PostgreSQL',
	'Python-2.0',
	'Unlicense',
	'UPL-1.0',
	'Zlib',
])

/** The value each Filter category gives an entry, if any. */
const metadataOf = (entry: ContentEntry): Record<MetadataKey, string | undefined> => {
	const project = entry.project
	const client = project !== undefined && project.clientSide !== 'unsupported'
	const server = project !== undefined && project.serverSide !== 'unsupported'
	return {
		environment:
			client && server ? 'client_and_server' : client ? 'client' : server ? 'server' : undefined,
		updates: entry.row.update_version_id !== null && !entry.row.locked ? 'available' : undefined,
		open_source:
			project !== undefined &&
			OPEN_SOURCE.has(project.license.id.replace(/-(?:only|or-later)$/, ''))
				? 'open_source'
				: undefined,
		external: project === undefined ? 'external' : undefined,
	}
}

/**
 * The options each Filter category offers. A category whose value every entry shares filters
 * nothing, so it is left out, as is one no entry has.
 */
export const metadataOptions = (
	entries: ReadonlyArray<ContentEntry>,
): ReadonlyArray<{ readonly key: MetadataKey; readonly values: ReadonlyArray<string> }> => {
	const values = entries.map(metadataOf)
	const offered = (key: Exclude<MetadataKey, 'environment'>) => {
		const found = values.flatMap((each) => each[key] ?? [])
		return found.length > 0 && found.length < entries.length ? [found[0]!] : []
	}
	return [
		{ key: 'environment' as const, values: ENVIRONMENTS },
		{ key: 'updates' as const, values: offered('updates') },
		{ key: 'open_source' as const, values: offered('open_source') },
		{ key: 'external' as const, values: offered('external') },
	].filter((category) => category.values.length > 0)
}

/** The entries every picked Filter category lets through. */
export const applyMetadata = (
	entries: ReadonlyArray<ContentEntry>,
	picked: Readonly<Record<string, ReadonlyArray<string>>>,
) =>
	entries.filter((entry) => {
		const values = new Map(Object.entries(metadataOf(entry)))
		return Object.entries(picked).every(
			([key, wanted]) => wanted.length === 0 || wanted.includes(values.get(key) ?? ''),
		)
	})
