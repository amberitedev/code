import type { Where } from '@amberite/client-runtime/instances'
import type { ManagedContentItem } from '@amberite/client-runtime/queries/content/InstanceContent'
import type { ContentItem, ContentNames, ContentRow } from '@amberite/contracts/engine'
import type {
	Dependency,
	Organization,
	Project,
	TeamMember,
	Version,
} from '@amberite/contracts/modrinth'
import { loaderMessages } from '@amberite/ui/utils/tag-messages'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'

/** The kinds of content, as the tabs and addresses name them, in Modrinth's order. */
export const ContentType = Schema.Literals(['mod', 'plugin', 'resourcepack', 'datapack', 'shader'])
export type ContentType = typeof ContentType.Type

/** Who a project belongs to: its organization, else the person who owns its team. */
interface ContentOwner {
	readonly name: string
	readonly avatarUrl: string | null
	readonly isUser: boolean
	readonly href: string
}

type ListedProject = Pick<
	Project,
	| 'id'
	| 'slug'
	| 'projectType'
	| 'title'
	| 'iconUrl'
	| 'categories'
	| 'additionalCategories'
	| 'license'
	| 'clientSide'
	| 'serverSide'
>

/** A row of the content list, named from Modrinth when Modrinth knows its file. */
export interface ContentEntry {
	readonly row: ContentRow
	readonly title: string
	readonly project: ListedProject | undefined
	readonly version: Pick<Version, 'id' | 'versionNumber' | 'datePublished'> | undefined
	readonly owner: ContentOwner | undefined
	readonly type: ContentType
	/** Not the user's to change: the shared instance it came from is, or the instance is locked. */
	readonly managed: boolean
	/** The version it can update to. A frozen or managed file is not offered one. */
	readonly update: string | null
}

/** Lookups the list has finished so far; a missing one leaves its row with the names saved in it. */
export interface Names {
	readonly projects: ReadonlyMap<string, Project>
	readonly versions: ReadonlyMap<string, Version>
	readonly teams: ReadonlyMap<string, ReadonlyArray<TeamMember>>
	readonly organizations: ReadonlyMap<string, Organization | null>
}

/** `title` without Minecraft's `§x` formatting codes, as Modrinth draws it. */
const plain = (title: string) => title.replace(/§[0-9a-fk-orx]/gi, '')

const ownerOf = (project: Project, names: Names): ContentOwner | undefined => {
	const organization = project.organization && names.organizations.get(project.organization)
	if (organization)
		return {
			name: organization.name,
			avatarUrl: organization.iconUrl ?? null,
			isUser: false,
			href: `https://modrinth.com/organization/${organization.id}`,
		}
	const members = names.teams.get(project.team)
	const owner = members?.find((member) => member.isOwner === true) ?? members?.[0]
	return (
		owner && {
			name: owner.user.username,
			avatarUrl: owner.user.avatarUrl ?? null,
			isUser: true,
			href: `/user/${encodeURIComponent(owner.user.username)}`,
		}
	)
}

/** Content a shared instance's member cannot change, as the engine refuses it. */
const MANAGED_SOURCES: ReadonlyArray<string> = [
	'shared_instance',
	'modrinth_modpack',
	'imported_modpack',
]

type SideSupport = readonly [client: Project['clientSide'], server: Project['serverSide']]

const sideSupport: Record<NonNullable<ContentItem['environment']>, SideSupport> = {
	client_and_server: ['required', 'required'],
	client_only: ['required', 'unsupported'],
	client_only_server_optional: ['required', 'optional'],
	singleplayer_only: ['required', 'unsupported'],
	server_only: ['unsupported', 'required'],
	server_only_client_optional: ['optional', 'required'],
	dedicated_server_only: ['unsupported', 'required'],
	client_or_server: ['optional', 'optional'],
	client_or_server_prefers_both: ['optional', 'optional'],
	unknown: ['unknown', 'unknown'],
}

type Some<A, K extends keyof A> = Pick<A, K> & Partial<A>

