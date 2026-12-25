import type { Category, GameVersion, Loader } from '@amberite/contracts/modrinth'
import { sortedCategories } from '@amberite/shared/categories'
import { getCategoryIcon, getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import {
	defineMessages,
	LOCALES,
	type MessageDescriptor,
	type VIntl,
} from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import {
	DEFAULT_MOD_LOADERS,
	DEFAULT_PLUGIN_LOADERS,
	DEFAULT_SHADER_LOADERS,
	formatCategory,
	getCategoryHeaderMessage,
	getLoaderMessage,
} from '@amberite/ui/utils/tag-messages'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import {
	disclosureAiUsageMessages,
	disclosureTelemetryConsentMessages,
	fileTypeMessages,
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
import BrainCogIcon from '@modrinth/assets/icons/brain-cog.svg?view'
import CircleDollarSignIcon from '@modrinth/assets/icons/circle-dollar-sign.svg?view'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import FilePlusIcon from '@modrinth/assets/icons/file-plus.svg?view'
import GitForkIcon from '@modrinth/assets/icons/git-fork.svg?view'
import MegaphoneIcon from '@modrinth/assets/icons/megaphone.svg?view'
import MonitorCogIcon from '@modrinth/assets/icons/monitor-cog.svg?view'
import RadioTowerIcon from '@modrinth/assets/icons/radio-tower.svg?view'
import ScaleIcon from '@modrinth/assets/icons/scale.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import * as Schema from 'effect/Schema'

/** A picked option; `negative` excludes it instead. */
export type FilterValue = {
	readonly type: string
	readonly option: string
	readonly negative?: boolean | undefined
}

interface FilterOption {
	readonly id: string
	readonly label: string
	readonly icon: Icon | undefined
	readonly color: string | undefined
	/** Only found by searching with "Show all versions" on, such as a snapshot. */
	readonly hidden?: boolean
	/** Narrower options. Picking this one stands for all of them. */
	readonly subOptions?: ReadonlyArray<FilterOption>
}

export interface FilterGroup {
	readonly id: string
	readonly title: string
	/** Where the sidebar puts it, between dividers. */
	readonly part: 'compatibility' | 'content' | 'advanced'
	/** How its options show: chips, chips that unfold, a searchable list, or picked projects. */
	readonly kind: 'chips' | 'nested' | 'select' | 'project'
	/** What its options can do: be picked, be excluded, or both. */
	readonly modes: 'include' | 'both' | 'exclude'
	/** A searchable list sits in even columns, where a shift-click picks a range. */
	readonly grid?: boolean
	/** The options shown before "Show more", in place of the first few. */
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
	projectDetails: { id: 'search.filter_type.project_details', defaultMessage: 'Project details' },
	additionalFiles: { id: 'search.filter_type.file_types', defaultMessage: 'Additional files' },
	serverType: { id: 'search.filter_type.server_content_type', defaultMessage: 'Type' },
	vanilla: { id: 'search.server_content_type.vanilla', defaultMessage: 'Vanilla' },
	modded: { id: 'search.server_content_type.modpack', defaultMessage: 'Modded' },
	region: { id: 'search.filter_type.server_region', defaultMessage: 'Region' },
	language: { id: 'search.filter_type.server_language', defaultMessage: 'Language' },
	status: { id: 'search.filter_type.server_status', defaultMessage: 'Status' },
	online: { id: 'project.server.status.online', defaultMessage: 'Online' },
	offline: { id: 'project.server.status.offline', defaultMessage: 'Offline' },
	openSource: {
		id: 'search.filter_type.license.osi_approved',
		defaultMessage: 'OSI-approved license',
	},
	dependsOn: {
		id: 'search.filter_type.compatible_dependency_project_ids',
		defaultMessage: 'Depends on',
	},
	includedContent: {
		id: 'search.filter_type.included_content',
		defaultMessage: 'Included content',
	},
	disclosures: { id: 'search.filter_type.disclosures', defaultMessage: 'Disclosures' },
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
				title: intl.formatMessage(messages.disclosures),
				part: 'advanced' as const,
				kind: 'nested' as const,
				modes: 'exclude' as const,
				options,
			}
}

/** The kinds of extra file a version can carry, with the project types that carry them. */
const ADDITIONAL_FILE_TYPES = [
	{ id: 'required-resource-pack', projectTypes: ['datapack'] },
	{ id: 'optional-resource-pack', projectTypes: ['datapack'] },
	{ id: 'sources-jar', projectTypes: ['mod', 'plugin'] },
	{ id: 'dev-jar', projectTypes: ['mod', 'plugin'] },
	{ id: 'javadoc-jar', projectTypes: ['mod', 'plugin'] },
	{ id: 'signature', projectTypes: undefined },
] as const

const additionalFileTypes = (projectType: string | undefined) =>
	ADDITIONAL_FILE_TYPES.filter(
		({ projectTypes }) =>
			projectType === undefined ||
			projectTypes === undefined ||
			projectTypes.some((type) => type === projectType),
	).map(({ id }) => id)

/** These run plugins on a proxy, which none of our servers is. */
const PROXIES = ['bungeecord', 'velocity', 'waterfall', 'geyser']

/** The loaders a project type can be filtered by. A mod's leave out those that also run plugins or data packs. */
const loadersFor = (loaders: ReadonlyArray<Loader>, projectType: string) =>
	['mod', 'plugin', 'modpack', 'shader'].includes(projectType)
		? loaders.filter(
				({ name, supportedProjectTypes: types }) =>
					types.includes(projectType) &&
					!PROXIES.includes(name) &&
					(projectType !== 'mod' || !(types.includes('plugin') || types.includes('datapack'))),
			)
		: []

const versionOptions = (gameVersions: ReadonlyArray<GameVersion>) =>
	gameVersions.map((version) => ({
		id: version.version,
		label: version.version,
		icon: undefined,
		color: undefined,
		hidden: version.versionType !== 'release',
	}))

/** A project type's categories in Modrinth's order. */
const categoriesOf = (intl: VIntl, categories: ReadonlyArray<Category>, projectType: string) =>
	sortedCategories(
		categories.filter((c) => c.projectType === projectType),
		(name) => formatCategory(intl.formatMessage, name),
		intl.locale,
	)

/** The filter sections the sidebar shows for a project type, in Modrinth's order. */
export const filterGroups = (
	intl: VIntl,
	projectType: string,
	tags: {
		readonly categories: ReadonlyArray<Category>
		readonly loaders: ReadonlyArray<Loader>
		readonly gameVersions: ReadonlyArray<GameVersion>
	},
): ReadonlyArray<FilterGroup> => {
	// Modrinth files a data pack's categories under mods.
	const categoryType = projectType === 'datapack' ? 'mod' : projectType
	const loaders = loadersFor(tags.loaders, projectType)
	const advanced = advancedGroup(intl, projectType)
	const categories = categoriesOf(intl, tags.categories, categoryType)
	const headers = [...new Set(categories.map((c) => c.header))]
	return [
		{
			id: 'game_version',
			title: intl.formatMessage(messages.gameVersion),
			part: 'compatibility' as const,
			kind: 'select' as const,
			modes: 'include' as const,
			grid: true,
			options: versionOptions(tags.gameVersions),
		},
		...(loaders.length === 0
			? []
			: [
					{
						id: 'loader',
						title: intl.formatMessage(messages.loader),
						part: 'compatibility' as const,
						kind: 'chips' as const,
						modes: 'both' as const,
						...(projectType === 'mod'
							? { defaults: DEFAULT_MOD_LOADERS }
							: projectType === 'plugin'
								? { defaults: DEFAULT_PLUGIN_LOADERS }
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
		...(projectType === 'mod' || projectType === 'modpack'
			? [
					{
						id: 'environment',
						title: intl.formatMessage(messages.environment),
						part: 'compatibility' as const,
						kind: 'chips' as const,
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
		...headers.map((header) => {
			const message = getCategoryHeaderMessage(header)
			return {
				id: `category:${header}`,
				title: message ? intl.formatMessage(message) : header,
				part: 'content' as const,
				kind: 'chips' as const,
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
		{
			id: DEPENDS_ON,
			title: intl.formatMessage(
				projectType === 'modpack' ? messages.includedContent : messages.dependsOn,
			),
			part: 'content' as const,
			kind: 'project' as const,
			modes: 'include' as const,
			options: [],
		},
		{
			id: 'license',
			title: intl.formatMessage(messages.projectDetails),
			part: 'advanced' as const,
			kind: 'nested' as const,
			modes: 'include' as const,
			options: [
				{
					id: 'open_source',
					label: intl.formatMessage(messages.openSource),
					icon: ScaleIcon,
					color: undefined,
				},
				{
					id: ADDITIONAL_FILES,
					label: intl.formatMessage(messages.additionalFiles),
					icon: FilePlusIcon,
					color: undefined,
					subOptions: additionalFileTypes(projectType).map((type) => ({
						id: type,
						label: intl.formatMessage(fileTypeMessages[type]),
						icon: undefined,
						color: undefined,
					})),
				},
			],
		},
		...(advanced === undefined ? [] : [advanced]),
	]
}

/** The "Project details" option that stands for every kind of extra file. */
const ADDITIONAL_FILES = 'additional_files'

/** The server types the filter sections for servers follow, in the old order. */
const SERVER_HEADERS = [
	'minecraft_server_features',
	'minecraft_server_gameplay',
	'minecraft_server_meta',
	'minecraft_server_community',
]

/** The code the Language section lists the user's own language under. */
const userLanguage = (locale: string) =>
	LOCALES.find((known) => known.code === locale)?.serverLanguageCode ?? locale.split('-')[0]

/** The filter sections the Servers tab shows, in Modrinth's order. */
export const serverFilterGroups = (
	intl: VIntl,
	tags: {
		readonly categories: ReadonlyArray<Category>
		readonly gameVersions: ReadonlyArray<GameVersion>
	},
): ReadonlyArray<FilterGroup> => {
	const option = (id: string, label: string, icon?: Icon) => ({
		id,
		label,
		icon,
		color: undefined,
	})
	const section = {
		part: 'content',
		kind: 'chips',
		modes: 'include',
	} as const
	const categories = categoriesOf(intl, tags.categories, 'minecraft_java_server')
	const advanced = advancedGroup(intl, 'server')
	const own = userLanguage(intl.locale)
	const languageRank = (id: string) => (id === 'en' ? 0 : id === own ? 1 : 2)
	return [
		{
			id: 'server_game_version',
			title: intl.formatMessage(messages.gameVersion),
			part: 'compatibility',
			kind: 'select',
			modes: 'include',
			grid: true,
			options: versionOptions(tags.gameVersions),
		},
		{
			...section,
			id: 'server_content_type',
			title: intl.formatMessage(messages.serverType),
			options: [
				option('vanilla', intl.formatMessage(messages.vanilla)),
				option('modpack', intl.formatMessage(messages.modded)),
			],
		},
		...SERVER_HEADERS.map((header) => {
			const message = getCategoryHeaderMessage(header)
			return {
				...section,
				id: `server_category_${header}`,
				title: message ? intl.formatMessage(message) : header,
				modes: 'both' as const,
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
			...section,
			id: 'server_region',
			title: intl.formatMessage(messages.region),
			modes: 'both',
			options: Object.entries(SERVER_REGIONS)
				.map(([code, name]) => option(code, intl.formatMessage(name)))
				.sort((a, b) => a.label.localeCompare(b.label, intl.locale)),
		},
		{
			...section,
			id: 'server_language',
			title: intl.formatMessage(messages.language),
			kind: 'select',
			options: Object.entries(SERVER_LANGUAGES)
				.map(([code, name]) => option(code, intl.formatMessage(name)))
				.sort(
					(a, b) =>
						languageRank(a.id) - languageRank(b.id) || a.label.localeCompare(b.label, intl.locale),
				),
		},
		{
			...section,
			id: 'server_status',
			title: intl.formatMessage(messages.status),
			options: [
				option('online', intl.formatMessage(messages.online)),
				option('offline', intl.formatMessage(messages.offline)),
			],
		},
		...(advanced === undefined ? [] : [advanced]),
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
		const picked = selected.filter((s) => s.type === type)
		const options = picked.filter((s) => !s.negative).map((s) => s.option)
		const excluded = picked.filter((s) => s.negative).map((s) => s.option)
		if (type === 'advanced') return noneOf('disclosure_types', excluded)
		if (type === 'server_status') {
			// Modrinth lists a server as online when its last ping answered.
			return options.length === 1
				? [`minecraft_java_server.ping.data ${options[0] === 'online' ? 'EXISTS' : 'NOT EXISTS'}`]
				: []
		}
		const field = type.startsWith('server_category_') ? 'categories' : SERVER_FIELDS[type]
		return field === undefined
			? []
			: [...(options.length === 0 ? [] : [anyOf(field, options)]), ...noneOf(field, excluded)]
	})
}

/**
 * The environments a client or server filter matches, as Modrinth's search names them. Its server
 * filter leaves out what needs both sides; `anyServer` is everything that runs on a server.
 */
export const ENVIRONMENTS = {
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
	anyServer: [
		'client_and_server',
		'server_only',
		'server_only_client_optional',
		'dedicated_server_only',
		'client_or_server',
		'client_or_server_prefers_both',
		'client_only_server_optional',
	],
}

/** Where content added to a server runs, in place of the client and server filter. */
export const SERVER_ENVIRONMENTS = ['server_and_player', 'server', 'player'] as const
export const ServerEnvironment = Schema.Literals(SERVER_ENVIRONMENTS)
export type ServerEnvironment = typeof ServerEnvironment.Type

const SERVER_ENVIRONMENT: Readonly<
	Record<
		ServerEnvironment,
		{ readonly runs: ReadonlyArray<string>; readonly types: ReadonlyArray<string> }
	>
> = {
	server_and_player: { runs: ENVIRONMENTS.both, types: ['mod'] },
	server: {
		runs: ['server_only', 'dedicated_server_only'],
		types: ['mod', 'plugin', 'datapack'],
	},
	player: { runs: ['client_only'], types: ['mod', 'resourcepack', 'shader'] },
}

/** Whether a project type has anything for `environment`. A modpack is not narrowed by it. */
export const fitsEnvironment = (environment: ServerEnvironment | null, projectType: string) =>
	environment === null ||
	projectType === 'modpack' ||
	SERVER_ENVIRONMENT[environment].types.includes(projectType)

/**
 * The environment clauses of a search for a server, or `undefined` where the picked filters say it.
 * Only what cannot leave singleplayer is left out unless `environment` asks for more.
 */
export const serverEnvironmentClauses = (
	projectType: string,
	environment: ServerEnvironment | null,
	setup: boolean,
) =>
	projectType === 'mod' && environment !== null
		? [anyOf('environment', SERVER_ENVIRONMENT[environment].runs)]
		: projectType === 'mod' || setup
			? noneOf('environment', ['singleplayer_only'])
			: undefined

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

/** What a link's `dep` value picks: `ID`, `kinds:ID`, or `kinds!=ID` to leave one out, as the old App wrote it. */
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
export const noneOf = (field: string, values: ReadonlyArray<string>) =>
	values.length === 0 ? [] : [`${field} NOT IN [${values.map(quoted).join(', ')}]`]

/** The project types the Advanced section can leave out. */
const EXCLUDABLE_TYPES = new Set(Object.values(PROJECT_TYPE_EXCLUSIONS).flat())

/**
 * Modrinth's v3 filter clauses for the picked options: a group's options are alternatives.
 * `environmentClauses` stand in for a picked environment.
 */
export const clausesOf = (
	selected: ReadonlyArray<FilterValue>,
	projectType?: string,
	environmentClauses?: ReadonlyArray<string>,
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
	const fileTypes = (list: ReadonlyArray<FilterValue>) => {
		const options = optionsOf(list, (type) => type === 'license')
		return additionalFileTypes(projectType).filter(
			(type) => options.includes(ADDITIONAL_FILES) || options.includes(type),
		)
	}
	const includedFiles = fileTypes(included)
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
		...(environmentClauses ??
			(client || server
				? [
						anyOf(
							'environment',
							ENVIRONMENTS[client && server ? 'both' : client ? 'client' : 'server'],
						),
					]
				: [])),
		...(included.some((s) => s.type === 'license' && s.option === 'open_source')
			? ['open_source = true']
			: []),
		...noneOf(
			'open_source',
			excluded.some((s) => s.type === 'license' && s.option === 'open_source') ? ['true'] : [],
		),
		...(includedFiles.length === 0 ? [] : [anyOf('file_types', includedFiles)]),
		...noneOf('file_types', fileTypes(excluded)),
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
		const loader = loadersFor(tags.loaders, projectType).some((l) => l.name === name)
		const category = tags.categories.find((c) => c.name === name && c.projectType === categoryType)
		const type = loader ? 'loader' : category ? `category:${category.header}` : undefined
		return type === undefined ? [] : [{ type, option: name, ...(negative ? { negative } : {}) }]
	})
}

/** The `type` of an option a link named, until `settle` files it in a section. */
export const LINKED = 'linked'

/** A filter the instance or server that content is added to decides, until it is unlocked. */
export const providedBy = (
	projectType: string,
	target:
		| {
				readonly gameVersion: string
				readonly loader: string
				/** The instance plays a server, so what goes in only has to run on the client. */
				readonly playsServer?: boolean
		  }
		| undefined,
): ReadonlyArray<FilterValue> => {
	if (target === undefined || projectType === 'server') return []
	if (projectType === 'shader')
		return target.loader === 'vanilla' ? [{ type: 'loader', option: 'vanilla' }] : []
	const fixesLoader =
		(projectType === 'mod' && ['fabric', 'forge', 'quilt', 'neoforge'].includes(target.loader)) ||
		(projectType === 'plugin' && ['paper', 'purpur'].includes(target.loader))
	return [
		{ type: 'game_version', option: target.gameVersion },
		...(fixesLoader ? [{ type: 'loader', option: target.loader }] : []),
		...(projectType === 'mod' && target.playsServer === true
			? [{ type: 'environment', option: 'client' }]
			: []),
	]
}

/** The filters in force: the picks, with what is provided in place of those in a locked section. */
export const inForce = (
	selected: ReadonlyArray<FilterValue>,
	provided: ReadonlyArray<FilterValue>,
	unlocked: ReadonlyArray<string>,
): ReadonlyArray<FilterValue> => {
	const locked = provided.filter(({ type }) => !unlocked.includes(type))
	return [...locked, ...selected.filter(({ type }) => !locked.some((each) => each.type === type))]
}
