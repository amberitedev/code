import './ProjectVersions.css'

import type { GameVersion, Version } from '@amberite/contracts/modrinth'
import {
	type GameVersionTag,
	getVersionGroupsForDisplay,
	type VersionDisplayGroup,
} from '@amberite/shared/projects'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { Pagination } from '@amberite/ui/components/base/Pagination'
import { Table } from '@amberite/ui/components/base/Table'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { VersionChannelButton } from '@amberite/ui/components/base/VersionChannelIndicator'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { MultiSelect } from '@amberite/ui/components/base/MultiSelect'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useCompactNumber } from '@amberite/ui/composables/format-number'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatTag } from '@amberite/ui/utils/tag-messages'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FilterIcon from '@modrinth/assets/icons/filter.svg?view'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	channel: { id: 'project.versions.filter.channel', defaultMessage: 'Channel' },
	noResults: { id: 'multi-select.no-results', defaultMessage: 'No results found' },
	selectedCount: {
		id: 'project.versions.filter.selected-count',
		defaultMessage: '{count, number} selected',
	},
	clearNamedFilter: {
		id: 'filter-bar.clear-named-filter',
		defaultMessage: 'Clear {name} filter',
	},
	toggleFilterTooltip: {
		id: 'project.versions.filter.toggle-tooltip',
		defaultMessage: 'Toggle filter for {filter}',
	},
	clientSideOnly: {
		id: 'project.settings.environment.client_only.title',
		defaultMessage: 'Client-side only',
	},
	serverSideOnly: {
		id: 'project.settings.environment.server_only.title',
		defaultMessage: 'Server-side only',
	},
	clientAndServer: {
		id: 'project.settings.environment.client_and_server.title',
		defaultMessage: 'Client and server',
	},
	singleplayerOnly: {
		id: 'project.settings.environment.singleplayer.title',
		defaultMessage: 'Singleplayer only',
	},
	environment: { id: 'project.settings.environment.title', defaultMessage: 'Environment' },
	clientSide: {
		id: 'project.about.compatibility.environments.client-side',
		defaultMessage: 'Client-side',
	},
	serverSide: {
		id: 'project.about.compatibility.environments.server-side',
		defaultMessage: 'Server-side',
	},
	dedicatedServersOnly: {
		id: 'project.about.compatibility.environments.dedicated-servers-only',
		defaultMessage: 'Dedicated servers only',
	},
	singleplayerTag: {
		id: 'project.about.compatibility.environments.singleplayer-only',
		defaultMessage: 'Singleplayer only',
	},
	singleplayer: {
		id: 'project.about.compatibility.environments.singleplayer',
		defaultMessage: 'Singleplayer',
	},
	clientAndServerTag: {
		id: 'project.about.compatibility.environments.client-and-server',
		defaultMessage: 'Client and server',
	},
	unknownEnvironment: { id: 'project.environment.tag.unknown', defaultMessage: 'Unknown' },
	notApplicable: { id: 'project.environment.tag.not-applicable', defaultMessage: 'N/A' },
	modloaderShort: { id: 'project.versions.platform.modloader.short', defaultMessage: 'ModLoader' },
	alreadyInstalled: {
		id: 'app.project.versions.already-installed',
		defaultMessage: 'Already installed',
	},
})

export type FilterType = 'channel' | 'gameVersion' | 'platform' | 'environment'
export type Filters = Readonly<Record<FilterType, ReadonlyArray<string>>>

export const NO_FILTERS: Filters = { channel: [], gameVersion: [], platform: [], environment: [] }

/** Versions shown per page, as the old table paged them. */
const PAGE_SIZE = 20
const MAX_GAME_VERSION_TAGS = 5
const MAX_PLATFORM_TAGS = 3
const CHANNEL_ORDER = ['release', 'beta', 'alpha']

// The tag list is long and the same array is read on every render, so its mapped form is kept.
const tagCache = new WeakMap<ReadonlyArray<GameVersion>, GameVersionTag[]>()
const tagsOf = (gameVersions: ReadonlyArray<GameVersion>) => {
	let tags = tagCache.get(gameVersions)
	if (tags === undefined) {
		tags = gameVersions.map((tag) => ({
			version: tag.version,
			version_type: tag.versionType,
			date: DateTime.formatIso(tag.date),
			major: tag.major,
		}))
		tagCache.set(gameVersions, tags)
	}
	return tags
}

