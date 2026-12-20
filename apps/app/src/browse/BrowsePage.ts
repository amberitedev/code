import type { SearchHit } from '@amberite/contracts/modrinth'
import { SearchIndex } from '@amberite/contracts/modrinth'
import { Where } from '@amberite/client-runtime/instances'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { GetTags, SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { Pagination } from '@amberite/ui/components/base/Pagination'
import { getCategoryIcon, getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { ProjectCard } from '@amberite/ui/components/project/card/ProjectCard'
import { ProjectCardList } from '@amberite/ui/components/project/ProjectCardList'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, getProjectTypeCategoryMessage } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { OnboardingSidebar } from '../account/components/Onboarding.ts'
import { causeMessage } from '../causeMessage.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import { AlreadyInstalled, InstallModpack, InstallProject, loadersOf } from '../content/install.ts'
import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'
import {
	anyOf,
	clausesOf,
	FilterSection,
	filterGroups,
	HideInstalled,
	optionLabel,
	type FilterValue,
} from './BrowseFilters.ts'
import { InstallToInstanceModal, Picking } from './InstallToInstanceModal.ts'

/** The results per page the View menu offers. */
const VIEW_SIZES = [5, 10, 15, 20, 50, 100] as const

/** The project types Browse has tabs for, in the old order. */
const TABS = ['modpack', 'mod', 'resourcepack', 'datapack', 'shader', 'server'] as const

const messages = defineMessages({
	searchPlaceholder: { id: 'browse.search.placeholder', defaultMessage: 'Search {projectType}...' },
	noResults: { id: 'browse.no-results', defaultMessage: 'No results found for your query!' },
	viewPrefix: { id: 'browse.view-prefix', defaultMessage: 'View:' },
	relevance: { id: 'browse.sort.relevance', defaultMessage: 'Relevance' },
	downloads: { id: 'browse.sort.downloads', defaultMessage: 'Downloads' },
	follows: { id: 'browse.sort.follows', defaultMessage: 'Follows' },
	newest: { id: 'browse.sort.newest', defaultMessage: 'Date published' },
	updated: { id: 'browse.sort.updated', defaultMessage: 'Date updated' },
	installFailed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
	addToInstance: { id: 'app.browse.add-to-an-instance', defaultMessage: 'Add to an instance' },
	hideInstalledModpacks: {
		id: 'app.browse.hide-installed-modpacks',
		defaultMessage: 'Hide already installed',
	},
	backToInstance: { id: 'app.browse.back-to-instance', defaultMessage: 'Back to instance' },
	installingContent: { id: 'label.installing-content', defaultMessage: 'Installing content' },
	providedByInstance: {
		id: 'search.filter.locked.instance',
		defaultMessage: 'Provided by the instance',
	},
})

const SORT_LABELS = {
	relevance: messages.relevance,
	downloads: messages.downloads,
	follows: messages.follows,
	newest: messages.newest,
	updated: messages.updated,
} as const

const FilterValueSchema = Schema.Struct({ type: Schema.String, option: Schema.String })

const Message = UiSchema.TaggedEnum({
	Searched: { query: Schema.String },
	Sorted: { sort: SearchIndex },
	Viewed: { size: Schema.Number },
	Paged: { page: Schema.Number },
	ToggledFilter: { type: Schema.String, option: Schema.String },
	ClearedFilters: {},
	OpenedGroup: { id: Schema.String },
	ClosedGroup: { id: Schema.String },
	Unlocked: { id: Schema.String },
	HidInstalled: { hide: Schema.Boolean },
	ClickedInstall: {
		projectId: Schema.String,
		title: Schema.String,
		projectType: Schema.String,
		latestVersion: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
		targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
	},
	ClickedBack: {},
	ClosedPicker: {},
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
	AlreadyInstalled: AlreadyInstalled.fields,
	ClickedDuplicate: {},
	ClosedDuplicate: {},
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
		size: Schema.Number,
		page: Schema.Number,
		selected: Schema.Array(FilterValueSchema),
		/** Sections the user opened or closed, over each one's default. */
		opened: Schema.Record(Schema.String, Schema.Boolean),
		/** Locked sections (the instance's version and loader) the user unlocked. */
		unlocked: Schema.Array(Schema.String),
		hideInstalled: Schema.Boolean,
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
		tags: { query: GetTags, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
		results: {
			query: SearchProjects,
			args: ({ props, model, queries }) => {
				const instance = queries.instance[0]?.result
				const target =
					instance !== undefined && AsyncResult.isSuccess(instance) ? instance.value : undefined
				const locked = (id: string) => target !== undefined && !model.unlocked.includes(id)
				return {
					query: model.query,
					index: model.sort,
					offset: model.page * model.size,
					limit: model.size,
					filters: [
						anyOf('project_types', [props.projectType]),
						...(target !== undefined && locked('game_version')
							? [anyOf('game_versions', [target.gameVersion])]
							: []),
						...(target !== undefined &&
						locked('loader') &&
						target.loader !== 'vanilla' &&
						props.projectType === 'mod'
							? [anyOf('categories', [target.loader])]
							: []),
						...clausesOf(model.selected),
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
			size: 20,
			page: 0,
			selected: [],
			opened: {},
			unlocked: [],
			hideInstalled: false,
			installing: [],
			titles: {},
			picking: null,
			duplicating: null,
		}),
		update: {
			Searched: ($, { query }) => $.evolve({ query, page: 0 }),
			Sorted: ($, { sort }) => $.evolve({ sort, page: 0 }),
			Viewed: ($, { size }) => $.evolve({ size, page: 0 }),
			Paged: ($, { page }) => $.evolve({ page }),
			ToggledFilter: ($, { type, option }) =>
				$.evolve({
					page: 0,
					selected: (selected) =>
						selected.some((s) => s.type === type && s.option === option)
							? selected.filter((s) => !(s.type === type && s.option === option))
							: [...selected, { type, option }],
				}),
			ClearedFilters: ($) => $.evolve({ selected: [], page: 0 }),
			OpenedGroup: ($, { id }) => $.evolve({ opened: (opened) => ({ ...opened, [id]: true }) }),
			ClosedGroup: ($, { id }) => $.evolve({ opened: (opened) => ({ ...opened, [id]: false }) }),
			Unlocked: ($, { id }) => $.evolve({ unlocked: (ids) => [...ids, id], page: 0 }),
			HidInstalled: ($, { hide }) => $.evolve({ hideInstalled: hide }),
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
							versionId: null,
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
			ClickedBack: ($) =>
				$.props.instanceId === undefined
					? $.model
					: $.run(
							Router.push(AppRoute, {
								_tag: 'InstanceContent',
								params: { id: $.props.instanceId },
								search: {},
							}).pipe(Command.asNoop),
						),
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
			const instances = h.queries.instances
			const installedModpacks = new Set(
				AsyncResult.isSuccess(instances)
					? instances.value.flatMap(({ link }) =>
							link?._tag === 'ModrinthModpack' ? [link.projectId] : [],
						)
					: [],
			)
			const hideable = instanceId !== undefined || projectType === 'modpack'
			const search =
				instanceId === undefined
					? {}
					: { i: instanceId, ...(coreId === undefined ? {} : { core: coreId }) }
			const typeLabel = intl.formatMessage(getProjectTypeCategoryMessage(projectType)).toLowerCase()
			const tags = AsyncResult.isSuccess(h.queries.tags) ? h.queries.tags.value : undefined
			const groups = tags === undefined ? [] : filterGroups(intl, projectType, tags)
			const lockedGroup = (id: string) =>
				target !== undefined &&
				!model.unlocked.includes(id) &&
				(id === 'game_version' || (id === 'loader' && projectType === 'mod'))
			const providedOf = (id: string) =>
				id === 'game_version'
					? target?.gameVersion
					: id === 'loader' && target?.loader !== 'vanilla'
						? target?.loader
						: undefined
			const tabs = TABS.filter((tab) => target === undefined || tab !== 'modpack').filter(
				(tab) => target === undefined || tab !== 'server',
			)
			// What the old Browse hid from a card: loaders the filter or the type makes redundant.
			const excludeLoaders =
				model.selected.some((s) => s.type === 'loader') ||
				['resourcepack', 'datapack'].includes(projectType)
			const deprioritizedTags =
				tags?.loaders
					.filter((loader) => !loader.supportedProjectTypes.includes(projectType))
					.map((loader) => loader.name) ?? []
			const currentHref = AppRoute.Browse.href({ params: { projectType }, search })
			return PageLayout(h, {
				loading: AsyncResult.isInitial(h.queries.results),
				sidebar: h.div.class('group relative flex min-h-0 grow flex-col').children(
					h.div
						.class('flex min-h-0 grow flex-col')
						.attr('data-overlayscrollbars-initialize', '')
						.onMount(
							OverlayScrollbarsMount({
								self: true,
								fade: true,
								options: { overflow: { x: 'hidden', y: 'scroll' } },
							}),
						)
						.children(
							OnboardingSidebar(h, {}),
							h.div.class('flex flex-col').children(
								hideable &&
									HideInstalled(h, {
										label:
											instanceId === undefined
												? intl.formatMessage(messages.hideInstalledModpacks)
												: undefined,
										intl,
										value: model.hideInstalled,
										onInput: (hide) => Message.HidInstalled({ hide }),
									}),
								groups.map((group) =>
									FilterSection(h, {
										intl,
										group,
										selected: model.selected
											.filter((s) => s.type === group.id)
											.map((s) => s.option),
										open:
											model.opened[group.id] ??
											(lockedGroup(group.id) ||
												group.id.startsWith('category:') ||
												group.id === 'environment' ||
												group.id === 'license'),
										locked: lockedGroup(group.id),
										provided: optionLabel(groups, {
											type: group.id,
											option: providedOf(group.id) ?? '',
										}),
										onToggle: (option) => Message.ToggledFilter({ type: group.id, option }),
										onOpened: Message.OpenedGroup({ id: group.id }),
										onClosed: Message.ClosedGroup({ id: group.id }),
										onUnlock: Message.Unlocked({ id: group.id }),
									}),
								),
							),
						),
					h.div
						.class(
							'sidebar-scroll-fade pointer-events-none absolute inset-x-0 top-0 z-10 h-8 rotate-180 opacity-0 transition-opacity duration-200 group-data-[fade-top]:opacity-100',
						)
						.attr('aria-hidden', 'true'),
					h.div
						.class(
							'sidebar-scroll-fade pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 opacity-0 transition-opacity duration-200 group-data-[fade-bottom]:opacity-100',
						)
						.attr('aria-hidden', 'true'),
				),
				main: h.div.class('flex flex-col gap-2 p-6').children(
					target !== undefined &&
						h.div
							.class(
								'sticky top-0 z-20 -mx-6 -mt-6 mb-4 border-0 border-b border-solid border-surface-5 bg-surface-1 px-6 py-4',
							)
							.children(
								PageHeader(h, {
									title: target.name,
									divider: false,
									bottomPadding: false,
									mainClass: 'items-center',
									titleClass: 'leading-8',
									leading: [
										IconButton(h, {
											label: intl.formatMessage(messages.backToInstance),
											size: 'xl',
										})
											.attr('title', intl.formatMessage(messages.backToInstance))
											.on('click', Message.ClickedBack())
											.children(LeftArrowIcon(h)),
									],
									metadata: [
										PageHeaderMetadata(h).children(
											PageHeaderMetadataItem(h, {
												key: 'heading',
												children: [intl.formatMessage(messages.installingContent)],
											}).class('!text-primary'),
											PageHeaderMetadataItem(h, {
												key: 'game-version',
												icon: getCategoryIcon('gamepad-2'),
												children: [`Minecraft ${target.gameVersion}`],
											}).class('!text-primary'),
											PageHeaderMetadataItem(h, {
												key: 'loader',
												icon: getLoaderIcon(target.loader),
												children: [formatLoaderLabel(target.loader)],
											}).class('!text-primary'),
										),
									],
								}),
							),
					NavTabs(h, {
						key: 'tabs',
						props: {
							links: tabs.map((tab) => ({
								label: intl.formatMessage(getProjectTypeCategoryMessage(tab)),
								href: AppRoute.Browse.href({ params: { projectType: tab }, search }),
							})),
							route: currentHref,
							replace: true,
						},
					}),
					Input(h, {
						key: 'search',
						value: model.query,
						icon: SearchIcon,
						type: 'text',
						autocomplete: 'off',
						size: 'large',
						clearable: true,
						wrapperClass: 'w-full',
						placeholder: intl.formatMessage(messages.searchPlaceholder, {
							projectType: typeLabel,
						}),
						onInput: (value) => Message.Searched({ query: String(value ?? '') }),
						onClear: Message.Searched({ query: '' }),
					}),
					AsyncResult.match(h.queries.results, {
						onInitial: () => h.div.class('h-40'),
						onFailure: ({ cause }) =>
							EmptyState(h, { type: 'no-documents', heading: causeMessage(cause) }),
						onSuccess: ({ value }) => {
							const pages = Math.max(1, Math.ceil(value.totalHits / model.size))
							const pager = Pagination(h, {
								intl,
								page: model.page + 1,
								count: pages,
								onPage: (page) => Message.Paged({ page: page - 1 }),
							})
							const hits = model.hideInstalled
								? value.hits.filter(
										(hit) =>
											!(instanceId === undefined ? installedModpacks : installed).has(
												hit.projectId,
											),
									)
								: value.hits
							return [
								h.div.class('flex flex-wrap items-center gap-2').children(
									Combobox(h, {
										key: 'sort',
										prefix: 'Sort by: ',
										width: 'w-64',
										options: SearchIndex.literals.map((option) => ({
											value: option,
											label: intl.formatMessage(SORT_LABELS[option]),
										})),
										value: model.sort,
										onSelect: (sort) => Message.Sorted({ sort }),
									}),
									Combobox(h, {
										key: 'view',
										prefix: `${intl.formatMessage(messages.viewPrefix)} `,
										width: 'w-36',
										options: VIEW_SIZES.map((size) => ({ value: size, label: String(size) })),
										value: model.size,
										onSelect: (size) => Message.Viewed({ size }),
									}),
									pager.class('ml-auto'),
								),
								Pills(h, intl, {
									provided: ['game_version', 'loader']
										.filter(lockedGroup)
										.flatMap((id) => {
											const option = providedOf(id)
											return option === undefined ? [] : [{ id, option }]
										})
										.map(({ id, option }) => ({
											key: `provided:${id}`,
											label: optionLabel(groups, { type: id, option }),
										})),
									picked: model.selected.map((value) => ({
										key: `${value.type}:${value.option}`,
										label: optionLabel(groups, value),
										value,
									})),
								}),
								h.div.class('mt-1 [overflow-anchor:none]').children(
									hits.length === 0
										? h.section
												.class('offline text-center')
												.children(h.p.children(intl.formatMessage(messages.noResults)))
										: ProjectCardList(h).children(
												hits.map((hit) =>
													Card(h, intl, hit, {
														href: AppRoute.Description.href({
															params: { id: hit.projectId },
															search,
														}),
														installed: installed.has(hit.projectId),
														installing: model.installing.includes(hit.projectId),
														published: model.sort === 'newest',
														inInstance: instanceId !== undefined || projectType === 'modpack',
														projectType,
														excludeLoaders,
														deprioritizedTags,
													}),
												),
											),
									h.div.class('mt-3 flex justify-end').children(pager),
								),
							]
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
				GetTags.layer,
				LocalInstances.layer,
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

/** The filters in force under the pager: locked ones with a lock, picked ones that remove on click. */
const Pills = (
	h: H,
	intl: VIntl,
	{
		provided,
		picked,
	}: {
		readonly provided: ReadonlyArray<{ readonly key: string; readonly label: string }>
		readonly picked: ReadonlyArray<{
			readonly key: string
			readonly label: string
			readonly value: FilterValue
		}>
	},
) =>
	h.div.class('flex flex-wrap items-center gap-1 empty:hidden').children(
		picked.length > 1 &&
			TagItem(h, { onClick: Message.ClearedFilters() })
				.key('clear')
				.children(XIcon(h), 'Clear all filters'),
		picked.map(({ key, label, value }) =>
			TagItem(h, { onClick: Message.ToggledFilter(value) })
				.key(key)
				.children(XIcon(h), label),
		),
		provided.map(({ key, label }) =>
			TagItem(h)
				.key(key)
				.style({ '--_bg-color': 'var(--color-raised-bg)' })
				.attr('title', intl.formatMessage(messages.providedByInstance))
				.children(LockIcon(h), label),
		),
	)

/** The tags a card shows: its categories and loaders, with a modpack's own loaders in place of `mrpack`. */
const cardTags = (hit: SearchHit, displayOnly: boolean) => {
	const tags = new Set(displayOnly ? hit.displayCategories : hit.categories)
	for (const loader of hit.loaders) if (loader !== 'mrpack') tags.add(loader)
	if (hit.loaders.includes('mrpack'))
		for (const loader of hit.projectLoaderFields?.mrpackLoaders ?? []) tags.add(loader)
	return [...tags]
}

/** A search result: its icon, name and author, summary, tags, stats, and installing it. */
const Card = (
	h: H,
	intl: VIntl,
	hit: SearchHit,
	{
		href,
		installed,
		installing,
		published,
		inInstance,
		projectType,
		excludeLoaders,
		deprioritizedTags,
	}: {
		readonly href: string
		readonly installed: boolean
		readonly installing: boolean
		readonly published: boolean
		readonly inInstance: boolean
		readonly projectType: string
		readonly excludeLoaders: boolean
		readonly deprioritizedTags: ReadonlyArray<string>
	},
) =>
	ProjectCard(h, {
		key: hit.projectId,
		intl,
		link: href,
		iconUrl: hit.iconUrl ?? null,
		tintBy: hit.projectId,
		title: hit.title,
		author:
			hit.organization == null
				? {
						name: hit.author,
						link: AppRoute.User.href({ params: { user: hit.authorId ?? hit.author } }),
					}
				: {
						name: hit.organization,
						link: `https://modrinth.com/organization/${hit.organizationId}`,
					},
		summary: hit.description,
		tags: cardTags(hit, true),
		allTags: cardTags(hit, false),
		downloads: hit.downloads,
		followers: hit.follows,
		date: Date.parse(published ? hit.dateCreated : hit.dateModified),
		dateType: published ? 'published' : 'updated',
		excludeLoaders,
		deprioritizedTags,
		environment: ['mod', 'modpack'].includes(projectType)
			? hit.projectLoaderFields?.environment?.[0]
			: undefined,
		actions: installed
			? Button(h, { disabled: true })
					.key('installed')
					.children(CheckIcon(h), intl.formatMessage(commonMessages.installedLabel))
			: Button(h, { disabled: installing })
					.key('install')
					.on(
						'click',
						Message.ClickedInstall({
							projectId: hit.projectId,
							title: hit.title,
							projectType,
							latestVersion: hit.versionId,
							iconUrl: hit.iconUrl ?? null,
							targets: targetsOf(hit.projectLoaderFields?.gameVersions ?? [], hit.loaders),
						}),
					)
					.children(
						PlusIcon(h),
						inInstance
							? intl.formatMessage(commonMessages.installButton)
							: intl.formatMessage(messages.addToInstance),
					),
	})
