import type { SearchHit } from '@amberite/contracts/modrinth'
import { SearchIndex } from '@amberite/contracts/modrinth'
import { Where } from '@amberite/client-runtime/instances'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { FloatingMenu } from '@amberite/effect-ui/components/floating/FloatingMenu'
import { ProjectCardList } from '@amberite/effect-ui/components/project/ProjectCardList'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import {
	commonMessages,
	getProjectTypeCategoryMessage,
} from '@amberite/effect-ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import { AlreadyInstalled, InstallModpack, InstallProject, loadersOf } from '../content/install.ts'
import { MenuItem } from '../content/components/ContentRow.ts'
import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { InstallToInstanceModal } from './InstallToInstanceModal.ts'

const PAGE_SIZE = 20

/** The project types Browse has tabs for, in the old order. */
const TABS = ['modpack', 'mod', 'resourcepack', 'datapack', 'shader'] as const

const messages = defineMessages({
	searchPlaceholder: { id: 'browse.search.placeholder', defaultMessage: 'Search {projectType}...' },
	noResults: { id: 'browse.no-results', defaultMessage: 'No results found for your query!' },
	sortBy: { id: 'browse.sort-by', defaultMessage: 'Sort by: {mode}' },
	relevance: { id: 'browse.sort.relevance', defaultMessage: 'Relevance' },
	downloads: { id: 'browse.sort.downloads', defaultMessage: 'Downloads' },
	follows: { id: 'browse.sort.follows', defaultMessage: 'Follows' },
	newest: { id: 'browse.sort.newest', defaultMessage: 'Date published' },
	updated: { id: 'browse.sort.updated', defaultMessage: 'Date updated' },
	installingTo: { id: 'browse.installing-to', defaultMessage: 'Installing to {instance}' },
	page: { id: 'browse.page', defaultMessage: 'Page {page} of {pages}' },
	installFailed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
	installStarted: { id: 'browse.install-started', defaultMessage: 'Installing {project}' },
	by: { id: 'browse.by-author', defaultMessage: 'by {author}' },
})

const SORT_LABELS = {
	relevance: messages.relevance,
	downloads: messages.downloads,
	follows: messages.follows,
	newest: messages.newest,
	updated: messages.updated,
} as const

const Message = UiSchema.TaggedEnum({
	Searched: { query: Schema.String },
	Sorted: { sort: SearchIndex },
	Paged: { page: Schema.Number },
	ClickedInstall: {
		projectId: Schema.String,
		title: Schema.String,
		projectType: Schema.String,
		latestVersion: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
		targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
	},
	ClosedPicker: {},
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
	AlreadyInstalled: AlreadyInstalled.fields,
	ClickedDuplicate: {},
	ClosedDuplicate: {},
})

/** The project a picker is open for, to choose the instance it goes into. */
const Picking = Schema.Struct({
	projectId: Schema.String,
	title: Schema.String,
	projectType: Schema.String,
	targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
})

/**
 * Modrinth's projects of one type. With an instance (`i`, and `core` for a server's), results
 * fit that instance and install straight into it; without one, a project asks which instance to
 * take it, and a modpack becomes an instance of its own.
 */
