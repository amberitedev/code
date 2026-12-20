import type { SearchHit } from '@amberite/contracts/modrinth'
import { SearchIndex } from '@amberite/contracts/modrinth'
import { Where } from '@amberite/client-runtime/instances'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { GetProject, GetTags, SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { PhotosensitivityWarningModal } from '@amberite/ui/components/modal/PhotosensitivityWarningModal'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { GhostBlock } from '@amberite/ui/components/base/GhostBlock'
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
import { useGhostReveal } from '@amberite/ui/composables/use-ghost-reveal'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, getProjectTypeCategoryMessage } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import {
	Command,
	Component,
	Head,
	Mount,
	Router,
	Subscription,
	UiSchema,
	type View,
} from 'effect/ui'
import { Html } from 'effect/ui/html'

import { OnboardingSidebar } from '../account/components/Onboarding.ts'
import { causeMessage } from '../causeMessage.ts'
import { InstanceIcon } from '../components/InstanceIcon.ts'
import { CopyText } from '../CopyText.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import {
	AlreadyInstalled,
	InstallModpack,
	InstallProject,
	InstallServerProject,
	loadersOf,
	ServerInstall,
} from '../content/install.ts'
import { JoinServerProject } from '../playing/commands.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { ServerPings } from '../playing/components/InstanceWorlds.ts'
import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { DependsOn, DependsOnDebounce } from './DependsOn.ts'
import {
	advancedIds,
	anyOf,
	clausesOf,
	DEPENDENCY_TYPES,
	DEPENDS_ON,
	type DependencyType,
	linkedDependency,
	formatDependencyOption,
	parseDependencyOption,
	FilterSection,
	filterGroups,
	HideInstalled,
	LINKED,
	optionLabel,
	serverClausesOf,
	settle,
	serverFilterGroups,
	type FilterGroup,
	type FilterValue,
} from './BrowseFilters.ts'
import {
	AddServerToInstance,
	AddServerToInstanceModal,
	ServerToAdd,
} from './AddServerToInstance.ts'
import { InstallToInstanceModal, Picking } from './InstallToInstanceModal.ts'
import {
	BrowseSettingsLayer,
	readAdvancedPrefs,
	SaveAdvancedPrefs,
	SaveBrowseSetting,
} from './BrowseSettings.ts'

/** Waits for typing in the search box to pause; a newer keystroke cancels the wait. */
class SearchDebounce extends Command.Service<SearchDebounce>()('browse/SearchDebounce', {
	args: { text: Schema.String },
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.sleep('200 millis')))
}

/** Results are on their way with none to show: the first load, or a search after one found nothing. */
const ghosted = (
	results: AsyncResult.AsyncResult<{ readonly hits: ReadonlyArray<unknown> }, unknown>,
) =>
	AsyncResult.isInitial(results) ||
	(results.waiting && AsyncResult.isSuccess(results) && results.value.hits.length === 0)

/** One ghost per result, in the card's own box, so the real cards land in place. */
const GhostCards = <M>(h: Html.H<M>, count: number) =>
	ProjectCardList(h)
		.attr('aria-busy', 'true')
		.children(
			Array.from({ length: count }, (_, n) =>
				h.div
					.key(`ghost-${n}`)
					.class(
						'flex h-[134px] gap-3 overflow-hidden rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4',
					)
					.children(
						GhostBlock(h).class('aspect-square h-full shrink-0 rounded-xl!'),
						h.div
							.class('flex grow flex-col gap-2.5')
							.children(
								GhostBlock(h).class('h-6 w-56 max-w-full'),
								GhostBlock(h).class('h-4 w-2/3'),
								GhostBlock(h).class('mt-auto h-6 w-72 max-w-full'),
							),
					),
			),
		)

/** The results per page the View menu offers. */
const VIEW_SIZES = [5, 10, 15, 20, 50, 100] as const

/** The project types Browse has tabs for, in the old order. */
const TABS = ['modpack', 'mod', 'resourcepack', 'datapack', 'shader', 'server'] as const

/**
 * The filters an instance decides until they are unlocked, as the old Browse gave them: none for
 * resource packs, which fit any version, and the vanilla shader loader in place of the version.
 */
export const providedBy = (
	projectType: string,
	target: { readonly gameVersion: string; readonly loader: string } | undefined,
) => {
	if (target === undefined || projectType === 'resourcepack') return []
	if (projectType === 'shader' && target.loader === 'vanilla')
		return [{ id: 'loader', option: 'vanilla' }]
	return [
		{ id: 'game_version', option: target.gameVersion },
		...(projectType === 'mod' && ['fabric', 'forge', 'quilt', 'neoforge'].includes(target.loader)
			? [{ id: 'loader', option: target.loader }]
			: []),
	]
}

