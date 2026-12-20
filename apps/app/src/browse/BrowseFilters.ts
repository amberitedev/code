import type { Category, GameVersion, Loader } from '@amberite/contracts/modrinth'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { getCategoryIcon, getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import {
	getCategoryHeaderMessage,
	getCategoryMessage,
	getLoaderMessage,
} from '@amberite/ui/utils/tag-messages'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import {
	SERVER_CATEGORY_ICON_MAP,
	SERVER_LANGUAGES,
	SERVER_REGIONS,
} from '@amberite/ui/utils/server-search'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import type { Html } from 'effect/ui/html'

export type FilterValue = { readonly type: string; readonly option: string }

export interface FilterGroup {
	readonly id: string
	readonly title: string
	readonly options: ReadonlyArray<{
		readonly id: string
		readonly label: string
		readonly icon: Icon | undefined
		readonly color: string | undefined
	}>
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
})

/** The loaders each project type can be filtered by. */
const LOADER_TYPES = ['mod', 'modpack', 'shader'] as const

/** Category headers in the order Modrinth lists them; any other follows. */
const HEADER_ORDER = ['categories', 'features', 'performance impact', 'resolutions']

/** The filter sections the sidebar shows for a project type: version, loader, then categories. */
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
	const loaders = LOADER_TYPES.some((type) => type === projectType)
		? tags.loaders.filter((loader) => loader.supportedProjectTypes.includes(projectType))
		: []
	const headers = [
		...new Set(tags.categories.filter((c) => c.projectType === categoryType).map((c) => c.header)),
	].sort((a, b) => HEADER_ORDER.indexOf(a) - HEADER_ORDER.indexOf(b))
	return [
		{
			id: 'game_version',
			title: intl.formatMessage(messages.gameVersion),
			options: tags.gameVersions
				.filter((version) => version.versionType === 'release')
				.map((version) => ({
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
				options: tags.categories
					.filter((c) => c.projectType === categoryType && c.header === header)
					.map((c) => {
						const label = getCategoryMessage(c.name)
						return {
							id: c.name,
							label: label ? intl.formatMessage(label) : c.name,
							icon: getCategoryIcon(c.name),
							color: undefined,
						}
					}),
			}
		}),
		...(projectType === 'mod' || projectType === 'modpack'
			? [
					{
						id: 'environment',
						title: intl.formatMessage(messages.environment),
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
	]
}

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
): ReadonlyArray<FilterGroup> => {
	const option = (id: string, label: string, icon?: Icon) => ({
		id,
		label,
		icon,
		color: undefined,
	})
	return [
		{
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
				id: `server_category_${header}`,
				title: message ? intl.formatMessage(message) : header,
				options: tags.categories
					.filter((c) => c.projectType === 'minecraft_java_server' && c.header === header)
					.map((c) => {
						const label = getCategoryMessage(c.name)
						return option(
							c.name,
							label ? intl.formatMessage(label) : c.name,
							getCategoryIcon(SERVER_CATEGORY_ICON_MAP[c.name] ?? c.name),
						)
					})
					.sort(
						(a, b) =>
							Number(b.id === 'pokemon') - Number(a.id === 'pokemon') ||
							a.label.localeCompare(b.label, intl.locale, { numeric: true }),
					),
			}
		}),
		{
			id: 'server_game_version',
			title: intl.formatMessage(messages.gameVersion),
			options: tags.gameVersions
				.filter((version) => version.versionType === 'release')
				.map((version) => option(version.version, version.version)),
		},
		{
			id: 'server_region',
			title: intl.formatMessage(messages.region),
			options: Object.entries(SERVER_REGIONS)
				.map(([code, name]) => option(code, intl.formatMessage(name)))
				.sort((a, b) => a.label.localeCompare(b.label, intl.locale)),
		},
		{
			id: 'server_language',
			title: intl.formatMessage(messages.language),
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

/** A value in a v3 filter expression, quoted the way Modrinth's search reads it. */
const quoted = (value: string) => `\`${value}\``

/** `field = value`, or `field IN [...]` for alternatives. */
export const anyOf = (field: string, values: ReadonlyArray<string>) =>
	values.length === 1
		? `${field} = ${quoted(values[0]!)}`
		: `${field} IN [${values.map(quoted).join(', ')}]`

/** Modrinth's v3 filter clauses for the picked options: a group's options are alternatives. */
export const clausesOf = (selected: ReadonlyArray<FilterValue>): Array<string> => {
	const versions = selected.filter((s) => s.type === 'game_version').map((s) => s.option)
	const loaders = selected.filter((s) => s.type === 'loader').map((s) => s.option)
	const categories = selected.filter((s) => s.type.startsWith('category:')).map((s) => s.option)
	const environments = selected.filter((s) => s.type === 'environment').map((s) => s.option)
	const client = environments.includes('client')
	const server = environments.includes('server')
	return [
		...(versions.length === 0 ? [] : [anyOf('game_versions', versions)]),
		...(loaders.length === 0 ? [] : [anyOf('categories', loaders)]),
		...categories.map((category) => anyOf('categories', [category])),
		...(client || server
			? [
					anyOf(
						'environment',
						ENVIRONMENTS[client && server ? 'both' : client ? 'client' : 'server'],
					),
				]
			: []),
		...(selected.some((s) => s.type === 'license' && s.option === 'open_source')
			? ['open_source = true']
			: []),
	]
}

/** The label of a picked option, for its pill. */
export const optionLabel = (groups: ReadonlyArray<FilterGroup>, value: FilterValue) =>
	groups.find((g) => g.id === value.type)?.options.find((o) => o.id === value.option)?.label ??
	value.option

const buttonClass =
	'button-animation flex flex-col gap-1 px-3 py-3 w-full bg-transparent cursor-pointer border-none hover:bg-button-bg'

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
		open,
		locked,
		provided,
		onToggle,
		onOpened,
		onClosed,
		onUnlock,
	}: {
		readonly intl: VIntl
		readonly group: FilterGroup
		readonly selected: ReadonlyArray<string>
		readonly open: boolean
		readonly locked: boolean
		/** The label of the option a locked section is fixed to. */
		readonly provided?: string | undefined
		readonly onToggle: (option: string) => M
		readonly onOpened: M
		readonly onClosed: M
		readonly onUnlock: M
	},
) =>
	Accordion(h, {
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
				(locked && provided !== undefined) || (!open && selected.length > 0)
					? h.div.class('flex gap-1 flex-wrap').children(
							(locked ? [provided ?? ''] : selected).map((id) =>
								h.div
									.key(id)
									.class(
										'flex gap-1 text-xs bg-button-bg px-2 py-0.5 rounded-full font-bold text-secondary w-fit shrink-0 items-center',
									)
									.children(locked ? id : (group.options.find((o) => o.id === id)?.label ?? id)),
							),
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
				: h.div.class('ml-2 mr-3 flex flex-col gap-1').children(
						group.options.map((option) => {
							const included = selected.includes(option.id)
							return h.button
								.key(option.id)
								.attr('type', 'button')
								.class(
									'flex border-none cursor-pointer w-full min-w-0 items-center gap-2 truncate rounded-xl px-2 py-1 text-sm font-semibold transition-all hover:text-contrast active:scale-[0.98]',
									included
										? 'bg-brand-highlight text-contrast'
										: 'bg-transparent text-secondary hover:bg-button-bg',
								)
								.on('click', onToggle(option.id))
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
									included && CheckIcon(h).class('ml-auto h-4 w-4 shrink-0'),
								)
						}),
					),
		},
	})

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