/** The game version groups a project shows, such as `1.21.x`, for the sidebar. */
export const versionLabelsOf = (
	versions: ReadonlyArray<string>,
	gameVersions: ReadonlyArray<GameVersion>,
) => getVersionGroupsForDisplay([...versions], tagsOf(gameVersions)).map((group) => group.label)

type Row = Shown & {
	readonly id: string
	readonly groups: ReadonlyArray<VersionDisplayGroup>
} & Record<string, unknown>

/** What a version says about where it runs, and what a modpack's `.mrpack` runs on. */
export type VersionExtras = {
	readonly environment?: string | null | undefined
	readonly mrpackLoaders?: ReadonlyArray<string> | null | undefined
}

const ENVIRONMENT_FILTERS = ['client', 'server', 'client_and_server', 'singleplayer'] as const

const environmentFilterOf = (environment: string | null | undefined) => {
	switch (environment) {
		case 'client_only':
			return 'client'
		case 'server_only':
		case 'dedicated_server_only':
			return 'server'
		case 'client_and_server':
		case 'client_only_server_optional':
		case 'server_only_client_optional':
		case 'client_or_server':
		case 'client_or_server_prefers_both':
			return 'client_and_server'
		case 'singleplayer_only':
			return 'singleplayer'
		default:
			return undefined
	}
}

const environmentTagsOf = (environment: string | null | undefined) => {
	const client = { icon: ClientIcon }
	const server = { icon: ServerIcon }
	switch (environment) {
		case 'client_only':
			return [{ ...client, label: messages.clientSide }]
		case 'server_only':
			return [
				{ ...server, label: messages.serverSide },
				{ icon: UserIcon, label: messages.singleplayer },
			]
		case 'singleplayer_only':
			return [{ icon: UserIcon, label: messages.singleplayerTag }]
		case 'dedicated_server_only':
			return [{ ...server, label: messages.dedicatedServersOnly }]
		case 'client_and_server':
			return [{ ...client, label: messages.clientAndServerTag }]
		case 'client_only_server_optional':
			return [
				{ ...client, label: messages.clientSide },
				{ ...client, label: messages.clientAndServerTag },
			]
		case 'server_only_client_optional':
			return [
				{ ...server, label: messages.serverSide },
				{ ...client, label: messages.clientAndServerTag },
			]
		case 'client_or_server':
			return [
				{ ...client, label: messages.clientSide },
				{ ...server, label: messages.serverSide },
			]
		case 'client_or_server_prefers_both':
			return [
				{ ...client, label: messages.clientSide },
				{ ...server, label: messages.serverSide },
				{ ...client, label: messages.clientAndServerTag },
			]
		case 'unknown':
			return [{ icon: undefined, label: messages.unknownEnvironment }]
		default:
			return [{ icon: undefined, label: messages.notApplicable }]
	}
}

const hasAny = (values: ReadonlyArray<string>, selected: ReadonlyArray<string>) =>
	selected.length === 0 || selected.some((value) => values.includes(value))

type Shown = {
	readonly version: Version
	readonly loaders: ReadonlyArray<string>
	readonly noModLoader: boolean
	readonly environment: string | null | undefined
}

/** A modpack shows what its `.mrpack` runs on, not the `mrpack` loader; none means no mod loader. */
const shownOf = (
	version: Version,
	projectType: string,
	extras: VersionExtras | undefined,
): Shown => {
	const loaders =
		projectType !== 'modpack'
			? version.loaders
			: extras?.mrpackLoaders?.length
				? extras.mrpackLoaders
				: version.loaders.filter((loader) => loader !== 'mrpack')
	const noModLoader =
		(projectType === 'modpack' && loaders.length === 1 && loaders[0] === 'minecraft') ||
		loaders.length === 0
	return {
		version,
		loaders: noModLoader ? [] : loaders,
		noModLoader,
		environment: extras?.environment,
	}
}