const messages = defineMessages({
	searchPlaceholder: { id: 'browse.search.placeholder', defaultMessage: 'Search {projectType}...' },
	noResults: { id: 'browse.no-results', defaultMessage: 'No results found for your query!' },
	viewPrefix: { id: 'browse.view-prefix', defaultMessage: 'View:' },
	relevance: { id: 'browse.sort.relevance', defaultMessage: 'Relevance' },
	downloads: { id: 'browse.sort.downloads', defaultMessage: 'Downloads' },
	follows: { id: 'browse.sort.follows', defaultMessage: 'Follows' },
	newest: { id: 'browse.sort.newest', defaultMessage: 'Date published' },
	updated: { id: 'browse.sort.updated', defaultMessage: 'Date updated' },
	plays: { id: 'browse.sort.verified-plays', defaultMessage: 'Verified Plays' },
	players: { id: 'browse.sort.players', defaultMessage: 'Players' },
	followers: { id: 'browse.sort.followers', defaultMessage: 'Followers' },
	datePublished: { id: 'browse.sort.date-published', defaultMessage: 'Date Published' },
	dateUpdated: { id: 'browse.sort.date-updated', defaultMessage: 'Date Updated' },
	addServerFailed: { id: 'app.browse.add-server.failed', defaultMessage: 'Could not add {server}' },
	alreadyAdded: { id: 'app.browse.already-added', defaultMessage: 'Already added' },
	playFailed: { id: 'browse.server.play-failed', defaultMessage: 'Could not start the game' },
	installFailed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
	addToInstance: { id: 'app.browse.add-to-an-instance', defaultMessage: 'Add to an instance' },
	hideInstalledModpacks: {
		id: 'app.browse.hide-installed-modpacks',
		defaultMessage: 'Hide already installed',
	},
	hideAddedServers: {
		id: 'app.browse.hide-added-servers',
		defaultMessage: 'Hide servers already added',
	},
	projectActions: { id: 'app.browse.project-actions.label', defaultMessage: 'Project actions' },
	backToInstance: { id: 'app.browse.back-to-instance', defaultMessage: 'Back to instance' },
	installing: { id: 'app.browse.server.installing', defaultMessage: 'Installing' },
	installingContent: { id: 'label.installing-content', defaultMessage: 'Installing content' },
	dependsOnPill: { id: 'search.filter.dependent_project', defaultMessage: 'Depends on: {project}' },
	includesPill: { id: 'search.filter.included_projects', defaultMessage: 'Includes: {projects}' },
	excludesPill: { id: 'search.filter.excluded_projects', defaultMessage: 'Excludes: {projects}' },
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
	'minecraft_java_server.verified_plays_2w': messages.plays,
	'minecraft_java_server.ping.data.players_online': messages.players,
	date_created: messages.datePublished,
	date_modified: messages.dateUpdated,
} as const

/** The server filter sections that start closed. */
const CLOSED_SERVER_GROUPS = [
	'server_category_minecraft_server_meta',
	'server_category_minecraft_server_community',
	'server_game_version',
	'server_status',
]

/** The sorts each kind of search offers: servers rank by plays and players, not downloads. */
const SORTS = {
	project: ['relevance', 'downloads', 'follows', 'newest', 'updated'],
	server: [
		'relevance',
		'minecraft_java_server.verified_plays_2w',
		'minecraft_java_server.ping.data.players_online',
		'follows',
		'date_created',
		'date_modified',
	],
} as const satisfies Record<string, ReadonlyArray<typeof SearchIndex.Type>>

// `follows` is labelled "Followers" on the Servers tab.
const sortOf = (projectType: string, sort: typeof SearchIndex.Type) =>
	(SORTS[projectType === 'server' ? 'server' : 'project'] as ReadonlyArray<string>).includes(sort)
		? sort
		: 'relevance'

const sortLabel = (projectType: string, sort: keyof typeof SORT_LABELS) =>
	projectType === 'server' && sort === 'follows' ? messages.followers : SORT_LABELS[sort]

const FilterValueSchema = Schema.Struct({
	type: Schema.String,
	option: Schema.String,
	negative: Schema.optional(Schema.Boolean),
})

const DependencyTypeSchema = Schema.Literals(DEPENDENCY_TYPES)

const Message = UiSchema.TaggedEnum({
	Searched: { query: Schema.String },
	SettledSearch: { text: Schema.String },
	ShowedGhosts: {},
	StuckHeader: { stuck: Schema.Boolean },
	Sorted: { sort: SearchIndex },
	Viewed: { size: Schema.Number },
	Paged: { page: Schema.Number },
	ToggledFilter: { type: Schema.String, option: Schema.String, negative: Schema.Boolean },
	ToggledSubOptions: { id: Schema.String },
	SearchedOptions: { id: Schema.String, query: Schema.String },
	ChangedMenu: { id: Schema.String, open: Schema.Boolean },
	ClickedCopyLink: { url: Schema.String },
	Copied: {},
	ToggledAllVersions: { all: Schema.Boolean },
	ChangedDependsOpen: { open: Schema.Boolean },
	TypedDependsOn: { text: Schema.String },
	SettledDependsOn: { text: Schema.String },
	PickedDependsOn: { id: Schema.String },
	RemovedDependsOn: { id: Schema.String },
	ClearedDependsOn: { negative: Schema.Boolean },
	ExcludedDependsOn: { id: Schema.String },
	ChangedDependencyTypes: { open: Schema.Boolean },
	ToggledDependencyType: { type: DependencyTypeSchema },
	ClosedWarning: {},
	DismissedWarning: { dontShowAgain: Schema.Boolean },
	ClearedFilters: {},
	OpenedGroup: { id: Schema.String },
	ClosedGroup: { id: Schema.String },
	Unlocked: { id: Schema.String },
	Relocked: { id: Schema.String },
	HidInstalled: { hide: Schema.Boolean },
	ClickedInstall: {
		projectId: Schema.String,
		title: Schema.String,
		projectType: Schema.String,
		latestVersion: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
		targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
	},
	InstallServerForPlay: { server: Schema.Struct(ServerInstall.fields) },
	ClickedPlay: { server: Schema.Struct(ServerInstall.fields) },
	Played: { projectId: Schema.String },
	NeededMinecraftAccount: { projectId: Schema.String },
	FailedPlay: { projectId: Schema.String, reason: Schema.String },
	ClosedMinecraftRequired: {},
	ClickedAddServer: { server: ServerToAdd },
	ClosedAddServer: {},
	AddedServer: { projectId: Schema.String },
	FailedAddServer: { name: Schema.String, reason: Schema.String },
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
		/** Options a link picked, in the old query's `categories:fabric` form. */
		filters: Schema.optional(Schema.Array(Schema.String)),
		/** Projects a link asked to depend on (the old `dep`). */
		dependencies: Schema.optional(Schema.Array(Schema.String)),
		/** A link hid what the instance has (the old `ai=true`). */
		hideInstalled: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		/** What the search box holds, and the part of it the results have caught up to. */
		text: Schema.String,
		/** Ghost cards have stood in for the results, so the results fade in when they land. */
		hadGhosts: Schema.Boolean,
		/** The instance header has scrolled to the top and sticks there. */
		headerStuck: Schema.Boolean,
		query: Schema.String,
		sort: SearchIndex,
		size: Schema.Number,
		page: Schema.Number,
		selected: Schema.Array(FilterValueSchema),
		/** What each searchable section's search box holds. */
		searches: Schema.Record(Schema.String, Schema.String),
		/** What the "Depends on" search box holds, and the part of it the search has caught up to. */
		dependsOpen: Schema.Boolean,
		dependsText: Schema.String,
		dependsQuery: Schema.String,
		/** The dependency kinds ticked in the open menu; the menu is open while `typesOpen`. */
		draftTypes: Schema.Array(DependencyTypeSchema),
		typesOpen: Schema.Boolean,
		/** Snapshots and other pre-releases are listed among the game versions. */
		allVersions: Schema.Boolean,
		/** Sections the user opened or closed, over each one's default. */
		opened: Schema.Record(Schema.String, Schema.Boolean),
		/** Locked sections (the instance's version and loader) the user unlocked. */
		unlocked: Schema.Array(Schema.String),
		hideInstalled: Schema.Boolean,
		/** The project whose right-click menu is open. */
		menu: Schema.NullOr(Schema.String),
		/** The photosensitivity warning is showing. */
		warning: Schema.Boolean,
		installing: Schema.Array(Schema.String),
		minecraftRequired: Schema.Boolean,
		/** The server waiting for an instance to go into. */
		addingServer: Schema.NullOr(ServerToAdd),
		/** Servers added to an instance since the page opened. */
		addedServers: Schema.Array(Schema.String),
		/** Servers installed to be played, once the install finishes. */
		playing: Schema.Record(Schema.String, Schema.Struct(ServerInstall.fields)),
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
		// The projects "Depends on" names, to show their titles and icons.
		dependents: {
			queryMany: GetProject,
			args: ({ model }) =>
				[
					...new Set(
						model.selected
							.filter((s) => s.type === DEPENDS_ON)
							.map((s) => parseDependencyOption(s.option).projectId),
					),
				].map((id) => ({ id })),
		},
		// A project id typed in the search finds that project, as the old box did.
		dependsById: {
			queryMany: GetProject,
			args: ({ model }) =>
				model.dependsOpen && /^[A-Za-z0-9]{8}$/.test(model.dependsQuery)
					? [{ id: model.dependsQuery }]
					: [],
		},
		dependsMatches: {
			queryMany: SearchProjects,
			args: ({ model }) =>
				!model.dependsOpen
					? []
					: [
							{
								query: model.dependsQuery,
								index: 'relevance' as const,
								offset: 0,
								limit: 10,
								filters: [
									anyOf('project_types', ['mod', 'resourcepack', 'shader', 'datapack', 'plugin']),
								],
							},
						],
		},
		tags: { query: GetTags, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		pings: {
			query: ServerPings,
			args: ({ props, queries }) => ({
				addresses:
					props.projectType === 'server' && AsyncResult.isSuccess(queries.results)
						? queries.results.value.hits.flatMap((hit) =>
								hit.minecraftJavaServer?.address ? [hit.minecraftJavaServer.address] : [],
							)
						: [],
			}),
		},
		instances: { query: LocalInstances, args: () => ({}) },
		results: {
			query: SearchProjects,
			args: ({ props, model, queries }) => {
				const instance = queries.instance[0]?.result
				const target =
					instance !== undefined && AsyncResult.isSuccess(instance) ? instance.value : undefined
				const selected = settle(
					model.selected,
					props.projectType,
					AsyncResult.isSuccess(queries.tags) ? queries.tags.value : undefined,
				)
				if (props.projectType === 'server')
					return {
						query: model.query,
						index: SORTS.server.includes(model.sort as never) ? model.sort : 'relevance',
						offset: model.page * model.size,
						limit: model.size,
						filters: [
							anyOf('project_types', ['minecraft_java_server']),
							...serverClausesOf(selected),
						],
					}
				return {
					query: model.query,
					index: SORTS.project.includes(model.sort as never) ? model.sort : 'relevance',
					offset: model.page * model.size,
					limit: model.size,
					filters: [
						anyOf('project_types', [props.projectType]),
						...providedBy(props.projectType, target)
							.filter(({ id }) => !model.unlocked.includes(id))
							.map(({ id, option }) =>
								anyOf(id === 'game_version' ? 'game_versions' : 'categories', [option]),
							),
						...clausesOf(selected, props.projectType),
					],
				}
			},
		},
	},
})
	.make({
		init: ({ props }) => ({
			text: '',
			hadGhosts: false,
			headerStuck: false,
			query: '',
			sort: 'relevance',
			size: 20,
			page: 0,
			// Servers start on the ones that answered Modrinth's last ping.
			selected:
				props.projectType === 'server'
					? [{ type: 'server_status', option: 'online' }]
					: [
							...((props.filters ?? []).length > 0 || (props.dependencies ?? []).length > 0
								? (props.filters ?? []).map((option) => ({ type: LINKED, option }))
								: // A page opened without a link keeps the exclusions saved from the last one.
									advancedIds(props.projectType)
										.filter((id) => readAdvancedPrefs().includes(id))
										.map((option) => ({ type: 'advanced', option, negative: true }))),
							...(props.dependencies ?? []).map(linkedDependency),
						],
			allVersions: false,
			searches: {},
			dependsOpen: false,
			dependsText: '',
			dependsQuery: '',
			draftTypes: [],
			typesOpen: false,
			opened: {},
			unlocked: [],
			hideInstalled: props.hideInstalled === true,
			menu: null,
			warning: false,
			installing: [],
			minecraftRequired: false,
			playing: {},
			addingServer: null,
			addedServers: [],
			titles: {},
			picking: null,
			duplicating: null,
		}),
		update: {
			// Typing waits for a pause before it searches, as the old App did; clearing searches at once.
			Searched: ($, { query }) =>
				query === ''
					? $.evolve({ text: '', query: '', page: 0 })
					: $.evolve({ text: query }).run(
							SearchDebounce.make({ text: query }).pipe(
								Command.map(() => Message.SettledSearch({ text: query })),
							),
						),
			SettledSearch: ($, { text }) =>
				text === $.model.text ? $.evolve({ query: text, page: 0 }) : $.model,
			ShowedGhosts: ($) => $.evolve({ hadGhosts: true }),
			StuckHeader: ($, { stuck }) => $.evolve({ headerStuck: stuck }),
			Sorted: ($, { sort }) => $.evolve({ sort, page: 0 }),
			Viewed: ($, { size }) => $.evolve({ size, page: 0 }),
			Paged: ($, { page }) => $.evolve({ page }),
			// Picking what is picked again clears it; picking it the other way (include or exclude) flips it.
			ToggledFilter: ($, { type, option, negative }) => {
				const settled = settle(
					$.model.selected,
					$.props.projectType,
					AsyncResult.isSuccess($.queries.tags) ? $.queries.tags.value : undefined,
				)
				const others = settled.filter((s) => !(s.type === type && s.option === option))
				const removed = settled.some(
					(s) => s.type === type && s.option === option && (s.negative ?? false) === negative,
				)
				const selected = removed
					? others
					: [...others, { type, option, ...(negative ? { negative } : {}) }]
				const next = $.evolve({ page: 0, selected })
				if (type !== 'advanced') return next
				const settings = AsyncResult.isSuccess($.queries.settings)
					? $.queries.settings.value
					: undefined
				const warn =
					!removed &&
					option === 'epilepsy_triggers' &&
					settings?.dismissedPhotosensitivityFilterWarning === false &&
					!readAdvancedPrefs().includes(option)
				return (warn ? next.evolve({ warning: true }) : next).run(
					SaveAdvancedPrefs.make({
						selected: selected.filter((s) => s.type === 'advanced').map((s) => s.option),
						offered: advancedIds($.props.projectType),
					}).pipe(Command.map(() => Message.Copied())),
				)
			},
			ToggledSubOptions: ($, { id }) =>
				$.evolve({ opened: (opened) => ({ ...opened, [id]: !opened[id] }) }),
			SearchedOptions: ($, { id, query }) =>
				$.evolve({ searches: (searches) => ({ ...searches, [id]: query }) }),
			ToggledAllVersions: ($, { all }) => $.evolve({ allVersions: all }),
			ClearedFilters: ($) =>
				$.evolve({ selected: [], page: 0 }).run(
					SaveAdvancedPrefs.make({
						selected: [],
						offered: advancedIds($.props.projectType),
					}).pipe(Command.map(() => Message.Copied())),
				),
			ChangedDependsOpen: ($, { open }) => $.evolve({ dependsOpen: open }),
			TypedDependsOn: ($, { text }) =>
				text === ''
					? $.evolve({ dependsText: '', dependsQuery: '' })
					: $.evolve({ dependsText: text }).run(
							DependsOnDebounce.make({ text }).pipe(
								Command.map(() => Message.SettledDependsOn({ text })),
							),
						),
			SettledDependsOn: ($, { text }) =>
				text === $.model.dependsText ? $.evolve({ dependsQuery: text }) : $.model,
			// A modpack collects projects; any other type has the one.
			PickedDependsOn: ($, { id }) => {
				const others = $.model.selected.filter((s) => s.type !== DEPENDS_ON)
				const kept = $.model.selected.filter((s) => s.type === DEPENDS_ON)
				const next =
					$.props.projectType === 'modpack'
						? [
								...others,
								...kept,
								...(kept.some((s) => parseDependencyOption(s.option).projectId === id)
									? []
									: [{ type: DEPENDS_ON, option: id }]),
							]
						: [...others, { type: DEPENDS_ON, option: formatDependencyOption(id, ['required']) }]
				return $.evolve({
					selected: next,
					page: 0,
					dependsOpen: false,
					dependsText: '',
					dependsQuery: '',
				})
			},
			RemovedDependsOn: ($, { id }) =>
				$.evolve({
					selected: $.model.selected.filter(
						(s) => s.type !== DEPENDS_ON || parseDependencyOption(s.option).projectId !== id,
					),
					typesOpen: false,
					page: 0,
				}),
			ClearedDependsOn: ($, { negative }) =>
				$.evolve({
					selected: $.model.selected.filter(
						(s) => s.type !== DEPENDS_ON || (s.negative === true) !== negative,
					),
					page: 0,
				}),
			ExcludedDependsOn: ($, { id }) =>
				$.evolve({
					selected: $.model.selected.map((s) =>
						s.type === DEPENDS_ON && parseDependencyOption(s.option).projectId === id
							? { ...s, negative: s.negative !== true }
							: s,
					),
					page: 0,
				}),
			// Ticks apply when the menu closes, and never leave none.
			ChangedDependencyTypes: ($, { open }) => {
				const current = $.model.selected.find((s) => s.type === DEPENDS_ON)
				if (open)
					return $.evolve({
						typesOpen: true,
						draftTypes: current === undefined ? [] : parseDependencyOption(current.option).types,
					})
				if (current === undefined) return $.evolve({ typesOpen: false })
				const types: ReadonlyArray<DependencyType> =
					$.model.draftTypes.length === 0 ? ['required'] : $.model.draftTypes
				const { projectId } = parseDependencyOption(current.option)
				return $.evolve({
					typesOpen: false,
					page: 0,
					selected: $.model.selected.map((s) =>
						s.type === DEPENDS_ON ? { ...s, option: formatDependencyOption(projectId, types) } : s,
					),
				})
			},
			ToggledDependencyType: ($, { type }) =>
				$.evolve({
					draftTypes: $.model.draftTypes.includes(type)
						? $.model.draftTypes.filter((t) => t !== type)
						: [...$.model.draftTypes, type],
				}),
			ClosedWarning: ($) => $.evolve({ warning: false }),
			DismissedWarning: ($, { dontShowAgain }) =>
				dontShowAgain
					? $.run(
							SaveBrowseSetting.make({
								key: 'dismissedPhotosensitivityFilterWarning',
								value: true,
							}).pipe(Command.map(() => Message.Copied())),
						)
					: $.model,
			OpenedGroup: ($, { id }) => {
				const next = $.evolve({ opened: (opened) => ({ ...opened, [id]: true }) })
				// The Advanced section's state is kept between sessions, as in the old App.
				return id === 'advanced'
					? next.run(
							SaveBrowseSetting.make({ key: 'advancedFiltersCollapsed', value: false }).pipe(
								Command.map(() => Message.Copied()),
							),
						)
					: next
			},
			ClosedGroup: ($, { id }) => {
				const next = $.evolve({ opened: (opened) => ({ ...opened, [id]: false }) })
				// The Advanced section's state is kept between sessions, as in the old App.
				return id === 'advanced'
					? next.run(
							SaveBrowseSetting.make({ key: 'advancedFiltersCollapsed', value: true }).pipe(
								Command.map(() => Message.Copied()),
							),
						)
					: next
			},
			// The section stays open on its options, as the old one did around its unlock button.
			Unlocked: ($, { id }) =>
				$.evolve({
					unlocked: (ids) => [...ids, id],
					opened: (opened) => ({ ...opened, [id]: true }),
					page: 0,
				}),
			Relocked: ($, { id }) =>
				$.evolve({
					unlocked: (ids) => ids.filter((unlocked) => unlocked !== id),
					selected: (selected) => selected.filter((s) => s.type !== id),
					opened: (opened) => ({ ...opened, [id]: false }),
					page: 0,
				}),
			// Modpacks keep the choice in the settings, as the old App did; an instance's is this page's.
			HidInstalled: ($, { hide }) =>
				$.props.projectType === 'modpack'
					? $.run(
							SaveBrowseSetting.make({ key: 'hideInstalledModpacks', value: hide }).pipe(
								Command.map(() => Message.Copied()),
							),
						)
					: $.evolve({ hideInstalled: hide }),
			ChangedMenu: ($, { id, open }) =>
				open ? $.evolve({ menu: id }) : $.model.menu === id ? $.evolve({ menu: null }) : $.model,
			ClickedCopyLink: ($, { url }) =>
				$.evolve({ menu: null }).run(
					CopyText.make({ text: url }).pipe(Command.map(() => Message.Copied())),
				),
			Copied: ($) => $.model,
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
			// Plays the server from the instance that has it, installing one first if none does.
			ClickedPlay: ($, { server }) =>
				$.evolve({
					installing: (ids) => [...ids, server.projectId],
					titles: (titles) => ({ ...titles, [server.projectId]: server.name }),
				}).run(join(server)),
			InstallServerForPlay: ($, { server }) =>
				$.evolve({ playing: (playing) => ({ ...playing, [server.projectId]: server }) }).run(
					InstallServerProject.make(server),
				),
			Played: ($, { projectId }) => $.evolve(without(projectId)),
			NeededMinecraftAccount: ($, { projectId }) =>
				$.evolve(without(projectId)).evolve({ minecraftRequired: true }),
			ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
			FailedPlay: ($, { projectId, reason }) =>
				$.evolve(without(projectId)).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.playFailed),
							text: reason,
							type: 'error',
						},
					}),
				),
			// With an instance open the server goes straight into it, otherwise the user picks one.
			ClickedAddServer: ($, { server }) =>
				$.props.instanceId === undefined
					? $.evolve({ addingServer: server })
					: $.run(
							AddServerToInstance.make({
								where: whereOf($.props.coreId),
								instanceId: $.props.instanceId,
								...server,
							}).pipe(
								Command.match({
									onSuccess: () => Message.AddedServer({ projectId: server.projectId }),
									onFailure: (error) =>
										Message.FailedAddServer({ name: server.name, reason: error.reason }),
								}),
							),
						),
			FailedAddServer: ($, { name, reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.addServerFailed, { server: name }),
							text: reason,
							type: 'error',
						},
					}),
				),
			ClosedAddServer: ($) => $.evolve({ addingServer: null }),
			AddedServer: ($, { projectId }) => $.evolve({ addedServers: (ids) => [...ids, projectId] }),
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
			Installed: ($, { projectId }) => {
				const server = $.model.playing[projectId]
				return server === undefined
					? $.evolve({ installing: (ids) => ids.filter((id) => id !== projectId) })
					: $.run(join(server))
			},
			InstallFailed: ($, { projectId, reason }) =>
				$.evolve(without(projectId)).send(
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
		subscriptions: ({ model, queries }) => [
			!model.hadGhosts &&
				ghosted(queries.results) &&
				Subscription.make('ghosts', null, () => Stream.make(Message.ShowedGhosts())),
		],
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
			const settings = AsyncResult.isSuccess(h.queries.settings)
				? h.queries.settings.value
				: undefined
			const pings = AsyncResult.isSuccess(h.queries.pings) ? h.queries.pings.value : undefined
			const serverProjectIds = new Set(
				AsyncResult.isSuccess(instances)
					? instances.value.flatMap(({ link }) =>
							link?._tag === 'ServerProject'
								? [link.projectId]
								: link?._tag === 'ServerProjectModpack'
									? [link.serverProjectId]
									: [],
						)
					: [],
			)
			const hideInstalled =
				projectType === 'modpack' ? settings?.hideInstalledModpacks === true : model.hideInstalled
			const hideable = instanceId !== undefined || projectType === 'modpack'
			const search =
				instanceId === undefined
					? {}
					: { i: instanceId, ...(coreId === undefined ? {} : { core: coreId }) }
			// The tabs also keep whether the instance's content is hidden, as the old links did.
			const tabSearch =
				model.hideInstalled && instanceId !== undefined ? { ...search, ai: 'true' } : search
			const typeLabel = intl.formatMessage(getProjectTypeCategoryMessage(projectType)).toLowerCase()
			const tags = AsyncResult.isSuccess(h.queries.tags) ? h.queries.tags.value : undefined
			const selected = settle(model.selected, projectType, tags)
			const versions = { all: model.allVersions, selected }
			const groups =
				tags === undefined
					? []
					: projectType === 'server'
						? serverFilterGroups(intl, tags, versions)
						: filterGroups(intl, projectType, tags, versions)
			const provided = providedBy(projectType, target)
			const providedOf = (id: string) => provided.find((filter) => filter.id === id)?.option
			const lockedGroup = (id: string) =>
				providedOf(id) !== undefined && !model.unlocked.includes(id)
			const tabs = TABS.filter((tab) => target === undefined || tab !== 'modpack').filter(
				(tab) => target === undefined || tab !== 'server',
			)
			// What the old Browse hid from a card: loaders the filter or the type makes redundant.
			const excludeLoaders =
				selected.some((s) => s.type === 'loader' && !s.negative) ||
				['resourcepack', 'datapack'].includes(projectType)
			const deprioritizedTags =
				tags?.loaders
					.filter((loader) => !loader.supportedProjectTypes.includes(projectType))
					.map((loader) => loader.name) ?? []
			const dependencyProjects = new Map(
				h.queries.dependents.flatMap(({ result }) =>
					AsyncResult.isSuccess(result)
						? [
								[
									result.value.id,
									{ title: result.value.title, iconUrl: result.value.iconUrl },
								] as const,
							]
						: [],
				),
			)
			// The projects a picked dependency names, by id or slug: either finds its title.
			const dependencyTitle = (id: string) =>
				[...dependencyProjects.entries()].find(([key]) => key === id)?.[1].title ?? id
			const dependsMatch = h.queries.dependsMatches[0]?.result
			const byId = h.queries.dependsById[0]?.result
			const idHit =
				byId !== undefined && AsyncResult.isSuccess(byId)
					? [{ id: byId.value.id, title: byId.value.title, iconUrl: byId.value.iconUrl }]
					: []
			const dependsResults =
				dependsMatch !== undefined && AsyncResult.isSuccess(dependsMatch)
					? [
							...idHit,
							...dependsMatch.value.hits
								.map((hit) => ({ id: hit.projectId, title: hit.title, iconUrl: hit.iconUrl }))
								.filter((hit) => !idHit.some((found) => found.id === hit.id)),
						].filter(
							(hit) =>
								!selected.some(
									(s) =>
										s.type === DEPENDS_ON && parseDependencyOption(s.option).projectId === hit.id,
								),
						)
					: undefined
			const currentHref = AppRoute.Browse.href({ params: { projectType }, search })
			const results = h.queries.results
			const loaded = AsyncResult.isSuccess(results) ? results.value : undefined
			const pager = Pagination(h, {
				intl,
				page: model.page + 1,
				count: loaded === undefined ? 1 : Math.max(1, Math.ceil(loaded.totalHits / model.size)),
				onPage: (page) => Message.Paged({ page: page - 1 }),
			})
			const added = (id: string) =>
				projectType === 'server'
					? serverProjectIds.has(id) || model.addedServers.includes(id)
					: (instanceId === undefined ? installedModpacks : installed).has(id)
			const hits =
				loaded === undefined
					? []
					: hideInstalled
						? loaded.hits.filter((hit) => !added(hit.projectId))
						: loaded.hits
			return PageLayout(h, {
				loading: AsyncResult.isInitial(results),
				sidebar: h.div.class('flex flex-col').children(
					OnboardingSidebar(h, {}),
					h.div.class('flex flex-col').children(
						hideable &&
							HideInstalled(h, {
								label:
									projectType === 'server' && instanceId !== undefined
										? intl.formatMessage(messages.hideAddedServers)
										: instanceId === undefined
											? intl.formatMessage(messages.hideInstalledModpacks)
											: undefined,
								intl,
								value: hideInstalled,
								onInput: (hide) => Message.HidInstalled({ hide }),
							}),
						// Advanced exclusions open as the settings last left them, so it waits for them.
						groups
							.filter((group) => group.id !== 'advanced' || settings !== undefined)
							.map((group) =>
								FilterSection(h, {
									intl,
									group,
									selected: selected.filter((s) => s.type === group.id),
									expanded: group.options
										.filter((option) => model.opened[`${group.id}/${option.id}`])
										.map((option) => option.id),
									open:
										model.opened[group.id] ??
										(projectType === 'server'
											? !CLOSED_SERVER_GROUPS.includes(group.id)
											: group.id === 'advanced'
												? settings?.advancedFiltersCollapsed === false
												: lockedGroup(group.id) ||
													group.id === DEPENDS_ON ||
													group.id.startsWith('category:') ||
													group.id === 'environment' ||
													group.id === 'license'),
									locked: lockedGroup(group.id),
									provided: optionLabel(groups, {
										type: group.id,
										option: providedOf(group.id) ?? '',
									}),
									...(group.id === 'game_version' || group.id === 'server_game_version'
										? {
												allVersions: {
													value: model.allVersions,
													onInput: (all: boolean) => Message.ToggledAllVersions({ all }),
												},
											}
										: {}),
									query: model.searches[group.id] ?? '',
									showMore: model.opened[`more/${group.id}`] === true,
									onQuery: (query) => Message.SearchedOptions({ id: group.id, query }),
									onShowMore: Message.ToggledSubOptions({ id: `more/${group.id}` }),
									onToggle: (option, negative) =>
										Message.ToggledFilter({ type: group.id, option, negative }),
									onExpand: (option) => Message.ToggledSubOptions({ id: `${group.id}/${option}` }),
									onOpened: Message.OpenedGroup({ id: group.id }),
									onClosed: Message.ClosedGroup({ id: group.id }),
									onUnlock: Message.Unlocked({ id: group.id }),
									...(providedOf(group.id) === undefined
										? {}
										: { onSync: Message.Relocked({ id: group.id }) }),
									...(group.id === DEPENDS_ON
										? {
												content: DependsOn(h, {
													intl,
													modpack: projectType === 'modpack',
													selected,
													projects: dependencyProjects,
													open: model.dependsOpen,
													text: model.dependsText,
													results: dependsResults,
													draft: model.draftTypes,
													typesOpen: model.typesOpen,
													onOpenChange: (open) => Message.ChangedDependsOpen({ open }),
													onInput: (text) => Message.TypedDependsOn({ text }),
													onPick: (id) => Message.PickedDependsOn({ id }),
													onRemove: (id) => Message.RemovedDependsOn({ id }),
													onToggleExcluded: (id) => Message.ExcludedDependsOn({ id }),
													onTypesOpenChange: (open) => Message.ChangedDependencyTypes({ open }),
													onToggleType: (type) => Message.ToggledDependencyType({ type }),
												}),
											}
										: {}),
								}),
							),
					),
				),
				main: h.div.class('flex flex-col gap-2 p-6').children(
					target !== undefined &&
						h.div
							.class(
								'sticky top-0 z-20 -mx-6 -mt-6 mb-4 rounded-tl-[--radius-xl] border-0 border-b border-solid border-surface-5 bg-surface-1 px-6 py-4',
								model.headerStuck && 'border-t',
							)
							.onMount(
								StickyObserverMount({ label: 'BrowseInstallHeader' }).pipe(
									Mount.map((stuck) => Message.StuckHeader({ stuck })),
								),
							)
							.children(
								PageHeader(h, {
									title: target.name,
									divider: false,
									bottomPadding: false,
									mainClass: 'items-center',
									titleClass: 'leading-8',
									leading: [
										Tooltip(h, {
											key: 'back',
											text: intl.formatMessage(messages.backToInstance),
											trigger: IconButton(h, {
												label: intl.formatMessage(messages.backToInstance),
												size: 'xl',
											})
												.on('click', Message.ClickedBack())
												.children(LeftArrowIcon(h)),
										}),
										// The old header showed an instance's own icon, and no placeholder.
										target.iconPath !== null &&
											InstanceIcon(h, {
												key: 'icon',
												props: {
													instanceId: target.id,
													name: target.name,
													iconPath: target.iconPath,
													size: '48px',
													class: 'shrink-0',
												},
											}),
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
								href: AppRoute.Browse.href({ params: { projectType: tab }, search: tabSearch }),
							})),
							route: currentHref,
							replace: true,
						},
					}),
					Input(h, {
						key: 'search',
						value: model.text,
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
					h.div.class('flex flex-wrap items-center gap-2').children(
						Combobox(h, {
							key: 'sort',
							prefix: 'Sort by: ',
							width: 'w-64',
							options: SORTS[projectType === 'server' ? 'server' : 'project'].map((option) => ({
								value: option,
								label: intl.formatMessage(sortLabel(projectType, option)),
							})),
							value: sortOf(projectType, model.sort),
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
						picked: pickedPills(selected, projectType === 'modpack', dependencyTitle, intl, groups),
					}),
					h.div.class('mt-1 [overflow-anchor:none]').children(
						ghosted(results)
							? GhostCards(h, model.size)
							: AsyncResult.isFailure(results)
								? EmptyState(h, { type: 'no-documents', heading: causeMessage(results.cause) })
								: hits.length === 0
									? h.section
											.class('offline text-center')
											.children(h.p.children(intl.formatMessage(messages.noResults)))
									: ProjectCardList(h)
											.class(useGhostReveal(model.hadGhosts))
											.children(
												hits.map((hit) =>
													withMenu(
														h,
														intl,
														model.menu,
														hit,
														projectType === 'server'
															? ServerCard(h, intl, hit, {
																	href: AppRoute.Description.href({
																		params: { id: hit.slug ?? hit.projectId },
																		search,
																	}),
																	installed:
																		serverProjectIds.has(hit.projectId) ||
																		model.addedServers.includes(hit.projectId),
																	busy: model.installing.includes(hit.projectId),
																	ping:
																		pings?.[hit.minecraftJavaServer?.address ?? '']?.ping ??
																		undefined,
																})
															: Card(h, intl, hit, {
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
											),
						h.div.class('mt-3 flex justify-end').children(pager),
					),
					PhotosensitivityWarningModal(h, {
						key: 'photosensitivity',
						props: { open: model.warning },
						onEmit: {
							Hide: () => Message.ClosedWarning(),
							Dismiss: ({ dontShowAgain }) => Message.DismissedWarning({ dontShowAgain }),
						},
					}),
					InstallToInstanceModal(h, {
						key: 'picker',
						props: { picking: model.picking },
						onEmit: { Closed: () => Message.ClosedPicker() },
					}),
					AddServerToInstanceModal(h, {
						key: 'add-server',
						props: { adding: model.addingServer },
						onEmit: {
							Closed: () => Message.ClosedAddServer(),
							Added: ({ projectId }) => Message.AddedServer({ projectId }),
						},
					}),
					MinecraftRequiredModal(h, {
						key: 'minecraft-required',
						props: { open: model.minecraftRequired },
						onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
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
				GetProject.layer,
				DependsOnDebounce.layer,
				SearchDebounce.layer,
				GetTags.layer,
				LocalInstances.layer,
				InstallProject.layer,
				InstallModpack.layer,
				InstallServerProject.layer,
				JoinServerProject.layer,
				AddServerToInstance.layer,
				ServerPings.layer,
				CopyText.layer,
				WatchClientSettings.layer,
				BrowseSettingsLayer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

/** The changes that end a project's install or play: it is no longer pending. */
const without = (projectId: string) => ({
	installing: (ids: ReadonlyArray<string>) => ids.filter((id) => id !== projectId),
	playing: (playing: Readonly<Record<string, ServerInstall>>) =>
		Object.fromEntries(Object.entries(playing).filter(([id]) => id !== projectId)),
})

/** Joins a server from the instance that plays it; `InstallServerForPlay` when none does. */
const join = (server: ServerInstall) =>
	JoinServerProject.make({ projectId: server.projectId }).pipe(
		Command.match({
			onSuccess: (instanceId) =>
				instanceId === null
					? Message.InstallServerForPlay({ server })
					: Message.Played({ projectId: server.projectId }),
			onFailure: (error) =>
				error._tag === 'MinecraftAccountRequired'
					? Message.NeededMinecraftAccount({ projectId: server.projectId })
					: Message.FailedPlay({ projectId: server.projectId, reason: error.reason }),
		}),
	)

const whereOf = (coreId: string | undefined): Where =>
	coreId === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId, name: coreId }

/** Every game version and loader pair a project names, for asking which instances fit it. */
const targetsOf = (gameVersions: ReadonlyArray<string>, categories: ReadonlyArray<string>) => {
	const loaders = loadersOf(categories)
	return gameVersions.flatMap((game_version) =>
		(loaders.length === 0 ? ['vanilla'] : loaders).map((loader) => ({ game_version, loader })),
	)
}

/**
 * What the picks read as under the pager. A modpack's included and excluded projects each make
 * one pill; any other type's dependency reads "Depends on: Title".
 */
const pickedPills = (
	selected: ReadonlyArray<FilterValue>,
	modpack: boolean,
	titleOf: (id: string) => string,
	intl: VIntl,
	groups: ReadonlyArray<FilterGroup>,
) => {
	const names = (negative: boolean) =>
		selected
			.filter((s) => s.type === DEPENDS_ON && (s.negative === true) === negative)
			.map((s) => titleOf(parseDependencyOption(s.option).projectId))
	return [
		...selected
			.filter((value) => !(value.type === DEPENDS_ON && modpack))
			.map((value) => ({
				key: `${value.type}:${value.option}`,
				label:
					value.type === DEPENDS_ON
						? intl.formatMessage(messages.dependsOnPill, {
								project: titleOf(parseDependencyOption(value.option).projectId),
							})
						: optionLabel(groups, value),
				negative: value.negative === true,
				message: Message.ToggledFilter({ ...value, negative: value.negative ?? false }),
			})),
		...(modpack
			? [false, true].flatMap((negative) =>
					names(negative).length === 0
						? []
						: [
								{
									key: `${DEPENDS_ON}:${negative ? 'excluded' : 'included'}`,
									label: intl.formatMessage(
										negative ? messages.excludesPill : messages.includesPill,
										{
											projects: names(negative).join(', '),
										},
									),
									negative,
									message: Message.ClearedDependsOn({ negative }),
								},
							],
				)
			: []),
	]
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
			readonly negative: boolean
			readonly message: typeof Message.Type
		}>
	},
) =>
	h.div.class('flex flex-wrap items-center gap-1 empty:hidden').children(
		picked.length > 1 &&
			TagItem(h, { onClick: Message.ClearedFilters() })
				.key('clear')
				.children(XIcon(h), 'Clear all filters'),
		picked.map(({ key, label, negative, message }) =>
			TagItem(h, { onClick: message })
				.key(key)
				.children(XIcon(h), negative && BanIcon(h).class('text-brand-red'), label),
		),
		provided.map(({ key, label }) =>
			TagItem(h)
				.key(key)
				.style({ '--_bg-color': 'var(--color-raised-bg)' })
				.attr('title', intl.formatMessage(messages.providedByInstance))
				.children(LockIcon(h), label),
		),
	)

/** A card with the right-click menu the old Browse gave it: open the project on Modrinth, or copy its link. */
const withMenu = (
	h: H,
	intl: VIntl,
	open: string | null,
	hit: SearchHit,
	card: View.Content<typeof Message.Type, never>,
) => {
	const url = `https://modrinth.com/${hit.projectTypes[0] ?? 'project'}/${hit.slug ?? hit.projectId}`
	return ActionMenu(h, {
		key: `menu:${hit.projectId}`,
		label: intl.formatMessage(messages.projectActions),
		open: open === hit.projectId,
		onOpenChange: (isOpen) => Message.ChangedMenu({ id: hit.projectId, open: isOpen }),
		options: [
			{
				id: 'open_link',
				label: intl.formatMessage(commonMessages.openInModrinthButton),
				icon: GlobeIcon,
				href: url,
				external: true,
			},
			{
				id: 'copy_link',
				label: intl.formatMessage(commonMessages.copyLinkButton),
				icon: ClipboardCopyIcon,
				onPick: Message.ClickedCopyLink({ url }),
			},
		],
		view: ({ context }) => context(h.div.class('contents')).children(card),
	})
}

/** A server search result: its stats and tags, and adding or playing it. */
const ServerCard = (
	h: H,
	intl: VIntl,
	hit: SearchHit,
	{
		href,
		installed,
		busy,
		ping,
	}: {
		readonly href: string
		readonly installed: boolean
		readonly busy: boolean
		/** Milliseconds, once the App has pinged the server. */
		readonly ping: number | undefined
	},
) => {
	const server = hit.minecraftJavaServer
	const content = server?.content
	const address = server?.address
	const modpack =
		content?.kind === 'modpack' && content.projectName
			? {
					name: content.projectName,
					icon: content.projectIcon,
					custom: content.projectId === hit.projectId,
				}
			: undefined
	return ProjectCard(h, {
		key: hit.projectId,
		intl,
		link: href,
		iconUrl: hit.iconUrl ?? null,
		tintBy: hit.projectId,
		title: hit.title,
		summary: hit.description,
		tags: hit.categories,
		// One pill fewer leaves the modpack's name room, where the old App squeezed it to a letter.
		maxTags: modpack === undefined ? 2 : 1,
		excludeLoaders: true,
		server: {
			online: server?.ping?.data?.playersOnline ?? 0,
			statusOnline: server?.ping?.data != null,
			recentPlays: server?.verifiedPlays2w ?? 0,
			ping,
			region: hit.minecraftServer?.region,
			modpack,
		},
		actions: h.div.class('flex gap-2').children(
			Tooltip(h, {
				key: `add:${hit.projectId}`,
				text: intl.formatMessage(
					installed ? messages.alreadyAdded : commonMessages.addServerToInstanceButton,
				),
				trigger: IconButton(h, {
					label: intl.formatMessage(commonMessages.addServerToInstanceButton),
					disabled: installed || address == null,
				})
					.on(
						'click',
						Message.ClickedAddServer({
							server: {
								projectId: hit.projectId,
								name: hit.title,
								address: address ?? '',
								contentKind: content?.kind ?? null,
							},
						}),
					)
					.children(installed ? CheckIcon(h) : PlusIcon(h)),
			}),
			Button(h, { disabled: busy || address == null || content == null })
				.key('play')
				.on(
					'click',
					Message.ClickedPlay({
						server: {
							projectId: hit.projectId,
							name: hit.title,
							iconUrl: hit.iconUrl ?? null,
							address: address ?? '',
							content: content ?? { kind: 'vanilla', supportedGameVersions: [] },
						},
					}),
				)
				.children(
					PlayIcon(h),
					intl.formatMessage(busy ? commonMessages.installingLabel : commonMessages.playButton),
				),
		),
	})
}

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
			: // Modrinth may leave out a hit's version; then there is nothing to install.
				hit.versionId === undefined
				? undefined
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
							// Still, where the old App spun it: the App has no endless animations.
							installing ? SpinnerIcon(h) : PlusIcon(h),
							intl.formatMessage(
								installing
									? messages.installing
									: inInstance
										? commonMessages.installButton
										: messages.addToInstance,
							),
						),
	})