/** Names as the engine sends them. What a list leaves out is drawn as unknown. */
const named = ({
	project,
	version,
	owner,
	environment,
}: {
	readonly project: Some<NonNullable<ContentNames['project']>, 'id' | 'title' | 'icon_url'> | null
	readonly version: Some<NonNullable<ContentNames['version']>, 'id' | 'version_number'> | null
	readonly owner: ContentNames['owner']
	readonly environment?: ContentNames['environment']
}): Pick<ContentEntry, 'project' | 'version' | 'owner'> => {
	const [clientSide, serverSide] = sideSupport[environment ?? 'unknown']
	return {
		project:
			project === null
				? undefined
				: {
						id: project.id,
						slug: project.slug ?? null,
						projectType: 'mod',
						title: project.title,
						iconUrl: project.icon_url,
						categories: project.categories ?? [],
						additionalCategories: project.additional_categories ?? [],
						license: project.license ?? { id: '', name: '' },
						clientSide,
						serverSide,
					},
		version:
			version === null
				? undefined
				: {
						id: version.id,
						versionNumber: version.version_number,
						datePublished: DateTime.makeUnsafe(version.date_published ?? 0),
					},
		owner:
			owner === null
				? undefined
				: {
						name: owner.name,
						avatarUrl: owner.avatar_url,
						isUser: owner.type === 'user',
						href:
							owner.type === 'user'
								? `/user/${encodeURIComponent(owner.name)}`
								: `https://modrinth.com/organization/${owner.id}`,
					},
	}
}

/** `member` is whether the instance follows someone else's shared instance, `locked` whether none of its content can change. */
export const toEntry = (
	row: ContentRow,
	names: Names,
	{ member, locked }: { readonly member: boolean; readonly locked: boolean },
): ContentEntry => {
	const managed =
		locked || (member && row.source_kind !== null && MANAGED_SOURCES.includes(row.source_kind))
	const saved = row.saved && named(row.saved)
	const found = row.project_id === null ? undefined : names.projects.get(row.project_id)
	const version = row.version_id === null ? undefined : names.versions.get(row.version_id)
	const project = found ?? saved?.project
	return {
		row,
		title: plain(
			project?.title ?? row.embedded_metadata?.name ?? row.file_name.replace('.disabled', ''),
		),
		project,
		version: version ?? saved?.version,
		owner: (found && ownerOf(found, names)) ?? saved?.owner,
		type: row.project_type === 'shaderpack' ? 'shader' : row.project_type,
		managed,
		update: row.locked || managed ? null : row.update_version_id,
	}
}

/** A file a modpack or a share brings, which comes with its names. */
export const toManagedEntry = (item: ManagedContentItem | ContentItem): ContentEntry => {
	const { project, version } = item
	const full = 'file_path' in item ? item : undefined
	return {
		row: {
			path: full?.file_path ?? item.id,
			file_name: item.file_name,
			hash: '',
			size: full?.size ?? 0,
			enabled: item.enabled,
			locked: full?.locked ?? false,
			project_type: item.project_type,
			project_id: project?.id ?? null,
			version_id: version?.id ?? null,
			update_version_id: null,
			modified: full?.date_added ?? null,
			source_kind: full?.source_kind ?? null,
			embedded_metadata: item.embedded_metadata,
			...(full?.server === undefined ? {} : { server: full.server }),
		},
		title: plain(project?.title ?? item.embedded_metadata?.name ?? item.file_name),
		...named(item),
		type: item.project_type === 'shaderpack' ? 'shader' : item.project_type,
		managed: true,
		update: null,
	}
}

const nameOf = (entry: ContentEntry) => entry.title.toLowerCase()

const byName = (a: ContentEntry, b: ContentEntry) =>
	nameOf(a).localeCompare(nameOf(b)) || a.row.file_name.localeCompare(b.row.file_name)

export const ContentSortField = Schema.Literals(['name', 'author', 'updated', 'added'])
export type ContentSortField = typeof ContentSortField.Type

export const ContentSort = Schema.Struct({
	field: ContentSortField,
	direction: Schema.Literals(['asc', 'desc']),
})
export type ContentSort = typeof ContentSort.Type

/** What each field sorts by. `added` is the file's last change on disk, the closest a row has. */
const sortKeys: Record<ContentSortField, (entry: ContentEntry) => string | undefined> = {
	name: nameOf,
	author: ({ owner }) => owner?.name.toLowerCase(),
	updated: ({ version }) => version && DateTime.formatIso(version.datePublished),
	added: ({ row }) => row.modified ?? undefined,
}