/** The versions that pass `filters`, in their order. */
const filterShown = (shown: ReadonlyArray<Shown>, filters: Filters) =>
	shown.filter(
		(entry) =>
			hasAny(entry.version.gameVersions, filters.gameVersion) &&
			hasAny(entry.loaders, filters.platform) &&
			(filters.channel.length === 0 || filters.channel.includes(entry.version.versionType)) &&
			(filters.environment.length === 0 ||
				filters.environment.includes(environmentFilterOf(entry.environment) ?? '')),
	)

const dropdownTrigger =
	'm-0 flex h-[34px] min-w-0 max-w-full cursor-pointer items-center rounded-xl border border-solid px-3 text-sm font-medium shadow-[0_1px_1.5px_rgba(0,0,0,0.15)] transition-all duration-100 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow [&>svg]:size-5'
const dropdownIdle = 'border-surface-5 bg-transparent text-primary hover:bg-surface-3'
const dropdownSelected = 'border-brand bg-brand-highlight text-brand [&>svg]:text-brand'
const DROPDOWN_MIN_WIDTH = { channel: 180, gameVersion: 240, platform: 180, environment: 220 }

/** What the versions tab sends: each is the message the page maps it to. */
export type VersionsEvents<M> = {
	readonly setFilter: (type: FilterType, values: ReadonlyArray<string>) => M
	readonly clearFilters: M
	readonly toggledSnapshots: (value: boolean) => M
	readonly switchPage: (page: number) => M
	readonly open: (version: Version) => M
	readonly install: (version: Version) => M
	readonly changedMenu: (key: string, open: boolean) => M
	readonly searchedFilter: (value: string) => M
}

/**
 * The versions tab: filter dropdowns, the page buttons, and the table of versions. The page owns
 * `filters`, `page` and `showSnapshots`.
 */