export const BrowsePage = Html.component({
	name: 'BrowsePage',
	props: Schema.Struct({
		projectType: Schema.String,
		instanceId: Schema.optional(Schema.String),
		coreId: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		query: Schema.String,
		sort: SearchIndex,
		page: Schema.Number,
		installing: Schema.Array(Schema.String),
		/** The title of each project an install was asked for, to name it if the install fails. */
		titles: Schema.Record(Schema.String, Schema.String),
		picking: Schema.NullOr(Picking),
		duplicating: Schema.NullOr(AlreadyInstalled),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instance: {
			queryMany: InstanceInfo,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		content: {
			queryMany: InstanceContent,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		results: {
			query: SearchProjects,
			args: ({ props, model, queries }) => {
				const instance = queries.instance[0]?.result
				const target =
					instance !== undefined && AsyncResult.isSuccess(instance) ? instance.value : undefined
				return {
					query: model.query,
					index: model.sort,
					offset: model.page * PAGE_SIZE,
					limit: PAGE_SIZE,
					facets: [
						[`project_type:${props.projectType}`],
						...(target === undefined ? [] : [[`versions:${target.gameVersion}`]]),
						...(target === undefined || target.loader === 'vanilla' || props.projectType !== 'mod'
							? []
							: [[`categories:${target.loader}`]]),
					],
				}
			},
		},
	},
})
	.make({
		init: () => ({
			query: '',
			sort: 'relevance',
			page: 0,
			installing: [],
			titles: {},
			picking: null,
			duplicating: null,
		}),
		update: {
			Searched: ($, { query }) => $.evolve({ query, page: 0 }),
			Sorted: ($, { sort }) => $.evolve({ sort, page: 0 }),
			Paged: ($, { page }) => $.evolve({ page }),
			ClickedInstall: ($, hit) => {
				const { instanceId, coreId } = $.props
				const titled = $.evolve({ titles: (titles) => ({ ...titles, [hit.projectId]: hit.title }) })
				if (hit.projectType === 'modpack' && instanceId === undefined)
					return titled.evolve({ installing: (ids) => [...ids, hit.projectId] }).run(
						InstallModpack.make({
							projectId: hit.projectId,
							versionId: hit.latestVersion,
							title: hit.title,
							iconUrl: hit.iconUrl,
							duplicate: false,
						}),
					)
				if (instanceId === undefined)
					return $.evolve({
						picking: {
							projectId: hit.projectId,
							title: hit.title,
							projectType: hit.projectType,
							targets: hit.targets,
						},
					})
				return titled.evolve({ installing: (ids) => [...ids, hit.projectId] }).run(
					InstallProject.make({
						where: whereOf(coreId),
						instanceId,
						projectId: hit.projectId,
						versionId: null,
						projectType: hit.projectType,
					}),
				)
			},
			ClosedPicker: ($) => $.evolve({ picking: null }),
			AlreadyInstalled: ($, found) =>
				$.evolve({
					installing: (ids) => ids.filter((id) => id !== found.projectId),
					duplicating: found,
				}),
			ClickedDuplicate: ($) => {
				const found = $.model.duplicating
				if (found === null) return $.model
				const { projectId, versionId, title, iconUrl } = found
				return $.evolve({ installing: (ids) => [...ids, projectId] }).run(
					InstallModpack.make({ projectId, versionId, title, iconUrl, duplicate: true }),
				)
			},
			ClosedDuplicate: ($) => $.evolve({ duplicating: null }),
			Installed: ($, { projectId }) =>
				$.evolve({ installing: (ids) => ids.filter((id) => id !== projectId) }),
			InstallFailed: ($, { projectId, reason }) =>
				$.evolve({ installing: (ids) => ids.filter((id) => id !== projectId) }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.installFailed, {
								project: $.model.titles[projectId] ?? projectId,
							}),
							text: reason,
							type: 'error',
						},
					}),
				),
		},
		head: () => [Head.title('Discover content')],
		view: (h, model) => {
			const intl = h.reads.intl
			const { projectType, instanceId, coreId } = h.props
			const instance = h.queries.instance[0]?.result
			const target =
				instance !== undefined && AsyncResult.isSuccess(instance) ? instance.value : undefined
			const content = h.queries.content[0]?.result
			const installed = new Set(
				content !== undefined && AsyncResult.isSuccess(content)
					? content.value.flatMap((row) => (row.project_id === null ? [] : [row.project_id]))
					: [],
			)
			const search =
				instanceId === undefined
					? {}
					: { i: instanceId, ...(coreId === undefined ? {} : { core: coreId }) }
			const typeLabel = intl.formatMessage(getProjectTypeCategoryMessage(projectType)).toLowerCase()
			return PageLayout(h, {
				main: h.div.class('flex flex-col gap-4 p-6').children(
					target !== undefined &&
						h.div
							.class(
								'flex items-center gap-3 rounded-xl bg-surface-3 px-4 py-3 font-semibold text-contrast',
							)
							.children(
								intl.formatMessage(messages.installingTo, { instance: target.name }),
								h.span.class('text-secondary').children(`${target.loader} ${target.gameVersion}`),
							),
					h.nav.class('flex flex-wrap gap-1').children(
						TABS.filter((tab) => target === undefined || tab !== 'modpack').map((tab) =>
							h.a
								.key(tab)
								.attr('href', AppRoute.Browse.href({ params: { projectType: tab }, search }))
								.class(
									'rounded-full px-4 py-2 font-semibold no-underline',
									tab === projectType
										? 'bg-brand-highlight text-brand'
										: 'text-primary hover:bg-button-bg',
								)
								.children(intl.formatMessage(getProjectTypeCategoryMessage(tab))),
						),
					),
					h.div.class('flex flex-wrap items-center gap-2').children(
						Input(h, {
							key: 'search',
							value: model.query,
							icon: SearchIcon,
							type: 'search',
							size: 'medium',
							clearable: true,
							wrapperClass: 'min-w-0 flex-1',
							placeholder: intl.formatMessage(messages.searchPlaceholder, {
								projectType: typeLabel,
							}),
							onInput: (value) => Message.Searched({ query: String(value ?? '') }),
							onClear: Message.Searched({ query: '' }),
						}),
						SortMenu(h, intl, model.sort),
					),
					AsyncResult.match(h.queries.results, {
						onInitial: () => h.div.class('h-40'),
						onFailure: ({ cause }) =>
							EmptyState(h, { type: 'no-documents', heading: causeMessage(cause) }),
						onSuccess: ({ value }) => {
							const pages = Math.max(1, Math.ceil(value.totalHits / PAGE_SIZE))
							return value.hits.length === 0
								? EmptyState(h, {
										type: 'empty-inbox',
										heading: intl.formatMessage(messages.noResults),
									})
								: h.div.class('flex flex-col gap-3').children(
										ProjectCardList(h).children(
											value.hits.map((hit) =>
												Card(h, intl, hit, {
													href: AppRoute.Description.href({
														params: { id: hit.projectId },
														search,
													}),
													installed: installed.has(hit.projectId),
													installing: model.installing.includes(hit.projectId),
												}),
											),
										),
										Pager(h, intl, model.page, pages),
									)
						},
					}),
					InstallToInstanceModal(h, {
						key: 'picker',
						props: { picking: model.picking },
						onEmit: { Closed: () => Message.ClosedPicker() },
					}),
					ModpackAlreadyInstalledModal(h, {
						key: 'duplicate',
						props: { found: model.duplicating },
						onEmit: {
							Duplicate: () => Message.ClickedDuplicate(),
							Closed: () => Message.ClosedDuplicate(),
						},
					}),
				),
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				InstanceInfo.layer,
				InstanceContent.layer,
				SearchProjects.layer,
				InstallProject.layer,
				InstallModpack.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

const whereOf = (coreId: string | undefined): Where =>
	coreId === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId, name: coreId }

/** Every game version and loader pair a project names, for asking which instances fit it. */
const targetsOf = (gameVersions: ReadonlyArray<string>, categories: ReadonlyArray<string>) => {
	const loaders = loadersOf(categories)
	return gameVersions.flatMap((game_version) =>
		(loaders.length === 0 ? ['vanilla'] : loaders).map((loader) => ({ game_version, loader })),
	)
}

const compact = (count: number) =>
	new Intl.NumberFormat(undefined, { notation: 'compact' }).format(count)

const SortMenu = (h: H, intl: VIntl, sort: typeof SearchIndex.Type) =>
	FloatingMenu(h, {
		key: 'sort',
		props: {
			label: intl.formatMessage(messages.sortBy, { mode: intl.formatMessage(SORT_LABELS[sort]) }),
			align: 'end',
			closeOnClick: true,
			class:
				'inline-flex h-10 items-center gap-2 rounded-xl border-0 bg-button-bg px-4 font-semibold text-contrast',
		},
		slots: {
			default: [
				intl.formatMessage(messages.sortBy, { mode: intl.formatMessage(SORT_LABELS[sort]) }),
				DropdownIcon(h).class('size-4'),
			],
			popper: h.div.class('flex flex-col gap-1 p-1').children(
				SearchIndex.literals.map((option) =>
					MenuItem(h)
						.key(option)
						.attr('aria-pressed', option === sort ? 'true' : 'false')
						.on('click', Message.Sorted({ sort: option }))
						.children(intl.formatMessage(SORT_LABELS[option])),
				),
			),
		},
	})

/** A search result: its icon, name and author, summary, stats, and installing it. */
const Card = (
	h: H,
	intl: VIntl,
	hit: SearchHit,
	{
		href,
		installed,
		installing,
	}: { readonly href: string; readonly installed: boolean; readonly installing: boolean },
) =>
	h.article
		.key(hit.projectId)
		.attr('role', 'listitem')
		.class('flex gap-4 rounded-2xl bg-bg-raised p-4')
		.children(
			h.a
				.attr('href', href)
				.class('shrink-0')
				.children(
					Avatar(h, {
						key: `icon:${hit.projectId}`,
						props: {
							src: hit.iconUrl === '' ? null : hit.iconUrl,
							alt: hit.title,
							size: '6rem',
							tintBy: hit.projectId,
						},
					}),
				),
			h.div.class('flex min-w-0 flex-1 flex-col gap-2').children(
				h.div.class('flex min-w-0 flex-wrap items-baseline gap-2').children(
					h.a
						.attr('href', href)
						.class('truncate text-xl font-semibold text-contrast hover:underline')
						.children(hit.title),
					h.a
						.attr('href', AppRoute.User.href({ params: { user: hit.author } }))
						.class('text-secondary hover:underline')
						.children(intl.formatMessage(messages.by, { author: hit.author })),
				),
				h.p.class('m-0 line-clamp-2 text-secondary').children(hit.description),
				h.div
					.class('flex flex-wrap gap-1')
					.children(
						hit.displayCategories.map((category) =>
							h.span
								.key(category)
								.class(
									'rounded-full bg-button-bg px-2 py-0.5 text-sm font-semibold capitalize text-secondary',
								)
								.children(category),
						),
					),
			),
			h.div.class('flex shrink-0 flex-col items-end justify-between gap-2').children(
				installed
					? Button(h, { type: 'outlined', disabled: true }).children(
							CheckIcon(h),
							intl.formatMessage(commonMessages.installedLabel),
						)
					: Button(h, { type: 'colored', color: 'brand', disabled: installing })
							.on(
								'click',
								Message.ClickedInstall({
									projectId: hit.projectId,
									title: hit.title,
									projectType: hit.projectType,
									latestVersion: hit.latestVersion,
									iconUrl: hit.iconUrl === '' ? null : hit.iconUrl,
									targets: targetsOf(hit.versions, hit.categories),
								}),
							)
							.children(DownloadIcon(h), intl.formatMessage(commonMessages.installButton)),
				h.div
					.class('flex items-center gap-3 text-secondary tabular-nums')
					.children(
						h.span
							.class('flex items-center gap-1')
							.children(DownloadIcon(h).class('size-4'), compact(hit.downloads)),
						h.span
							.class('flex items-center gap-1')
							.children(HeartIcon(h).class('size-4'), compact(hit.follows)),
					),
			),
		)

const Pager = (h: H, intl: VIntl, page: number, pages: number) =>
	h.div.class('flex items-center justify-center gap-3').children(
		Button(h, { type: 'outlined', disabled: page === 0 })
			.on('click', Message.Paged({ page: page - 1 }))
			.children(LeftArrowIcon(h)),
		h.span
			.class('tabular-nums text-secondary')
			.children(intl.formatMessage(messages.page, { page: page + 1, pages })),
		Button(h, { type: 'outlined', disabled: page + 1 >= pages })
			.on('click', Message.Paged({ page: page + 1 }))
			.children(RightArrowIcon(h)),
	)