/** Sorted by one field; entries without a value for it come last either way. */
export const sortEntries = (
	entries: ReadonlyArray<ContentEntry>,
	{ field, direction }: ContentSort,
) => {
	const keyed = entries.map((entry) => ({ entry, key: sortKeys[field](entry) }))
	const sign = direction === 'asc' ? 1 : -1
	return keyed
		.sort((a, b) => {
			if (a.key && b.key) return sign * a.key.localeCompare(b.key) || byName(a.entry, b.entry)
			if (a.key || b.key) return a.key ? -1 : 1
			return byName(a.entry, b.entry)
		})
		.map(({ entry }) => entry)
}

/** The fields some entry has a value for. */
export const sortFields = (entries: ReadonlyArray<ContentEntry>) =>
	ContentSortField.literals.filter(
		(field) => field === 'name' || entries.some((entry) => sortKeys[field](entry)),
	)

/** The entries whose title, owner or file name has `search` in it. */
export const searchEntries = (entries: ReadonlyArray<ContentEntry>, search: string) => {
	const query = search.trim().toLowerCase()
	return query === ''
		? entries
		: entries.filter((entry) =>
				[entry.title, entry.owner?.name, entry.row.file_name].some((text) =>
					text?.toLowerCase().includes(query),
				),
			)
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

const breaksWithout = ({ dependencyType }: Dependency) =>
	dependencyType === 'required' || dependencyType === 'embedded'

/**
 * The files of `rest` whose version needs one of `removed`, each with the ones it needs. A file
 * whose version isn't loaded counts as needing none.
 */
export const dependentsOf = (
	removed: ReadonlyArray<ContentEntry>,
	rest: ReadonlyArray<ContentEntry>,
	versions: ReadonlyMap<string, Pick<Version, 'dependencies'>>,
) =>
	rest.flatMap((entry) => {
		const version = entry.row.version_id === null ? undefined : versions.get(entry.row.version_id)
		const needs = removed.filter(
			({ row }) =>
				version?.dependencies.some(
					(dependency) =>
						breaksWithout(dependency) &&
						((row.project_id !== null && dependency.projectId === row.project_id) ||
							(row.version_id !== null && dependency.versionId === row.version_id)),
				) === true,
		)
		return needs.length === 0 ? [] : [{ entry, needs }]
	})

/** What to do about a file a running server or game holds, as Windows holds their jars. */
export const heldFile = (where: Where, title: string) =>
	where._tag === 'Core'
		? `Stop the server to change ${title}.`
		: `Close Minecraft to change ${title}.`

/** Where content runs, in the order Modrinth lists it. */
export const Environment = Schema.Literals([
	'client',
	'server',
	'client_and_server',
	'singleplayer',
])
export type Environment = typeof Environment.Type

/** Where Modrinth says the entry runs, if it says. */
export const environmentOf = ({ project }: ContentEntry): Environment | undefined => {
	const runs = (side: 'clientSide' | 'serverSide') =>
		project !== undefined && ['required', 'optional'].includes(project[side])
	const client = runs('clientSide')
	const server = runs('serverSide')
	return client && server ? 'client_and_server' : client ? 'client' : server ? 'server' : undefined
}

/** Only players have a use for it, so a server never runs it. */
export const isPlayerOnly = ({ type }: ContentEntry) => type === 'resourcepack' || type === 'shader'

/** Which sides a server's file is on for. A file that isn't a server's has none. */
export const enabledSides = (entry: ContentEntry) =>
	entry.row.server && {
		server: !isPlayerOnly(entry) && !entry.row.server.disabled_server,
		player: !entry.row.server.disabled_player,
	}

/** Whether a file is on, which a server's file is only while some side has it. */
export const isOn = (entry: ContentEntry) => {
	const sides = enabledSides(entry)
	return entry.row.enabled && (sides === undefined || sides.server || sides.player)
}

/** The sides a server's content can be filtered by, in the menu's order. */
const ENABLED_FOR = ['server_only', 'player_only', 'server_and_player'] as const
export type EnabledForFilter = (typeof ENABLED_FOR)[number]

const enabledForOf = (entry: ContentEntry): ReadonlyArray<EnabledForFilter> => {
	const sides = enabledSides(entry)
	if (sides?.server) return [sides.player ? 'server_and_player' : 'server_only']
	return sides?.player ? ['player_only'] : []
}

/** The filters under the search, by the key they are kept under. */
export type FilterKey =
	| 'environment'
	| 'enabled_for'
	| 'category'
	| 'state'
	| 'updates'
	| 'open_source'
	| 'external'
	| 'shared_content'

/** The picked values of each filter. */
export const ContentFilters = Schema.Record(Schema.String, Schema.Array(Schema.String))
export type ContentFilters = typeof ContentFilters.Type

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

/** The values an entry has for each filter. */
const filterValues: Record<FilterKey, (entry: ContentEntry) => ReadonlyArray<string>> = {
	environment: (entry) => {
		const environment = environmentOf(entry)
		return environment === undefined ? [] : [environment]
	},
	enabled_for: enabledForOf,
	category: ({ project }) =>
		project === undefined
			? []
			: [...new Set([...project.categories, ...project.additionalCategories])].filter(
					(category) => !Object.hasOwn(loaderMessages, category),
				),
	state: (entry) => [isOn(entry) ? 'enabled' : 'disabled'],
	updates: ({ update }) => (update === null ? [] : ['available']),
	open_source: ({ project }) =>
		project !== undefined && OPEN_SOURCE.has(project.license.id.replace(/-(?:only|or-later)$/, ''))
			? ['open_source']
			: [],
	external: ({ project }) => (project === undefined ? ['external'] : []),
	shared_content: ({ row }) =>
		row.source_kind === 'shared_instance' || row.source_kind === 'server_project'
			? ['shared_content']
			: [],
}

const isFilterKey = (key: string): key is FilterKey => Object.hasOwn(filterValues, key)

/** The filters picked with one click, offered whether or not anything matches. */
export const QUICK_FILTERS = [
	{ key: 'updates', value: 'available' },
	{ key: 'state', value: 'disabled' },
] as const satisfies ReadonlyArray<{ key: FilterKey; value: string }>

/**
 * The options each filter offers. A value every entry shares filters nothing, so it is left out,
 * and so is a filter with no values left. Environment always offers all of its own, as does
 * Enabled for, which takes its place when `sides` can be set. A `local` instance's files don't say
 * whether they are singleplayer only, so it isn't offered there.
 */
export const filterOptions = (
	entries: ReadonlyArray<ContentEntry>,
	{
		member,
		sides,
		local = false,
	}: { readonly member: boolean; readonly sides: boolean; readonly local?: boolean },
) =>
	Object.keys(filterValues)
		.filter(isFilterKey)
		.filter((key) => key !== 'shared_content' || member)
		.filter((key) => key !== (sides ? 'environment' : 'enabled_for'))
		.map((key): { readonly key: FilterKey; readonly values: ReadonlyArray<string> } => {
			if (key === 'environment')
				return {
					key,
					values: local
						? Environment.literals.filter((value) => value !== 'singleplayer')
						: Environment.literals,
				}
			if (key === 'enabled_for') return { key, values: ENABLED_FOR }
			const counts = new Map<string, number>()
			for (const value of entries.flatMap(filterValues[key]))
				counts.set(value, (counts.get(value) ?? 0) + 1)
			return {
				key,
				values: [...counts].flatMap(([value, count]) => (count === entries.length ? [] : [value])),
			}
		})
		.filter(({ values }) => values.length > 0)

/** The picks still offered, so one whose last match is gone doesn't empty the list. */
export const offeredFilters = (
	picked: ContentFilters,
	options: ReturnType<typeof filterOptions>,
): ContentFilters =>
	Object.fromEntries(
		Object.entries(picked).flatMap(([key, values]) => {
			const kept = values.filter(
				(value) =>
					options.some((option) => option.key === key && option.values.includes(value)) ||
					QUICK_FILTERS.some((quick) => quick.key === key && quick.value === value),
			)
			return kept.length === 0 ? [] : [[key, kept]]
		}),
	)

/** Whether every picked filter lets the entry through. */
export const passesFilters = (entry: ContentEntry, picked: ContentFilters) =>
	Object.entries(picked).every(
		([key, wanted]) =>
			!isFilterKey(key) ||
			wanted.length === 0 ||
			filterValues[key](entry).some((value) => wanted.includes(value)),
	)