export const ProjectVersions = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
		versions,
		extras,
		showEnvironment,
		gameVersions,
		filters,
		page,
		showSnapshots,
		versionHref,
		installed,
		installedVersion,
		installing,
		openFilter,
		filterSearch,
		on,
	}: {
		readonly intl: VIntl
		readonly project: {
			readonly projectType: string
			readonly slug?: string | null | undefined
			readonly id: string
		}
		readonly versions: ReadonlyArray<Version>
		/** Each version's environment and modpack loaders, by id, once v3 has answered. */
		readonly extras: ReadonlyMap<string, VersionExtras>
		/** The old `show_version_environment_column` flag. */
		readonly showEnvironment: boolean
		readonly gameVersions: ReadonlyArray<GameVersion>
		readonly filters: Filters
		readonly page: number
		readonly showSnapshots: boolean
		readonly versionHref: (version: Version) => string
		readonly installed: boolean
		readonly installedVersion: string | null
		readonly installing: boolean
		/** The filter dropdown that is open. */
		readonly openFilter: string | null
		/** What the game version filter's search box holds. */
		readonly filterSearch: string
		readonly on: VersionsEvents<M>
	},
) => {
	const tags = tagsOf(gameVersions)
	const relative = useRelativeTime(intl, { style: 'narrow' })
	const { formatCompactNumber } = useCompactNumber(intl)
	const shown = versions.map((version) =>
		shownOf(version, project.projectType, extras.get(version.id)),
	)
	const filtered = filterShown(shown, filters)
	const count = Math.ceil(filtered.length / PAGE_SIZE)
	const rows: ReadonlyArray<Row> = filtered
		.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
		.map((entry) => ({
			...entry,
			id: entry.version.id,
			groups: getVersionGroupsForDisplay([...entry.version.gameVersions], tags),
		}))

	const filterTooltip = (filter: string) =>
		intl.formatMessage(messages.toggleFilterTooltip, { filter })
	const platformLabel = (platform: string) =>
		platform === 'modloader'
			? intl.formatMessage(messages.modloaderShort)
			: formatTag(intl.formatMessage, platform, 'loader')
	const toggle = (type: FilterType, values: ReadonlyArray<string>) => {
		const selected = filters[type]
		return on.setFilter(
			type,
			values.every((value) => selected.includes(value))
				? selected.filter((value) => !values.includes(value))
				: [...selected, ...values.filter((value) => !selected.includes(value))],
		)
	}

	const tagButton = (
		key: string,
		label: string,
		message: M,
		extra?: { readonly platform?: string },
	) => {
		const icon = extra?.platform === undefined ? undefined : getLoaderIcon(extra.platform)
		const tag = TagItem(h, { onClick: message })
			.attr('data-no-row-click', '')
			.class('w-fit max-w-full truncate')
			.children(icon?.(h), h.span.class('min-w-0 truncate').children(label))
		return Tooltip(h, {
			key,
			text: filterTooltip(label),
			trigger:
				extra?.platform === undefined
					? tag
					: tag.style({ '--_color': `var(--color-platform-${extra.platform})` }),
		})
	}

	const overflow = (key: string, hidden: ReadonlyArray<unknown>, popper: ReadonlyArray<unknown>) =>
		FloatingMenu(h, {
			key,
			props: {
				openOnHover: true,
				side: 'bottom',
				class: 'w-full min-w-0 cursor-default border-0 bg-transparent p-0 text-left',
			},
			slots: {
				default: TagItem(h)
					.class('w-fit max-w-full truncate')
					.children(h.span.class('min-w-0 truncate').children(`+${hidden.length}`)),
				popper: h.div
					.class('flex max-w-[20rem] flex-wrap gap-1 p-2')
					.children(...(popper as never[])),
			},
		})

	const channelOptions = [
		...CHANNEL_ORDER.filter((channel) => versions.some((v) => v.versionType === channel)),
		...[...new Set(versions.map((v) => v.versionType))].filter(
			(channel) => !CHANNEL_ORDER.includes(channel),
		),
	]
	const channelLabel = (channel: string) =>
		channel === 'release'
			? intl.formatMessage(commonMessages.release)
			: channel === 'beta'
				? intl.formatMessage(commonMessages.beta)
				: channel === 'alpha'
					? intl.formatMessage(commonMessages.alpha)
					: channel.charAt(0).toUpperCase() + channel.slice(1)
	const releaseSet = new Set(
		tags.filter((tag) => tag.version_type === 'release').map((tag) => tag.version),
	)
	const available = new Set(versions.flatMap((version) => version.gameVersions))
	const knownGameVersions = tags
		.filter((tag) => available.has(tag.version))
		.map((tag) => tag.version)
	const allGameVersions = [
		...knownGameVersions,
		...[...available].filter((version) => !knownGameVersions.includes(version)),
	]
	const hasReleases = allGameVersions.some((version) => releaseSet.has(version))
	const hasNonReleases = allGameVersions.some((version) => !releaseSet.has(version))
	const platformOptions = [...new Set(shown.flatMap((entry) => entry.loaders))]
	const environmentOptions = ENVIRONMENT_FILTERS.filter((environment) =>
		shown.some((entry) => environmentFilterOf(entry.environment) === environment),
	)
	const environmentLabel = (environment: (typeof ENVIRONMENT_FILTERS)[number]) =>
		intl.formatMessage(
			environment === 'client'
				? messages.clientSideOnly
				: environment === 'server'
					? messages.serverSideOnly
					: environment === 'client_and_server'
						? messages.clientAndServer
						: messages.singleplayerOnly,
		)

	const dropdowns = (
		[
			{
				key: 'channel',
				label: intl.formatMessage(messages.channel),
				options: channelOptions.map((value) => ({ value, label: channelLabel(value) })),
			},
			{
				key: 'gameVersion',
				label: intl.formatMessage(commonMessages.gameVersionLabel),
				options: allGameVersions
					.filter((version) => showSnapshots || !hasReleases || releaseSet.has(version))
					.map((value) => ({ value, label: value })),
			},
			{
				key: 'platform',
				label: intl.formatMessage(commonMessages.platformLabel),
				options: platformOptions.map((value) => ({
					value,
					label: formatTag(intl.formatMessage, value, 'loader'),
				})),
			},
			{
				key: 'environment',
				label: intl.formatMessage(messages.environment),
				options: environmentOptions.map((value) => ({ value, label: environmentLabel(value) })),
			},
		] as const
	).filter(
		(dropdown) =>
			(dropdown.key === 'channel'
				? channelOptions.length
				: dropdown.key === 'gameVersion'
					? allGameVersions.length
					: dropdown.key === 'platform'
						? platformOptions.length
						: environmentOptions.length) > 1 || filters[dropdown.key].length > 0,
	)
	const hasFilters = Object.values(filters).some((values) => values.length > 0)

	const dropdown = (entry: (typeof dropdowns)[number]) => {
		const selected = filters[entry.key]
		const summary =
			selected.length === 1
				? (entry.options.find((option) => option.value === selected[0])?.label ?? selected[0])
				: intl.formatMessage(messages.selectedCount, { count: selected.length })
		return MultiSelect(h, {
			key: entry.key,
			open: openFilter === entry.key,
			options: entry.options,
			selected,
			minWidth: DROPDOWN_MIN_WIDTH[entry.key],
			maxHeight: 500,
			triggerClass: `${dropdownTrigger} ${selected.length > 0 ? dropdownSelected : dropdownIdle}`,
			...(entry.key === 'gameVersion'
				? {
						search: {
							value: filterSearch,
							placeholder: intl.formatMessage(commonMessages.searchVersionPlaceholder),
							noResults: intl.formatMessage(messages.noResults),
							onInput: on.searchedFilter,
						},
					}
				: {}),
			selection: {
				label: intl.formatMessage(messages.selectedCount, { count: selected.length }),
				clearLabel: intl.formatMessage(commonMessages.clearButton),
				onClear: on.setFilter(entry.key, []),
			},
			bottom:
				entry.key !== 'gameVersion' || !hasNonReleases
					? undefined
					: h.div.class('border-0 border-t border-solid border-t-surface-5 px-3 py-3').children(
							Checkbox(h, {
								key: 'snapshots',
								value: showSnapshots,
								label: intl.formatMessage(commonMessages.showAllVersionsButton),
								onInput: (value) => on.toggledSnapshots(value),
							}),
						),
			onOpenChange: (open) => on.changedMenu(entry.key, open),
			onToggle: (value) => toggle(entry.key, [value]),
			trigger: h.div
				.class('flex min-h-8 min-w-0 max-w-full items-center gap-2 sm:max-w-80')
				.children(
					h.span
						.class('min-w-0 flex-1 truncate')
						.children(
							selected.length > 0
								? [
										h.span.class('font-medium').children(`${entry.label}:`),
										h.span.class('ml-1 font-semibold text-contrast').children(summary ?? ''),
									]
								: h.span.class('font-semibold text-inherit').children(entry.label),
						),
					h.div.class('flex shrink-0 items-center gap-1.5').children(
						selected.length > 0 &&
							h.span
								.class(
									'flex cursor-pointer items-center justify-center rounded border-none bg-transparent p-0.5 text-secondary transition-colors hover:text-contrast',
								)
								.attrs({
									role: 'button',
									'aria-label': intl.formatMessage(messages.clearNamedFilter, {
										name: entry.label,
									}),
								})
								.on('click', on.setFilter(entry.key, []))
								.children(XIcon(h).class('size-4 text-primary')),
						selected.length > 0 && h.div.class('h-5 w-px shrink-0 bg-surface-5'),
						ChevronLeftIcon(h).class(
							'size-5 shrink-0 text-secondary transition-transform duration-150',
							openFilter === entry.key ? 'rotate-90' : '-rotate-90',
						),
					),
				),
		})
	}

	const pager = (className: string) =>
		Pagination(h, {
			intl,
			page,
			count,
			onPage: on.switchPage,
			class: className,
		})

	const installLabel = !installed
		? intl.formatMessage(commonMessages.installButton)
		: (version: Version) =>
				version.id !== installedVersion
					? intl.formatMessage(commonMessages.switchToVersionButton)
					: intl.formatMessage(messages.alreadyInstalled)

	return h.div.children(
		h.div
			.class('mb-3 flex flex-col gap-3')
			.children(
				h.div
					.class('flex flex-wrap justify-between gap-2')
					.children(
						dropdowns.length > 0 &&
							h.div
								.class('flex min-w-0 flex-1 flex-wrap items-center gap-1.5')
								.children(
									FilterIcon(h).class('size-5 shrink-0 text-secondary').attr('aria-hidden', 'true'),
									dropdowns.map(dropdown),
									hasFilters &&
										Button(h, { type: 'quiet' })
											.on('click', on.clearFilters)
											.children(intl.formatMessage(commonMessages.clearButton)),
								),
						pager('mt-auto'),
					),
			),
		rows.length > 0 &&
			h.div.class('hidden sm:block').children(
				Table(h, {
					columns: [
						{
							key: 'channel',
							width: '4.5rem',
							headerClass: 'text-secondary',
							cellClass: '!overflow-visible py-3 align-middle pr-2.5',
						},
						{
							key: 'name',
							label: 'Version',
							cellClass: '!overflow-visible py-3 pr-4 min-w-[7rem]',
						},
						{
							key: 'gameVersions',
							label: intl.formatMessage(commonMessages.gameVersionLabel),
							cellClass: '!overflow-visible py-3 align-middle pr-2.5 min-w-0 max-w-[12rem]',
						},
						{
							key: 'platforms',
							label: intl.formatMessage(commonMessages.platformLabel),
							cellClass: '!overflow-visible py-3 align-middle pr-2.5 min-w-0 max-w-[12rem]',
						},
						...(showEnvironment
							? [
									{
										key: 'environment',
										label: 'Environment',
										cellClass: '!overflow-visible py-3 align-middle pr-2.5 min-w-0 max-w-[12rem]',
									},
								]
							: []),
						{
							key: 'published',
							label: 'Published',
							cellClass: '!overflow-visible align-middle pr-2.5 w-max',
							width: '12%',
						},
						{
							key: 'downloads',
							label: 'Downloads',
							cellClass: '!overflow-visible align-middle',
							width: '12%',
						},
						{
							key: 'actions',
							align: 'right',
							headerClass: 'text-secondary',
							width: '1%',
							cellClass: '!overflow-visible align-middle',
						},
					],
					data: rows,
					rowKey: 'id',
					rowClass: 'group version-row-link cursor-pointer transition-[filter]',
					rowClickable: true,
					tableLayout: 'auto',
					onRowClick: (row) => on.open(row.version),
					cells: {
						channel: ({ row }) => [
							h.div.class('flex items-center justify-center').children(
								Tooltip(h, {
									key: `channel:${row.id}`,
									text: filterTooltip(row.version.versionType),
									trigger: VersionChannelButton(h, { intl, channel: row.version.versionType })
										.class('cursor-pointer')
										.attr('data-no-row-click', '')
										.on('click', toggle('channel', [row.version.versionType])),
								}),
							),
						],
						name: ({ row }) => [
							// The old cell kept an empty slot under the name, 8px with its gap.
							h.div.class('flex min-w-0 flex-col pb-2').children(
								h.a
									.attr('href', versionHref(row.version))
									.attr('title', `${row.version.versionNumber} - ${row.version.name}`)
									.class('flex w-fit min-w-0 flex-col gap-1 focus-visible:underline')
									.children(
										h.div
											.class('flex min-w-0 items-center gap-2')
											.children(
												h.div
													.class(
														'version-row-name overflow-hidden text-ellipsis font-medium text-contrast',
													)
													.children(row.version.versionNumber),
											),
									),
							),
						],
						gameVersions: ({ row }) => [
							h.div.class('flex w-full min-w-0 max-w-[12rem] flex-wrap gap-1').children(
								row.groups
									.slice(0, MAX_GAME_VERSION_TAGS)
									.map((group) =>
										tagButton(
											`game:${row.id}:${group.label}`,
											group.label,
											toggle('gameVersion', group.versions),
										),
									),
								row.groups.length > MAX_GAME_VERSION_TAGS &&
									overflow(
										`game-more:${row.id}`,
										row.groups.slice(MAX_GAME_VERSION_TAGS),
										row.groups
											.slice(MAX_GAME_VERSION_TAGS)
											.map((group) =>
												tagButton(
													`game-hidden:${row.id}:${group.label}`,
													group.label,
													toggle('gameVersion', group.versions),
												),
											),
									),
							),
						],
						platforms: ({ row }) => [
							h.div.class('flex w-full min-w-0 max-w-[12rem] flex-wrap gap-1').children(
								row.noModLoader
									? [
											TagItem(h)
												.class('w-fit max-w-full truncate border !border-solid border-surface-5')
												.children(h.span.class('min-w-0 truncate').children('No mod loader')),
										]
									: [
											...row.loaders
												.slice(0, MAX_PLATFORM_TAGS)
												.map((platform) =>
													tagButton(
														`platform:${row.id}:${platform}`,
														platformLabel(platform),
														toggle('platform', [platform]),
														{ platform },
													),
												),
											row.loaders.length > MAX_PLATFORM_TAGS &&
												overflow(
													`platform-more:${row.id}`,
													row.loaders.slice(MAX_PLATFORM_TAGS),
													row.loaders
														.slice(MAX_PLATFORM_TAGS)
														.map((platform) =>
															tagButton(
																`platform-hidden:${row.id}:${platform}`,
																platformLabel(platform),
																toggle('platform', [platform]),
																{ platform },
															),
														),
												),
										],
							),
						],
						environment: ({ row }) => [
							h.div.class('flex w-full min-w-0 max-w-[12rem] flex-wrap gap-1').children(
								environmentTagsOf(row.environment).map((tag, index) => {
									const label = intl.formatMessage(tag.label)
									return Tooltip(h, {
										key: `environment:${row.id}:${index}`,
										text: filterTooltip(label),
										trigger: TagItem(h, {
											onClick: toggle(
												'environment',
												[environmentFilterOf(row.environment)].filter(
													(value) => value !== undefined,
												),
											),
										})
											.attr('data-no-row-click', '')
											.class('w-fit max-w-full truncate text-center')
											.children(
												tag.icon?.(h),
												h.span.class('min-w-0 truncate').children(label.replace('and', '&')),
											),
									})
								}),
							),
						],
						published: ({ row }) => [
							h.div
								.class('flex w-max cursor-default items-center gap-1 text-nowrap font-medium')
								.attr('data-no-row-click', '')
								.attr(
									'title',
									new Intl.DateTimeFormat(intl.locale, {
										timeStyle: 'short',
										dateStyle: 'long',
									}).format(DateTime.toDateUtc(row.version.datePublished)),
								)
								.children(relative(DateTime.toDateUtc(row.version.datePublished))),
						],
						downloads: ({ row }) => [
							h.div
								.class('flex w-max cursor-default items-center gap-1 text-nowrap font-medium')
								.attr('data-no-row-click', '')
								.attr('title', `${row.version.downloads} downloads`)
								.children(formatCompactNumber(row.version.downloads)),
						],
						actions: ({ row }) => {
							const label =
								typeof installLabel === 'string' ? installLabel : installLabel(row.version)
							const current = installed && row.version.id === installedVersion
							return [
								h.div
									.class(
										'flex h-full w-max cursor-default items-center justify-end gap-0.5 whitespace-nowrap',
									)
									.attr('data-no-row-click', '')
									.children(
										Tooltip(h, {
											key: `install:${row.id}`,
											text: label,
											trigger: IconButton(h, {
												label,
												type: 'quiet',
												...(current ? {} : { color: 'brand' as const }),
												disabled: installing || current,
											})
												.on('click', on.install(row.version))
												.children(
													!installed
														? DownloadIcon(h)
														: current
															? CheckIcon(h)
															: ArrowLeftRightIcon(h),
												),
										}),
										Tooltip(h, {
											key: `browser:${row.id}`,
											text: intl.formatMessage(commonMessages.openInBrowserButton),
											trigger: ButtonLink(h, {
												type: 'quiet',
												href: `https://modrinth.com/${project.projectType}/${project.slug ?? project.id}/version/${row.version.id}`,
												target: '_blank',
											})
												.class('!w-9 !rounded-full !px-0')
												.children(ExternalIcon(h)),
										}),
									),
							]
						},
					},
				}),
			),
		h.div.class('mt-3 flex').children(pager('ml-auto')),
	)
}
