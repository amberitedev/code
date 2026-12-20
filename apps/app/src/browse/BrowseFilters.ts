import type { Category, GameVersion, Loader } from '@amberite/contracts/modrinth'
import { sortedCategories } from '@amberite/shared/categories'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ScrollablePanel } from '@amberite/ui/components/base/ScrollablePanel'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { getCategoryIcon, getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { defineMessages, type MessageDescriptor, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import {
	DEFAULT_MOD_LOADERS,
	DEFAULT_SHADER_LOADERS,
	formatCategory,
	getCategoryHeaderMessage,
	getLoaderMessage,
} from '@amberite/ui/utils/tag-messages'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import {
	commonMessages,
	disclosureAiUsageMessages,
	disclosureTelemetryConsentMessages,
	getProjectTypeCategoryMessage,
} from '@amberite/ui/utils/common-messages'
import {
	AI_USAGE_TYPES,
	isDisclosureCompatibleWithProjectTypes,
	PROJECT_DISCLOSURE_TYPES,
	type ProjectDisclosureType,
	TELEMETRY_CONSENT_TYPES,
} from '@amberite/ui/utils/disclosures'
import {
	SERVER_CATEGORY_ICON_MAP,
	SERVER_LANGUAGES,
	SERVER_REGIONS,
} from '@amberite/ui/utils/server-search'
import ArchiveIcon from '@modrinth/assets/icons/archive.svg?view'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import BrainCogIcon from '@modrinth/assets/icons/brain-cog.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CircleDollarSignIcon from '@modrinth/assets/icons/circle-dollar-sign.svg?view'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import GitForkIcon from '@modrinth/assets/icons/git-fork.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import MegaphoneIcon from '@modrinth/assets/icons/megaphone.svg?view'
import MonitorCogIcon from '@modrinth/assets/icons/monitor-cog.svg?view'
import RadioTowerIcon from '@modrinth/assets/icons/radio-tower.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/** A picked option; `negative` excludes it instead. */
export type FilterValue = {
	readonly type: string
	readonly option: string
	readonly negative?: boolean | undefined
}

export interface FilterOption {
	readonly id: string
	readonly label: string
	readonly icon: Icon | undefined
	readonly color: string | undefined
	/** Options shown under this one when it is expanded. */
	readonly subOptions?: ReadonlyArray<FilterOption>
}

export interface FilterGroup {
	readonly id: string
	readonly title: string
	/** What a section's options can do: be picked, be excluded, or both. */
	readonly modes: 'include' | 'both' | 'exclude'
	/** A search box filters the options. */
	readonly searchable?: boolean
	/** The options scroll in a panel once there are ten or more. */
	readonly scrollable?: boolean
	/** Only these options show until "Show more". */
	readonly defaults?: ReadonlyArray<string>
	readonly options: ReadonlyArray<FilterOption>
}

const messages = defineMessages({
	gameVersion: { id: 'search.filter_type.game_version', defaultMessage: 'Game version' },
	loader: { id: 'search.filter_type.mod_loader', defaultMessage: 'Loader' },
	category: { id: 'header.category.category', defaultMessage: 'Category' },
	environment: { id: 'search.filter_type.environment', defaultMessage: 'Environment' },
	client: { id: 'search.filter_type.environment.client', defaultMessage: 'Client' },
	server: { id: 'search.filter_type.environment.server', defaultMessage: 'Server' },
	license: { id: 'search.filter_type.license', defaultMessage: 'License' },
	serverType: { id: 'search.filter_type.server_content_type', defaultMessage: 'Type' },
	vanilla: { id: 'search.server_content_type.vanilla', defaultMessage: 'Vanilla' },
	modded: { id: 'search.server_content_type.modpack', defaultMessage: 'Modded' },
	region: { id: 'search.filter_type.server_region', defaultMessage: 'Region' },
	language: { id: 'search.filter_type.server_language', defaultMessage: 'Language' },
	status: { id: 'search.filter_type.server_status', defaultMessage: 'Status' },
	online: { id: 'project.server.status.online', defaultMessage: 'Online' },
	offline: { id: 'project.server.status.offline', defaultMessage: 'Offline' },
	openSource: { id: 'search.filter_type.license.open_source', defaultMessage: 'Open source' },
	lockedGameVersion: {
		id: 'search.filter.locked.instance-game-version.title',
		defaultMessage: 'Game version is provided by the instance',
	},
	lockedLoader: {
		id: 'search.filter.locked.instance-loader.title',
		defaultMessage: 'Loader is provided by the instance',
	},
	lockedDescription: {
		id: 'search.filter.locked.default.description',
		defaultMessage: 'Unlocking this filter may allow you to install incompatible content.',
	},
	unlock: { id: 'search.filter.locked.default.unlock', defaultMessage: 'Unlock filter' },
	sync: { id: 'search.filter.locked.instance.sync', defaultMessage: 'Sync with instance' },
	dependsOn: {
		id: 'search.filter_type.compatible_dependency_project_ids',
		defaultMessage: 'Depends on',
	},
	includedContent: {
		id: 'search.filter_type.included_content',
		defaultMessage: 'Included content',
	},
	searchPlaceholder: { id: 'search.filter.option.search.placeholder', defaultMessage: 'Search...' },
	noResults: { id: 'search.filter.option.search.no_results', defaultMessage: 'No results found' },
	showMore: { id: 'search.filter.option.show_more', defaultMessage: 'Show more' },
	showFewer: { id: 'search.filter.option.show_fewer', defaultMessage: 'Show fewer' },
	allVersions: {
		id: 'search.filter_type.game_version.all_versions',
		defaultMessage: 'Show all versions',
	},
	exclude: { id: 'search.filter.option.exclusion.add.tooltip', defaultMessage: 'Exclude' },
	expand: {
		id: 'search.filter.option.sub_options.expand.tooltip',
		defaultMessage: 'Show more options',
	},
	collapse: {
		id: 'search.filter.option.sub_options.collapse.tooltip',
		defaultMessage: 'Hide more options',
	},
	advanced: { id: 'search.filter_type.advanced', defaultMessage: 'Advanced exclusions' },
	aiUsage: {
		id: 'search.filter_type.advanced.disclosure.ai_content.usage',
		defaultMessage: 'AI {usage}',
	},
	aiContent: {
		id: 'search.filter_type.advanced.disclosure.ai_content',
		defaultMessage: 'AI-generated content',
	},
	aiFunctionality: {
		id: 'search.filter_type.advanced.disclosure.ai_functionality',
		defaultMessage: 'Generative AI functionality',
	},
	advertisements: {
		id: 'search.filter_type.advanced.disclosure.advertisements',
		defaultMessage: 'Advertisements',
	},
	epilepsyTriggers: {
		id: 'search.filter_type.advanced.disclosure.epilepsy_triggers',
		defaultMessage: 'Photosensitivity triggers',
	},
	systemInteractions: {
		id: 'search.filter_type.advanced.disclosure.system_interactions',
		defaultMessage: 'External system interactions',
	},
	telemetry: {
		id: 'search.filter_type.advanced.disclosure.telemetry',
		defaultMessage: 'Telemetry',
	},
	derivativeWork: {
		id: 'search.filter_type.advanced.disclosure.derivative_work',
		defaultMessage: 'Derivative content',
	},
	paidFeatures: {
		id: 'search.filter_type.advanced.disclosure.paid_features',
		defaultMessage: 'Paid features',
	},
	archived: { id: 'search.filter_type.advanced.disclosure.archived', defaultMessage: 'Archived' },
})

const DISCLOSURES: Record<ProjectDisclosureType, { label: MessageDescriptor; icon: Icon }> = {
	ai_content: { label: messages.aiContent, icon: SparklesIcon },
	ai_functionality: { label: messages.aiFunctionality, icon: BrainCogIcon },
	advertisements: { label: messages.advertisements, icon: MegaphoneIcon },
	epilepsy_triggers: { label: messages.epilepsyTriggers, icon: EyeIcon },
	system_interactions: { label: messages.systemInteractions, icon: MonitorCogIcon },
	telemetry: { label: messages.telemetry, icon: RadioTowerIcon },
	derivative_work: { label: messages.derivativeWork, icon: GitForkIcon },
	paid_features: { label: messages.paidFeatures, icon: CircleDollarSignIcon },
	archived: { label: messages.archived, icon: ArchiveIcon },
}

/** The project types a project type's search can leave out, as the old Advanced section offered. */
const PROJECT_TYPE_EXCLUSIONS: Readonly<Record<string, ReadonlyArray<string>>> = {
	mod: ['plugin', 'datapack'],
	plugin: ['mod', 'datapack'],
	datapack: ['mod', 'plugin'],
}

/** The ids of the options the Advanced section offers a project type, those under another included. */
export const advancedIds = (projectType: string): ReadonlyArray<string> => [
	...PROJECT_DISCLOSURE_TYPES.flatMap((type) =>
		type === 'derivative_work' || !isDisclosureCompatibleWithProjectTypes(type, [projectType])
			? []
			: [
					type,
					...(type === 'ai_content'
						? AI_USAGE_TYPES.map((usage) => `${type}_${usage}`)
						: type === 'telemetry'
							? TELEMETRY_CONSENT_TYPES.map((consent) => `${type}_${consent}`)
							: []),
				],
	),
	...(PROJECT_TYPE_EXCLUSIONS[projectType] ?? []),
]

/** The disclosures a project type's search can leave out, each with the options under it. */
const advancedGroup = (intl: VIntl, projectType: string): FilterGroup | undefined => {
	const option = (
		id: string,
		label: string,
		icon: Icon | undefined,
		subOptions?: Array<FilterOption>,
	) => ({
		id,
		label,
		icon,
		color: undefined,
		...(subOptions === undefined ? {} : { subOptions }),
	})
	const subOptionsOf = (type: ProjectDisclosureType) =>
		type === 'ai_content'
			? AI_USAGE_TYPES.map((usage) =>
					option(
						`${type}_${usage}`,
						intl.formatMessage(messages.aiUsage, {
							usage: intl.formatMessage(disclosureAiUsageMessages[usage]),
						}),
						undefined,
					),
				)
			: type === 'telemetry'
				? TELEMETRY_CONSENT_TYPES.map((consent) =>
						option(
							`${type}_${consent}`,
							intl.formatMessage(disclosureTelemetryConsentMessages[consent]),
							undefined,
						),
					)
				: undefined
	const options = [
		...PROJECT_DISCLOSURE_TYPES.filter(
			(type) =>
				type !== 'derivative_work' && isDisclosureCompatibleWithProjectTypes(type, [projectType]),
		).map((type) =>
			option(
				type,
				intl.formatMessage(DISCLOSURES[type].label),
				DISCLOSURES[type].icon,
				subOptionsOf(type),
			),
		),
		...(PROJECT_TYPE_EXCLUSIONS[projectType] ?? []).map((type) =>
			option(
				type,
				intl.formatMessage(getProjectTypeCategoryMessage(type)),
				getProjectTypeIcon(type as Parameters<typeof getProjectTypeIcon>[0]),
			),
		),
	]
	return options.length === 0
		? undefined
		: {
				id: 'advanced',
				title: intl.formatMessage(messages.advanced),
				modes: 'exclude' as const,
				options,
			}
}

/** The loaders each project type can be filtered by. */
const LOADER_TYPES = ['mod', 'modpack', 'shader'] as const

/** A project type's categories in Modrinth's order. */
const categoriesOf = (intl: VIntl, categories: ReadonlyArray<Category>, projectType: string) =>
	sortedCategories(
		categories.filter((c) => c.projectType === projectType),
		(name) => formatCategory(intl.formatMessage, name),
		intl.locale,
	)

/** The filter sections the sidebar shows for a project type: version, loader, then categories. */
export const filterGroups = (
	intl: VIntl,
	projectType: string,
	tags: {
		readonly categories: ReadonlyArray<Category>
		readonly loaders: ReadonlyArray<Loader>
		readonly gameVersions: ReadonlyArray<GameVersion>
	},
	/** Whether snapshots and other pre-releases are listed, and what is picked (always listed). */
	versions: { readonly all: boolean; readonly selected: ReadonlyArray<FilterValue> },
): ReadonlyArray<FilterGroup> => {
	// Modrinth files a data pack's categories under mods.
	const categoryType = projectType === 'datapack' ? 'mod' : projectType
	const loaders = LOADER_TYPES.some((type) => type === projectType)
		? tags.loaders.filter((loader) => loader.supportedProjectTypes.includes(projectType))
		: []
	const advanced = advancedGroup(intl, projectType)
	const categories = categoriesOf(intl, tags.categories, categoryType)
	const headers = [...new Set(categories.map((c) => c.header))]
	const dependsOn = {
		id: DEPENDS_ON,
		title: intl.formatMessage(
			projectType === 'modpack' ? messages.includedContent : messages.dependsOn,
		),
		modes: 'include' as const,
		options: [],
	}
	return [
		{
			id: 'game_version',
			title: intl.formatMessage(messages.gameVersion),
			modes: 'include' as const,
			searchable: true,
			scrollable: true,
			options: shownVersions(tags.gameVersions, versions, 'game_version').map((version) => ({
				id: version.version,
				label: version.version,
				icon: undefined,
				color: undefined,
			})),
		},
		...(loaders.length === 0
			? []
			: [
					{
						id: 'loader',
						title: intl.formatMessage(messages.loader),
						modes: 'both' as const,
						...(projectType === 'mod'
							? { defaults: DEFAULT_MOD_LOADERS }
							: projectType === 'shader'
								? { defaults: DEFAULT_SHADER_LOADERS }
								: {}),
						options: loaders.map((loader) => {
							const message = getLoaderMessage(loader.name)
							return {
								id: loader.name,
								label: message ? intl.formatMessage(message) : loader.name,
								icon: getLoaderIcon(loader.name),
								color: `var(--color-platform-${loader.name})`,
							}
						}),
					},
				]),
		...headers.map((header) => {
			const message = getCategoryHeaderMessage(header)
			return {
				id: `category:${header}`,
				title: message ? intl.formatMessage(message) : header,
				modes: 'both' as const,
				options: categories
					.filter((c) => c.header === header)
					.map((c) => ({
						id: c.name,
						label: formatCategory(intl.formatMessage, c.name),
						icon: getCategoryIcon(c.name),
						color: undefined,
					})),
			}
		}),
		// A modpack's "Included content" follows the categories; every other type's "Depends on" comes last.
		...(projectType === 'modpack' ? [dependsOn] : []),
		...(projectType === 'mod' || projectType === 'modpack'
			? [
					{
						id: 'environment',
						title: intl.formatMessage(messages.environment),
						modes: 'include' as const,
						options: [
							{
								id: 'client',
								label: intl.formatMessage(messages.client),
								icon: ClientIcon,
								color: undefined,
							},
							{
								id: 'server',
								label: intl.formatMessage(messages.server),
								icon: ServerIcon,
								color: undefined,
							},
						],
					},
				]
			: []),
		...(projectType === 'server'
			? []
			: [
					{
						id: 'license',
						title: intl.formatMessage(messages.license),
						modes: 'both' as const,
						options: [
							{
								id: 'open_source',
								label: intl.formatMessage(messages.openSource),
								icon: undefined,
								color: undefined,
							},
						],
					},
				]),
		...(projectType === 'modpack' ? [] : [dependsOn]),
		...(advanced === undefined ? [] : [advanced]),
	]
}

/** The game versions a section lists: releases, and with `all` every other kind too. */
const shownVersions = (
	gameVersions: ReadonlyArray<GameVersion>,
	versions: { readonly all: boolean; readonly selected: ReadonlyArray<FilterValue> },
	type: string,
) =>
	gameVersions.filter(
		(version) =>
			version.versionType === 'release' ||
			versions.all ||
			versions.selected.some((s) => s.type === type && s.option === version.version),
	)

/** The server types the filter sections for servers follow, in the old order. */
const SERVER_HEADERS = [
	'minecraft_server_features',
	'minecraft_server_gameplay',
	'minecraft_server_meta',
	'minecraft_server_community',
]

/** The filter sections the Servers tab shows: type, categories, game version, region, language, status. */
export const serverFilterGroups = (
	intl: VIntl,
	tags: {
		readonly categories: ReadonlyArray<Category>
		readonly gameVersions: ReadonlyArray<GameVersion>
	},
	versions: { readonly all: boolean; readonly selected: ReadonlyArray<FilterValue> },
): ReadonlyArray<FilterGroup> => {
	const option = (id: string, label: string, icon?: Icon) => ({
		id,
		label,
		icon,
		color: undefined,
	})
	const categories = categoriesOf(intl, tags.categories, 'minecraft_java_server')
	return [
		{
			id: 'server_content_type',
			title: intl.formatMessage(messages.serverType),
			modes: 'include' as const,
			options: [
				option('vanilla', intl.formatMessage(messages.vanilla)),
				option('modpack', intl.formatMessage(messages.modded)),
			],
		},
		...SERVER_HEADERS.map((header) => {
			const message = getCategoryHeaderMessage(header)
			return {
				id: `server_category_${header}`,
				title: message ? intl.formatMessage(message) : header,
				modes: 'include' as const,
				options: categories
					.filter((c) => c.header === header)
					.map((c) =>
						option(
							c.name,
							formatCategory(intl.formatMessage, c.name),
							getCategoryIcon(SERVER_CATEGORY_ICON_MAP[c.name] ?? c.name),
						),
					),
			}
		}),
		{
			id: 'server_game_version',
			title: intl.formatMessage(messages.gameVersion),
			modes: 'include' as const,
			searchable: true,
			scrollable: true,
			options: shownVersions(tags.gameVersions, versions, 'server_game_version').map((version) =>
				option(version.version, version.version),
			),
		},
		{
			id: 'server_region',
			title: intl.formatMessage(messages.region),
			modes: 'include' as const,
			options: Object.entries(SERVER_REGIONS)
				.map(([code, name]) => option(code, intl.formatMessage(name)))
				.sort((a, b) => a.label.localeCompare(b.label, intl.locale)),
		},
		{
			id: 'server_language',
			title: intl.formatMessage(messages.language),
			modes: 'include' as const,
			options: Object.entries(SERVER_LANGUAGES)
				.map(([code, name]) => option(code, intl.formatMessage(name)))
				.sort(
					(a, b) =>
						Number(b.id === 'en') - Number(a.id === 'en') ||
						a.label.localeCompare(b.label, intl.locale),
				),
		},
		{
			id: 'server_status',
			title: intl.formatMessage(messages.status),
			modes: 'include' as const,
			options: [
				option('online', intl.formatMessage(messages.online)),
				option('offline', intl.formatMessage(messages.offline)),
			],
		},
	]
}

/** The search field each server filter section matches. */
const SERVER_FIELDS: Readonly<Record<string, string>> = {
	server_content_type: 'minecraft_java_server.content.kind',
	server_game_version: 'game_versions',
	server_region: 'minecraft_server.region',
	server_language: 'minecraft_server.languages',
}

/** Modrinth's v3 filter clauses for the picked server options: a section's options are alternatives. */
export const serverClausesOf = (selected: ReadonlyArray<FilterValue>): Array<string> => {
	const types = [...new Set(selected.map((s) => s.type))]
	return types.flatMap((type) => {
		const options = selected.filter((s) => s.type === type).map((s) => s.option)
		if (type === 'server_status') {
			// Modrinth lists a server as online when its last ping answered.
			return [
				`minecraft_java_server.ping.data ${options[0] === 'online' ? 'EXISTS' : 'NOT EXISTS'}`,
			]
		}
		const field = type.startsWith('server_category_') ? 'categories' : SERVER_FIELDS[type]
		return field === undefined ? [] : [anyOf(field, options)]
	})
}

/** The environments a client or server filter matches, as Modrinth's search names them. */
const ENVIRONMENTS = {
	client: [
		'client_only',
		'client_only_server_optional',
		'client_or_server_prefers_both',
		'client_or_server',
	],
	server: [
		'server_only',
		'dedicated_server_only',
		'server_only_client_optional',
		'client_or_server_prefers_both',
		'client_or_server',
	],
	both: [
		'client_only_server_optional',
		'server_only_client_optional',
		'client_and_server',
		'client_or_server',
		'client_or_server_prefers_both',
	],
}

/** The section of "Depends on" (a modpack's "Included content"): the project picked, by id. */
export const DEPENDS_ON = 'compatible_dependency_project_ids'

export type DependencyType = 'required' | 'optional' | 'embedded'

export const DEPENDENCY_TYPES: ReadonlyArray<DependencyType> = ['required', 'optional', 'embedded']

const DEPENDENCY_FIELDS: Readonly<Record<DependencyType, string>> = {
	required: 'required_dependency_project_ids',
	optional: 'optional_dependency_project_ids',
	embedded: 'embedded_dependency_project_ids',
}

/** A dependency pick's `option`: `required,optional:<project id>`, or a bare id for a modpack's. */
export const formatDependencyOption = (projectId: string, types: ReadonlyArray<DependencyType>) =>
	`${types.join(',')}:${projectId}`

export const parseDependencyOption = (
	option: string,
): { readonly projectId: string; readonly types: ReadonlyArray<DependencyType> } => {
	const split = option.indexOf(':')
	const types = (split < 0 ? [] : option.slice(0, split).split(',')).filter(
		(type): type is DependencyType => DEPENDENCY_TYPES.some((known) => known === type),
	)
	return types.length === 0 || split < 0
		? { projectId: option, types: ['required'] }
		: { projectId: option.slice(split + 1), types }
}

/** What a link's `dep` value picks: `ID`, `kinds:ID`, or `ID!=` form to leave one out, as the old App read it. */
export const linkedDependency = (value: string): FilterValue => {
	const negative = !value.includes(':') && value.includes('!=')
	return {
		type: DEPENDS_ON,
		option: value.replace('!=', ':'),
		...(negative ? { negative } : {}),
	}
}

/** A value in a v3 filter expression, quoted the way Modrinth's search reads it. */
const quoted = (value: string) => `\`${value}\``

/** `field = value`, or `field IN [...]` for alternatives. */
export const anyOf = (field: string, values: ReadonlyArray<string>) =>
	values.length === 1
		? `${field} = ${quoted(values[0]!)}`
		: `${field} IN [${values.map(quoted).join(', ')}]`

/** `field NOT IN [...]`, for the options left out. */
const noneOf = (field: string, values: ReadonlyArray<string>) =>
	values.length === 0 ? [] : [`${field} NOT IN [${values.map(quoted).join(', ')}]`]

/** The project types the Advanced section can leave out. */
const EXCLUDABLE_TYPES = new Set(Object.values(PROJECT_TYPE_EXCLUSIONS).flat())

/** Modrinth's v3 filter clauses for the picked options: a group's options are alternatives. */
export const clausesOf = (
	selected: ReadonlyArray<FilterValue>,
	projectType?: string,
): Array<string> => {
	const included = selected.filter((s) => !s.negative)
	const excluded = selected.filter((s) => s.negative)
	const optionsOf = (list: ReadonlyArray<FilterValue>, match: (type: string) => boolean) =>
		list.filter((s) => match(s.type)).map((s) => s.option)
	const versions = optionsOf(included, (type) => type === 'game_version')
	const loaders = optionsOf(included, (type) => type === 'loader')
	const resolutions = optionsOf(included, (type) => type === 'category:resolutions')
	const categories = optionsOf(
		included,
		(type) => type.startsWith('category:') && type !== 'category:resolutions',
	)
	const environments = optionsOf(included, (type) => type === 'environment')
	const client = environments.includes('client')
	const server = environments.includes('server')
	const advanced = optionsOf(excluded, (type) => type === 'advanced')
	const alternatives = [...loaders, ...resolutions]
	// A modpack asks for what it includes; any other type, for what it depends on, by kind.
	const dependencies = selected
		.filter((s) => s.type === DEPENDS_ON)
		.map((s) => {
			const { projectId, types } = parseDependencyOption(s.option)
			const fields =
				projectType === 'modpack' ? [DEPENDS_ON] : types.map((type) => DEPENDENCY_FIELDS[type])
			const clauses = fields.map(
				(field) => `${field} ${s.negative ? '!=' : '='} ${quoted(projectId)}`,
			)
			return clauses.length === 1 ? clauses[0]! : `(${clauses.join(s.negative ? ' AND ' : ' OR ')})`
		})
	return [
		...dependencies,
		...(versions.length === 0 ? [] : [anyOf('game_versions', versions)]),
		...(alternatives.length === 0 ? [] : [anyOf('categories', alternatives)]),
		...categories.map((category) => anyOf('categories', [category])),
		...noneOf(
			'categories',
			optionsOf(excluded, (type) => type === 'loader' || type.startsWith('category:')),
		),
		...(client || server
			? [
					anyOf(
						'environment',
						ENVIRONMENTS[client && server ? 'both' : client ? 'client' : 'server'],
					),
				]
			: []),
		...(included.some((s) => s.type === 'license' && s.option === 'open_source')
			? ['open_source = true']
			: []),
		...noneOf('open_source', excluded.some((s) => s.type === 'license') ? ['true'] : []),
		...noneOf(
			'disclosure_types',
			advanced.filter((option) => !EXCLUDABLE_TYPES.has(option)),
		),
		...noneOf(
			'all_project_types',
			advanced.filter((option) => EXCLUDABLE_TYPES.has(option)),
		),
	]
}

/**
 * Settles the options a link named by their old query value (`categories:fabric`, or
 * `categories!=fabric`) into the sections they belong to. Tags decide which section that is, so
 * until they load the values wait as they are; one no section lists is dropped.
 */
export const settle = (
	selected: ReadonlyArray<FilterValue>,
	projectType: string,
	tags:
		| { readonly categories: ReadonlyArray<Category>; readonly loaders: ReadonlyArray<Loader> }
		| undefined,
): ReadonlyArray<FilterValue> => {
	if (tags === undefined) return selected
	const categoryType = projectType === 'datapack' ? 'mod' : projectType
	return selected.flatMap((value): Array<FilterValue> => {
		if (value.type !== LINKED) return [value]
		const negative = value.option.startsWith('categories!=')
		const name = value.option.replace(/^categories(:|!=)/, '')
		const loader = tags.loaders.some(
			(l) => l.name === name && l.supportedProjectTypes.includes(projectType),
		)
		const category = tags.categories.find((c) => c.name === name && c.projectType === categoryType)
		const type = loader ? 'loader' : category ? `category:${category.header}` : undefined
		return type === undefined ? [] : [{ type, option: name, ...(negative ? { negative } : {}) }]
	})
}

/** The `type` of an option a link named, until `settle` files it in a section. */
export const LINKED = 'linked'

/** The label of a picked option, for its pill. */
export const optionLabel = (groups: ReadonlyArray<FilterGroup>, value: FilterValue) => {
	const find = (options: ReadonlyArray<FilterOption>): string | undefined => {
		for (const option of options) {
			if (option.id === value.option) return option.label
			const nested = find(option.subOptions ?? [])
			if (nested !== undefined) return nested
		}
		return undefined
	}
	return find(groups.find((g) => g.id === value.type)?.options ?? []) ?? value.option
}

const buttonClass =
	'button-animation flex flex-col gap-1 px-3 py-3 w-full bg-transparent cursor-pointer border-none hover:bg-button-bg'

/**
 * One option: a button that picks it, one that excludes it where the section allows, and one that
 * shows the options under it. Hovering or focusing the row shows the buttons.
 */
const OptionRow = <M>(
	h: Html.H<M>,
	{
		intl,
		group,
		option,
		state,
		expanded,
		onToggle,
		onExpand,
		nested,
	}: {
		readonly intl: VIntl
		readonly group: FilterGroup
		readonly option: FilterOption
		readonly state: 'included' | 'excluded' | undefined
		readonly expanded: boolean
		readonly onToggle: (option: string, negative: boolean) => M
		readonly onExpand: (option: string) => M
		/** An option under another one has no options of its own. */
		readonly nested?: boolean
	},
) => {
	const included = state === 'included'
	const excluded = state === 'excluded'
	const primaryExclude = group.modes === 'exclude'
	const canExclude = group.modes === 'both' && !excluded
	const hasSub = !nested && (option.subOptions?.length ?? 0) > 0
	const rowKey = `${group.id}:${option.id}`
	return h.div
		.key(option.id)
		.class('search-filter-option group flex gap-1 items-center')
		.children(
			h.button
				.attr('type', 'button')
				.class(
					'flex border-none cursor-pointer flex-1 min-w-0 items-center gap-2 truncate rounded-xl px-2 py-2 [@media(hover:hover)]:py-1 text-sm font-semibold transition-all hover:text-contrast focus-visible:text-contrast active:scale-[0.98]',
					included
						? 'bg-brand-highlight text-contrast hover:brightness-125'
						: excluded
							? 'bg-highlight-red text-contrast hover:brightness-125'
							: 'bg-transparent text-secondary hover:bg-button-bg focus-visible:bg-button-bg [&>svg.check-icon]:hover:text-brand [&>svg.check-icon]:focus-visible:text-brand [&>svg.ban-icon]:hover:text-red [&>svg.ban-icon]:focus-visible:text-red',
				)
				.on('click', onToggle(option.id, primaryExclude))
				.children(
					option.icon &&
						h.span
							.class('inline-flex items-center justify-center shrink-0 h-4 w-4')
							.style(option.color === undefined ? {} : { color: option.color })
							.children(option.icon(h).class('h-4 w-4')),
					h.span
						.class('truncate text-sm')
						.style(option.color === undefined ? {} : { color: option.color })
						.children(option.label),
					excluded || primaryExclude
						? BanIcon(h).class(
								'filter-action-icon ban-icon ml-auto h-4 w-4 shrink-0 transition-opacity group-hover:opacity-100 group-has-[button:focus-visible]:opacity-100',
								!excluded && '[@media(hover:hover)]:opacity-0',
							)
						: CheckIcon(h).class(
								'filter-action-icon check-icon ml-auto h-4 w-4 shrink-0 transition-opacity group-hover:opacity-100 group-has-[button:focus-visible]:opacity-100',
								!included && '[@media(hover:hover)]:opacity-0',
							),
				),
			canExclude &&
				h.div
					.key('divider')
					.class(
						'w-px h-[1.75rem] bg-button-bg [@media(hover:hover)]:contents',
						included && 'opacity-0',
					),
			canExclude &&
				Tooltip(h, {
					key: `exclude:${rowKey}`,
					text: intl.formatMessage(messages.exclude),
					trigger: h.button
						.attr('type', 'button')
						.class(
							'flex border-none cursor-pointer items-center justify-center gap-2 rounded-xl bg-transparent px-2 py-1 text-sm font-semibold text-secondary [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-has-[button:focus-visible]:opacity-100 transition-all hover:bg-button-bg hover:text-red focus-visible:bg-button-bg focus-visible:text-red active:scale-[0.96]',
						)
						.on('click', onToggle(option.id, true))
						.children(BanIcon(h).class('filter-action-icon h-4 w-4')),
				}),
			hasSub &&
				Tooltip(h, {
					key: `expand:${rowKey}`,
					text: intl.formatMessage(expanded ? messages.collapse : messages.expand),
					trigger: h.button
						.attr('type', 'button')
						.attr('aria-expanded', expanded ? 'true' : 'false')
						.class(
							'flex border-none cursor-pointer items-center justify-center gap-2 rounded-xl bg-transparent px-2 py-1 text-sm font-semibold text-secondary transition-all hover:bg-button-bg hover:text-contrast focus-visible:bg-button-bg focus-visible:text-contrast active:scale-[0.96]',
						)
						.on('click', onExpand(option.id))
						.children(
							DropdownIcon(h).class(
								'h-4 w-4 transition-transform duration-200',
								expanded && 'rotate-180',
							),
						),
				}),
		)
}

/**
 * One collapsible section of options. `locked` replaces the options with "provided by the
 * instance" and an unlock button. `summary` shows the picked options while it is closed.
 */
export const FilterSection = <M>(
	h: Html.H<M>,
	{
		intl,
		group,
		selected,
		expanded,
		open,
		locked,
		provided,
		allVersions,
		query,
		showMore,
		onQuery,
		onShowMore,
		onToggle,
		onExpand,
		onOpened,
		onClosed,
		onUnlock,
		onSync,
		content,
	}: {
		readonly intl: VIntl
		readonly group: FilterGroup
		/** What is picked in this section. */
		readonly selected: ReadonlyArray<FilterValue>
		/** The options whose sub-options are showing. */
		readonly expanded: ReadonlyArray<string>
		readonly open: boolean
		readonly locked: boolean
		/** The label of the option a locked section is fixed to. */
		readonly provided?: string | undefined
		/** The "Show all versions" checkbox, for a game version section. */
		readonly allVersions?: { readonly value: boolean; readonly onInput: (value: boolean) => M }
		/** What the search box holds, for a searchable section. */
		readonly query: string
		/** An expandable section lists all its options, not only its defaults. */
		readonly showMore: boolean
		readonly onQuery: (query: string) => M
		readonly onShowMore: M
		readonly onToggle: (option: string, negative: boolean) => M
		readonly onExpand: (option: string) => M
		readonly onOpened: M
		readonly onClosed: M
		readonly onUnlock: M
		/** Locks an unlocked section to the instance again, for a section the instance provides. */
		readonly onSync?: M | undefined
		/** Fills the section in place of its options, as "Depends on" does. */
		readonly content?: View.Content<M, never> | undefined
	},
) => {
	const label = (id: string) => optionLabel([group], { type: group.id, option: id })
	const stateOf = (id: string) => {
		const found = selected.find((s) => s.option === id)
		return found === undefined ? undefined : found.negative ? 'excluded' : 'included'
	}
	const needle = query.toLowerCase()
	const picked = (option: FilterOption): boolean =>
		stateOf(option.id) !== undefined || (option.subOptions ?? []).some(picked)
	const visible = group.options
		.filter(
			(option) =>
				((needle === '' || option.label.toLowerCase().includes(needle)) &&
					(group.defaults === undefined || showMore || group.defaults.includes(option.id))) ||
				picked(option),
		)
		.sort(
			(a, b) =>
				Number(group.defaults?.includes(b.id) ?? false) -
				Number(group.defaults?.includes(a.id) ?? false),
		)
	const scrollable = group.scrollable === true && visible.length >= 10
	const rows = h.div
		.key('options')
		.class('ml-2 mr-3 flex flex-col gap-1')
		.children(
			visible.flatMap((option) => [
				OptionRow(h, {
					intl,
					group,
					option,
					state: stateOf(option.id),
					expanded: expanded.includes(option.id),
					onToggle,
					onExpand,
				}),
				(expanded.includes(option.id) || picked(option)) &&
					(option.subOptions?.length ?? 0) > 0 &&
					h.div
						.key(`sub:${option.id}`)
						.class('ml-4 flex flex-col gap-1')
						.children(
							(option.subOptions ?? []).map((sub) =>
								OptionRow(h, {
									intl,
									group,
									option: sub,
									state: stateOf(sub.id),
									expanded: false,
									onToggle,
									onExpand,
									nested: true,
								}),
							),
						),
			]),
			visible.length === 0 &&
				h.p
					.key('none')
					.class('offline text-center text-sm')
					.children(intl.formatMessage(messages.noResults)),
			group.defaults !== undefined &&
				h.button
					.key('more')
					.attr('type', 'button')
					.class(
						'flex bg-transparent text-secondary border-none cursor-pointer !w-full items-center gap-2 truncate rounded-xl px-2 py-1 text-sm font-semibold transition-all hover:text-contrast focus-visible:text-contrast active:scale-[0.98]',
					)
					.on('click', onShowMore)
					.children(
						DropdownIcon(h).class('h-4 w-4 transition-transform', showMore && 'rotate-180'),
						h.span
							.class('truncate text-sm')
							.children(intl.formatMessage(showMore ? messages.showFewer : messages.showMore)),
					),
		)
	const pill = (id: string, text: string, ban: boolean) =>
		h.div
			.key(`${ban ? 'ban' : 'pick'}:${id}`)
			.class(
				'flex gap-1 text-xs bg-button-bg px-2 py-0.5 rounded-full font-bold text-secondary w-fit shrink-0 items-center',
			)
			.children(ban && BanIcon(h).class('text-brand-red'), text)
	return Accordion(h, {
		key: `filter:${group.id}`,
		props: {
			openByDefault: open,
			hasButton: true,
			class:
				'border-0 border-b border-solid border-(--brand-gradient-border) last:border-b-0 [&:first-child>button]:pt-4',
			buttonClass,
			contentClass: 'mt-2 mb-3',
		},
		onEmit: { OnOpen: () => onOpened, OnClose: () => onClosed },
		slots: {
			button: h.div
				.class('flex items-center gap-1 w-full text-contrast')
				.children(
					h.h3.class('text-base m-0').children(group.title),
					DropdownIcon(h).class(
						'ml-auto size-5 transition-transform duration-300 shrink-0 text-primary',
						open && 'rotate-180',
					),
				),
			summary:
				(locked && provided !== undefined) ||
				(!open && selected.length > 0 && group.id !== DEPENDS_ON)
					? h.div
							.class('flex gap-1 flex-wrap')
							.children(
								locked
									? [pill('provided', provided ?? '', false)]
									: [
											...selected
												.filter((s) => !s.negative)
												.map((s) => pill(s.option, label(s.option), false)),
											...selected
												.filter((s) => s.negative)
												.map((s) => pill(s.option, label(s.option), true)),
										],
							)
					: undefined,
			body: locked
				? h.div
						.class('flex flex-col gap-2 p-3 border-dashed border-2 rounded-2xl border-divider')
						.children(
							h.p
								.class('m-0 font-bold items-center')
								.children(
									intl.formatMessage(
										group.id === 'game_version'
											? messages.lockedGameVersion
											: messages.lockedLoader,
									),
								),
							h.p
								.class('m-0 text-secondary text-sm')
								.children(intl.formatMessage(messages.lockedDescription)),
							Button(h)
								.class('w-fit')
								.on('click', onUnlock)
								.children(LockOpenIcon(h), intl.formatMessage(messages.unlock)),
						)
				: content !== undefined
					? h.div.class('mx-2 flex flex-col').children(content)
					: h.div.class('flex flex-col').children(
							group.searchable === true &&
								Input(h, {
									key: `search:${group.id}`,
									value: query,
									onInput: (value) => onQuery(String(value ?? '')),
									onClear: onQuery(''),
									icon: SearchIcon,
									type: 'text',
									placeholder: intl.formatMessage(messages.searchPlaceholder),
									autocomplete: 'off',
									clearable: true,
									size: 'small',
									appearance: 'button',
									wrapperClass: 'mx-2 my-1 w-[calc(100%-1rem)]',
								}),
							scrollable
								? ScrollablePanel(h, {
										key: `panel:${group.id}`,
										props: { class: 'h-[16rem]' },
										slots: { default: rows },
									})
								: rows,
							allVersions !== undefined &&
								h.div
									.key('all-versions')
									.class('ml-2 mr-3')
									.children(
										Checkbox(h, {
											key: `all-versions:${group.id}`,
											class: 'mx-2',
											value: allVersions.value,
											onInput: allVersions.onInput,
											label: intl.formatMessage(messages.allVersions),
										}),
									),
							onSync !== undefined &&
								h.div
									.key('sync')
									.class('mt-2 ml-3 mr-4')
									.children(
										Button(h)
											.class('w-fit')
											.on('click', onSync)
											.children(UpdatedIcon(h), intl.formatMessage(messages.sync)),
									),
						),
		},
	})
}

/** "Hide content already installed", for browsing into an instance. */
export const HideInstalled = <M>(
	h: Html.H<M>,
	{
		intl,
		label,
		value,
		onInput,
	}: {
		readonly intl: VIntl
		readonly label?: string | undefined
		readonly value: boolean
		readonly onInput: (value: boolean) => M
	},
) =>
	h.div
		.class(
			'flex flex-col gap-3 border-0 border-b border-solid p-4 border-(--brand-gradient-border)',
		)
		.children(
			h.label
				.class('flex cursor-pointer items-center justify-between gap-3 text-contrast font-medium')
				.children(
					label ?? intl.formatMessage(commonMessages.hideInstalledContentLabel),
					Toggle(h, { key: 'hide-installed', value, onInput, small: true }),
				),
		)
