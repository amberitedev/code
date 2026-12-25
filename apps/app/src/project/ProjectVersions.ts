import './ProjectVersions.css'

import type { GameVersion, Version } from '@amberite/contracts/modrinth'
import {
	type GameVersionTag,
	getVersionGroupsForDisplay,
	type VersionDisplayGroup,
} from '@amberite/shared/projects'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { Pagination } from '@amberite/ui/components/base/Pagination'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { Table } from '@amberite/ui/components/base/Table'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { VersionChannelButton } from '@amberite/ui/components/base/VersionChannelIndicator'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useCompactNumber } from '@amberite/ui/composables/format-number'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatTag } from '@amberite/ui/utils/tag-messages'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import * as DateTime from 'effect/DateTime'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { compareVersions, versionMatches, type VersionSort } from './version-list.ts'

const messages = defineMessages({
	channel: { id: 'project.versions.filter.channel', defaultMessage: 'Channel' },
	search: {
		id: 'project.versions.search-placeholder',
		defaultMessage: 'Search {count, number} versions...',
	},
	sortPublished: { id: 'project.versions.sort.published', defaultMessage: 'Date published' },
	sortDownloads: { id: 'project.versions.sort.downloads', defaultMessage: 'Downloads' },
	versionNumber: { id: 'label.version-number', defaultMessage: 'Version number' },
	noVersions: { id: 'label.no-versions-found', defaultMessage: 'No versions found' },
	refreshing: { id: 'label.refreshing', defaultMessage: 'Refreshing...' },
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

/** The versions that pass `filters` and match `search`, in their order. */
const filterShown = (shown: ReadonlyArray<Shown>, filters: Filters, search: string) =>
	shown.filter(
		(entry) =>
			versionMatches(entry.version, search.trim()) &&
			hasAny(entry.version.gameVersions, filters.gameVersion) &&
			hasAny(entry.loaders, filters.platform) &&
			(filters.channel.length === 0 || filters.channel.includes(entry.version.versionType)) &&
			(filters.environment.length === 0 ||
				filters.environment.includes(environmentFilterOf(entry.environment) ?? '')),
	)

/** What the versions tab sends: each is the message the page maps it to. */
export type VersionsEvents<M> = {
	readonly setFilter: (type: FilterType, values: ReadonlyArray<string>) => M
	/** `gameVersions` are the picked ones to keep: hiding snapshots lets go of those picked. */
	readonly toggledSnapshots: (value: boolean, gameVersions: ReadonlyArray<string>) => M
	readonly searched: (search: string) => M
	readonly sorted: (sort: VersionSort) => M
	readonly refresh: M
	readonly switchPage: (page: number) => M
	readonly open: (version: Version) => M
	readonly install: (version: Version) => M
}

/**
 * The versions tab: search, sort, refresh and filters over the table of versions. The page owns
 * `search`, `sort`, `filters`, `page` and `showSnapshots`.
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
		search,
		sort,
		filters,
		page,
		showSnapshots: snapshotsChosen,
		refreshing,
		versionHref,
		installed,
		installedVersion,
		pickedVersion,
		installing,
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
		readonly search: string
		readonly sort: VersionSort
		readonly filters: Filters
		readonly page: number
		/** Null until it is switched: snapshots then show when one is picked. */
		readonly showSnapshots: boolean | null
		readonly refreshing: boolean
		readonly versionHref: (version: Version) => string
		readonly installed: boolean
		readonly installedVersion: string | null
		/** The version picked for a server and not installed yet, which keeps the others from it. */
		readonly pickedVersion: string | null
		readonly installing: boolean
		readonly on: VersionsEvents<M>
	},
) => {
	const tags = tagsOf(gameVersions)
	const relative = useRelativeTime(intl, { style: 'narrow' })
	const formatDateTime = useFormatDateTime(intl, { timeStyle: 'short', dateStyle: 'long' })
	const { formatCompactNumber } = useCompactNumber(intl)
	const shown = versions.map((version) =>
		shownOf(version, project.projectType, extras.get(version.id)),
	)
	const compare = compareVersions(sort)
	const filtered = filterShown(shown, filters, search).toSorted((a, b) =>
		compare(a.version, b.version),
	)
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

	const gameVersionTag = (group: VersionDisplayGroup) =>
		TagItem(h, { onClick: toggle('gameVersion', group.versions) })
			.attr('data-no-row-click', '')
			.class('w-fit max-w-full truncate')
			.children(h.span.class('min-w-0 truncate').children(group.label))

	const platformTag = (key: string, platform: string) =>
		Tooltip(h, {
			key,
			text: filterTooltip(formatTag(intl.formatMessage, platform, 'loader')),
			trigger: TagItem(h, { onClick: toggle('platform', [platform]) })
				.attr('data-no-row-click', '')
				.class('w-fit max-w-full truncate')
				.style({ '--_color': `var(--color-platform-${platform})` })
				.children(
					getLoaderIcon(platform)?.(h),
					h.span.class('min-w-0 truncate').children(platformLabel(platform)),
				),
		})

	// The host gives a click only to the innermost handler, so the row never opens from here.
	const noRowClick = (classes: string) =>
		h.div
			.class(classes)
			.attr('data-no-row-click', '')
			.on('click', () => undefined)

	const overflow = <A>(
		key: string,
		hidden: ReadonlyArray<A>,
		tagOf: (value: A) => View.Content<M>,
	) =>
		noRowClick('inline-flex w-full min-w-0 cursor-default').children(
			FloatingMenu(h, {
				key,
				props: {
					openOnHover: true,
					side: 'bottom',
					class: 'm-0 min-w-0 cursor-default border-0 bg-transparent p-0 text-left',
				},
				slots: {
					default: TagItem(h)
						.class('w-fit max-w-full truncate')
						.children(h.span.class('min-w-0 truncate').children(`+${hidden.length}`)),
					popper: h.div.class('flex max-w-[20rem] flex-wrap gap-1').children(hidden.map(tagOf)),
				},
			}),
		)

	const figure = (text: string) =>
		h.a
			.class(
				'flex w-max cursor-default items-center gap-1 text-nowrap font-medium text-inherit no-underline',
			)
			.attr('data-no-row-click', '')
			.on('click', () => undefined)
			.children(text)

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
	const showSnapshots =
		snapshotsChosen ?? filters.gameVersion.some((version) => !releaseSet.has(version))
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

	const categories = (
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
				searchable: true,
				searchPlaceholder: intl.formatMessage(commonMessages.searchVersionPlaceholder),
				...(hasNonReleases
					? {
							toggle: {
								label: intl.formatMessage(commonMessages.showAllVersionsButton),
								checked: showSnapshots,
							},
						}
					: {}),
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
		(category) =>
			(category.key === 'channel'
				? channelOptions.length
				: category.key === 'gameVersion'
					? allGameVersions.length
					: category.key === 'platform'
						? platformOptions.length
						: environmentOptions.length) > 1 || filters[category.key].length > 0,
	)
	const installLabel = (version: Version) =>
		intl.formatMessage(
			version.id === pickedVersion
				? commonMessages.selectedLabel
				: !installed
					? commonMessages.installButton
					: version.id !== installedVersion
						? commonMessages.switchToVersionButton
						: messages.alreadyInstalled,
		)

	const refreshLabel = intl.formatMessage(
		refreshing ? messages.refreshing : commonMessages.refreshButton,
	)

	return h.div.children(
		ListToolbar(h, {
			key: 'toolbar',
			intl,
			class: 'mb-4',
			search: {
				value: search,
				placeholder: intl.formatMessage(messages.search, { count: versions.length }),
				onInput: on.searched,
			},
			controls: [
				SortMenu(h, {
					key: 'sort',
					intl,
					fields: [
						{
							value: 'published',
							label: intl.formatMessage(messages.sortPublished),
							kind: 'date',
						},
						{
							value: 'downloads',
							label: intl.formatMessage(messages.sortDownloads),
							kind: 'numeric',
						},
						{
							value: 'version',
							label: intl.formatMessage(messages.versionNumber),
							kind: 'alphabetical',
						},
					],
					value: sort,
					onSort: on.sorted,
				}),
			],
			actions: [
				Tooltip(h, {
					key: 'refresh',
					text: refreshLabel,
					trigger: IconButton(h, {
						label: refreshLabel,
						type: 'outlined',
						size: 'lg',
						disabled: refreshing,
					})
						.on('click', on.refresh)
						.children(RefreshCwIcon(h).attr('aria-hidden', 'true')),
				}),
			],
			filters: {
				categories,
				value: filters,
				inline: true,
				// The bar only sends back the keys it was given.
				onChange: (key, values) => on.setFilter(key as FilterType, values),
				onToggle: (_, checked) =>
					on.toggledSnapshots(
						checked,
						checked || !hasReleases
							? filters.gameVersion
							: filters.gameVersion.filter((version) => releaseSet.has(version)),
					),
			},
			pager: { page, count, onPage: on.switchPage },
		}),
		versions.length > 0 &&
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
							cellClass: '!overflow-visible py-3 pr-4 align-middle min-w-[7rem]',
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
					emptyState: [
						EmptyState(h, {
							type: 'no-search-result',
							heading: intl.formatMessage(messages.noVersions),
							hidePattern: true,
						}),
					],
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
							h.div.class('flex min-w-0 flex-col').children(
								Tooltip(h, {
									key: `name:${row.id}`,
									text: `${row.version.versionNumber} - ${row.version.name}`,
									trigger: h.a
										.attr('href', versionHref(row.version))
										.class('flex w-fit min-w-0 flex-col gap-1 focus-visible:underline')
										.on('click', () => undefined)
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
								}),
							),
						],
						gameVersions: ({ row }) => [
							h.div.class('flex w-full min-w-0 max-w-[12rem] flex-wrap gap-1').children(
								row.groups.slice(0, MAX_GAME_VERSION_TAGS).map((group) =>
									Tooltip(h, {
										key: `game:${row.id}:${group.label}`,
										text: filterTooltip(group.label),
										trigger: gameVersionTag(group),
									}),
								),
								row.groups.length > MAX_GAME_VERSION_TAGS &&
									overflow(
										`game-more:${row.id}`,
										row.groups.slice(MAX_GAME_VERSION_TAGS),
										gameVersionTag,
									),
							),
						],
						platforms: ({ row }) => [
							h.div
								.class('flex w-full min-w-0 max-w-[12rem] flex-wrap gap-1')
								.children(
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
														platformTag(`platform:${row.id}:${platform}`, platform),
													),
												row.loaders.length > MAX_PLATFORM_TAGS &&
													overflow(
														`platform-more:${row.id}`,
														row.loaders.slice(MAX_PLATFORM_TAGS),
														(platform) =>
															platformTag(`platform-hidden:${row.id}:${platform}`, platform),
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
							Tooltip(h, {
								key: `published:${row.id}`,
								text: formatDateTime(DateTime.toDateUtc(row.version.datePublished)),
								trigger: figure(relative(DateTime.toDateUtc(row.version.datePublished))),
							}),
						],
						downloads: ({ row }) => [
							Tooltip(h, {
								key: `downloads:${row.id}`,
								text: `${row.version.downloads} downloads`,
								trigger: figure(formatCompactNumber(row.version.downloads)),
							}),
						],
						actions: ({ row }) => {
							const label = installLabel(row.version)
							const picked = row.version.id === pickedVersion
							const current = installed && row.version.id === installedVersion
							return [
								noRowClick(
									'flex h-full w-max cursor-default items-center justify-end gap-0.5 whitespace-nowrap',
								).children(
									Tooltip(h, {
										key: `install:${row.id}`,
										text: label,
										trigger: IconButton(h, {
											label,
											type: 'quiet',
											...(current ? {} : { color: 'brand' as const }),
											disabled: installing || current || (pickedVersion !== null && !picked),
										})
											.on('click', on.install(row.version))
											.children(
												current || picked
													? CheckIcon(h)
													: installed
														? ArrowLeftRightIcon(h)
														: DownloadIcon(h),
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
		h.div.class('mt-3 flex').children(
			Pagination(h, {
				key: 'bottom',
				intl,
				page,
				count,
				onPage: on.switchPage,
				class: 'ml-auto',
			}),
		),
	)
}
