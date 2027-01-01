import type { Instance, InstanceWorld } from '@amberite/contracts/engine'
import type { SearchHit } from '@amberite/contracts/modrinth'
import { SearchIndex } from '@amberite/contracts/modrinth'
import { Where } from '@amberite/client-runtime/instances'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import {
	GetProject,
	GetTags,
	SearchProjects,
	type Tags,
} from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { ButtonGroup } from '@amberite/ui/components/base/buttons/ButtonGroup'
import type { ButtonProps } from '@amberite/ui/components/base/buttons/types'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { PhotosensitivityWarningModal } from '@amberite/ui/components/modal/PhotosensitivityWarningModal'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { Pagination } from '@amberite/ui/components/base/Pagination'
import { SelectMenu } from '@amberite/ui/components/base/SelectMenu'
import { ToolbarTabs } from '@amberite/ui/components/base/ToolbarTabs'
import { ProjectCard } from '@amberite/ui/components/project/card/ProjectCard'
import { ProjectCardList } from '@amberite/ui/components/project/ProjectCardList'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import {
	commonMessages,
	formatProjectTypeSentence,
	getProjectTypeCategoryMessage,
} from '@amberite/ui/utils/common-messages'
import ArrowUpDownIcon from '@modrinth/assets/icons/arrow-up-down.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import ListOrderedIcon from '@modrinth/assets/icons/list-ordered.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CopyText } from '../CopyText.ts'
import { InstallToPlayModal } from '../content/components/InstallToPlayModal.ts'
import { InstallProject, ServerInstall } from '../content/install.ts'
import {
	ActionFailed,
	JoinServerProject,
	playedProjectOf,
	StopInstance,
} from '../playing/commands.ts'
import { LaunchErrorModal } from '../playing/components/LaunchErrorModal.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { isPlaying } from '../playing/instance.ts'
import { InstanceWorldList } from '../playing/instanceWorldList.ts'
import { ServerPings } from '../playing/serverPings.ts'
import { SERVER_SETUP_TYPES, serverProjectOf } from '../creation/ProjectSearch.ts'
import { couldNotSetUp, PrepareServerProject } from '../creation/serverProject.ts'
import { AppRoute, SetupFrom } from '../routes.ts'
import { backToSetup, SetUpFromBrowse } from '../servers/components/SetUpFromBrowse.ts'
import { offlineChanges } from '../shell/offline.ts'
import { PageLayout } from '../shell/page-layout.ts'
import {
	CreateNewInstance,
	InstallServer,
	NewInstance,
	PickedProject,
} from '../shell/new-instance.ts'
import { BrowseHeader } from './BrowseHeader.ts'
import { BrowseSidebar } from './BrowseSidebar.ts'
import { Choosing, ChooseVersionModal, InstallVersionAlone } from './ChooseVersionModal.ts'
import { DependsOn } from './DependsOn.ts'
import {
	collectingFor,
	pickedIds,
	PickForServer,
	ServerPicks,
	ServerPicksLayer,
	Unpick,
} from './serverPicks.ts'
import { backToContent, ServerPicksBar } from './ServerPicksBar.ts'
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
	filterGroups,
	fitsEnvironment,
	inForce,
	LINKED,
	noneOf,
	providedBy,
	serverClausesOf,
	ServerEnvironment,
	serverEnvironmentClauses,
	settle,
	serverFilterGroups,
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
import { type Stop, stopOf } from '../playing/stop.ts'

/** The results per page the View menu offers. */
const VIEW_SIZES = [5, 10, 15, 20, 50, 100] as const

/** The project types Browse has tabs for, in the old order. */
const TABS = ['modpack', 'mod', 'plugin', 'resourcepack', 'datapack', 'shader', 'server'] as const

/** The project types a page added to `target` can't take, so their tabs are left out. */
const fits = (
	tab: string,
	target: {
		readonly loader: string
		readonly gameVersion: string
		readonly playsServer: boolean
		readonly server: boolean
	},
	tags: Tags | undefined,
) => {
	if (tab === 'modpack' || tab === 'server') return false
	if (tab === 'mod') return target.server || target.loader !== 'vanilla'
	if (tab === 'plugin')
		return tags?.loaders.some(
			({ name, supportedProjectTypes }) =>
				name === target.loader && supportedProjectTypes.includes('plugin'),
		)
	if (tab !== 'datapack' || target.server) return true
	// Newest first: data packs came with 1.13.
	const position = (version: string) =>
		(tags?.gameVersions ?? []).findIndex((each) => each.version === version)
	const first = position('1.13')
	return !target.playsServer && (first === -1 || position(target.gameVersion) <= first)
}

const messages = defineMessages({
	searchPlaceholder: { id: 'browse.search.placeholder', defaultMessage: 'Search {projectType}...' },
	offline: {
		id: 'browse.offline',
		defaultMessage: 'You are currently offline. Connect to the internet to browse Modrinth!',
	},
	noResults: { id: 'browse.no-results', defaultMessage: 'No results found for your query!' },
	projectTypes: { id: 'browse.project-types', defaultMessage: 'Project types' },
	resultsPerPage: { id: 'browse.results-per-page', defaultMessage: 'Results per page' },
	resultsPerPageCurrent: {
		id: 'browse.results-per-page.current',
		defaultMessage: 'Results per page: {count}',
	},
	sort: { id: 'browse.sort.current', defaultMessage: 'Sort: {mode}' },
	linkOverrides: {
		id: 'browse.advanced-filters.link-overriding-preferences',
		defaultMessage: "This link's filters differ from your saved advanced exclusions",
	},
	applySaved: {
		id: 'browse.advanced-filters.apply-saved-preferences',
		defaultMessage: 'Apply saved preferences',
	},
	chooseVersion: { id: 'browse.install.choose-version', defaultMessage: 'Choose version' },
	serverInstanceWarning: {
		id: 'app.browse.server-instance-content-warning',
		defaultMessage:
			'Adding content may prevent you from joining this server. Any content you add will be removed when the managed server content is updated.',
	},
	relevance: { id: 'browse.sort.relevance', defaultMessage: 'Relevance' },
	downloads: { id: 'browse.sort.downloads', defaultMessage: 'Downloads' },
	newest: { id: 'browse.sort.newest', defaultMessage: 'Date published' },
	updated: { id: 'browse.sort.updated', defaultMessage: 'Date updated' },
	plays: { id: 'browse.sort.verified-plays', defaultMessage: 'Verified Plays' },
	players: { id: 'browse.sort.players', defaultMessage: 'Players' },
	followers: { id: 'browse.sort.followers', defaultMessage: 'Followers' },
	datePublished: { id: 'browse.sort.date-published', defaultMessage: 'Date Published' },
	dateUpdated: { id: 'browse.sort.date-updated', defaultMessage: 'Date Updated' },
	alreadyAdded: { id: 'app.browse.already-added', defaultMessage: 'Already added' },
	addServer: { id: 'app.browse.add-to-instance', defaultMessage: 'Add to instance' },
	added: { id: 'app.browse.added', defaultMessage: 'Added' },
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
})

const SORT_LABELS = {
	relevance: messages.relevance,
	downloads: messages.downloads,
	follows: messages.followers,
	newest: messages.newest,
	updated: messages.updated,
	'minecraft_java_server.verified_plays_2w': messages.plays,
	'minecraft_java_server.ping.data.players_online': messages.players,
	date_created: messages.datePublished,
	date_modified: messages.dateUpdated,
} as const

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

const sortOf = (projectType: string, sort: typeof SearchIndex.Type) =>
	(SORTS[projectType === 'server' ? 'server' : 'project'] as ReadonlyArray<string>).includes(sort)
		? sort
		: 'relevance'

const FilterValueSchema = Schema.Struct({
	type: Schema.String,
	option: Schema.String,
	negative: Schema.optional(Schema.Boolean),
})

const DependencyTypeSchema = Schema.Literals(DEPENDENCY_TYPES)

const Message = UiSchema.TaggedEnum({
	Searched: { query: Schema.String },
	ChangedOffline: { offline: Schema.Boolean },
	PickedTab: { projectType: Schema.String },
	Sorted: { sort: SearchIndex },
	Viewed: { size: Schema.Number },
	Paged: { page: Schema.Number },
	ToggledFilter: { type: Schema.String, option: Schema.String, negative: Schema.Boolean },
	ChangedOptions: {
		type: Schema.String,
		options: Schema.Array(Schema.String),
		negative: Schema.Boolean,
	},
	ToggledExpanded: { type: Schema.String },
	ChangedAdvancedOpen: { open: Schema.Boolean },
	AppliedSaved: {},
	/** The instance that content is added to has loaded. */
	LoadedInstance: { gameVersion: Schema.String, member: Schema.Boolean },
	ChangedMenu: { id: Schema.String, open: Schema.Boolean },
	ClickedCopyLink: { url: Schema.String },
	Copied: {},
	ChangedDependsOpen: { open: Schema.Boolean },
	TypedDependsOn: { text: Schema.String },
	PickedDependsOn: { id: Schema.String },
	RemovedDependsOn: { id: Schema.String },
	ExcludedDependsOn: { id: Schema.String },
	ChangedDependencyTypes: { id: Schema.String, open: Schema.Boolean },
	ToggledDependencyType: { type: DependencyTypeSchema },
	ClosedWarning: {},
	DismissedWarning: { dontShowAgain: Schema.Boolean },
	Unlocked: { id: Schema.String },
	Relocked: { id: Schema.String },
	HidInstalled: { hide: Schema.Boolean },
	HidPicked: { hide: Schema.Boolean },
	PickedEnvironment: { environment: ServerEnvironment },
	ClickedInstall: {
		projectId: Schema.String,
		title: Schema.String,
		projectType: Schema.String,
		latestVersion: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
	},
	/** Asks which version of a project goes in, starting from what the filters ask for if they are given. */
	AskedVersion: { choosing: Choosing },
	ChoseVersion: { versionId: Schema.String, compatible: Schema.Boolean },
	ClosedVersions: {},
	PickedForSetup: { project: PickedProject },
	Prepared: { project: PickedProject },
	NotPrepared: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
	PickedForServer: { projectId: Schema.String },
	NotPicked: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
	ClickedPicked: { projectId: Schema.String },
	EmptiedPicks: {},
	ChangedInstallingPicks: { installing: Schema.Boolean },
	StayedWithPicks: {},
	ClosedSetup: {},
	InstallServerForPlay: { server: Schema.Struct(ServerInstall.fields) },
	ConfirmedInstallToPlay: {},
	ClosedInstallToPlay: {},
	ClickedPlay: { server: Schema.Struct(ServerInstall.fields) },
	Played: { projectId: Schema.String },
	NeededMinecraftAccount: { projectId: Schema.String },
	FailedPlay: { projectId: Schema.String, failure: ActionFailed },
	ClosedLaunchError: {},
	ClickedStop: { instanceId: Schema.String, force: Schema.Boolean },
	Stopped: {},
	FailedStop: { reason: Schema.String },
	ClosedMinecraftRequired: {},
	ClickedAddServer: { server: ServerToAdd },
	ClosedAddServer: {},
	AddedServer: { projectId: Schema.String },
	FailedAddServer: { reason: Schema.String },
	ClickedBack: {},
	ClosedPicker: {},
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
})

/**
 * Modrinth's projects of one type. With an instance (`i`) results fit it and install straight into
 * it; without one, a project asks where to go. A server (`core` too) collects what is picked, to
 * install it all at once. With `from`, that server is set up with the project picked, so nothing
 * it has now narrows the results.
 */
export const BrowsePage = Html.component({
	name: 'BrowsePage',
	props: Schema.Struct({
		projectType: Schema.String,
		instanceId: Schema.optional(Schema.String),
		coreId: Schema.optional(Schema.String),
		from: Schema.optional(SetupFrom),
		/** This page's entry in the history, which a project opened from it goes back to. */
		historyIndex: Schema.optional(Schema.Number),
		/** Options a link picked, in the old query's `categories:fabric` form. */
		filters: Schema.optional(Schema.Array(Schema.String)),
		/** Projects a link asked to depend on (the old `dep`). */
		dependencies: Schema.optional(Schema.Array(Schema.String)),
		/** A link hid what the instance has (the old `ai=true`). */
		hideInstalled: Schema.optional(Schema.Boolean),
		/** Where the content for a server runs, kept from one tab to the next. */
		environment: Schema.optional(ServerEnvironment),
		/** The page was opened from the instance's or server's own, so its header glides in. */
		fromTarget: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		/** What the search box holds. */
		text: Schema.String,
		/** This computer has no network. */
		offline: Schema.Boolean,
		/** The header glides in, for a page opened from the instance's or server's own. */
		glides: Schema.Boolean,
		sort: SearchIndex,
		size: Schema.Number,
		page: Schema.Number,
		selected: Schema.Array(FilterValueSchema),
		/** The sections showing all their chips. */
		expanded: Schema.Array(Schema.String),
		/** The page came from a link whose filters leave out the saved exclusions. */
		linkOverrides: Schema.Boolean,
		/** The instance's own starting picks were made. */
		startedOnInstance: Schema.Boolean,
		dependsOpen: Schema.Boolean,
		dependsText: Schema.String,
		/** The dependency kinds ticked in the open menu, and the project it is open for. */
		draftTypes: Schema.Array(DependencyTypeSchema),
		typesOpen: Schema.NullOr(Schema.String),
		/** Locked sections (the instance's version and loader) the user unlocked. */
		unlocked: Schema.Array(Schema.String),
		hideInstalled: Schema.Boolean,
		hidePicked: Schema.Boolean,
		environment: Schema.NullOr(ServerEnvironment),
		/** The server's picks are being installed. */
		installingPicks: Schema.Boolean,
		/** The user is asked what to do with the picks before the page goes back. */
		leaving: Schema.Boolean,
		/** The project whose right-click menu is open. */
		menu: Schema.NullOr(Schema.String),
		/** The photosensitivity warning is showing. */
		warning: Schema.Boolean,
		installing: Schema.Array(Schema.String),
		/** Installed into the instance since the page opened, which its content lists only later. */
		justInstalled: Schema.Array(Schema.String),
		minecraftRequired: Schema.Boolean,
		launchFailure: Schema.NullOr(ActionFailed),
		/** The server waiting for an instance to go into. */
		addingServer: Schema.NullOr(ServerToAdd),
		/** Servers added to an instance since the page opened. */
		addedServers: Schema.Array(Schema.String),
		/** A modpack server no instance has yet, while the user confirms its install. */
		installToPlay: Schema.NullOr(ServerInstall),
		picking: Schema.NullOr(Picking),
		/** The project whose version is chosen; it stays while the window closes. */
		choosing: Schema.NullOr(Choosing),
		choosingOpen: Schema.Boolean,
		/** What the server's setup is open with. */
		settingUp: Schema.NullOr(PickedProject),
	}),
	restore: (model) => ({ ...model, installingPicks: false, leaving: false }),
	message: Message,
	reads: { intl: I18n, newInstance: NewInstance },
	queries: {
		instance: {
			query: InstanceInfo,
			args: ({ props }) =>
				props.instanceId === undefined
					? undefined
					: { where: whereOf(props.coreId), instanceId: props.instanceId },
			onChange: (result) =>
				AsyncResult.isSuccess(result)
					? Message.LoadedInstance({
							gameVersion: result.value.gameVersion,
							member: result.value.sharedInstance?.role === 'member',
						})
					: undefined,
		},
		content: {
			queryMany: InstanceContent,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		picks: {
			query: ServerPicks,
			args: ({ props }) => collectingFor(props),
			onChange: (picks) =>
				AsyncResult.isSuccess(picks) && picks.value.length === 0
					? Message.EmptiedPicks()
					: undefined,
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
				model.dependsOpen && /^[A-Za-z0-9]{8}$/.test(model.dependsText)
					? [{ id: model.dependsText }]
					: [],
		},
		dependsMatches: {
			query: SearchProjects,
			debounce: '250 millis',
			args: ({ model }) =>
				model.dependsOpen && model.dependsText.trim() !== ''
					? {
							query: model.dependsText,
							index: 'relevance' as const,
							offset: 0,
							limit: 10,
							filters: [
								anyOf('project_types', ['mod', 'resourcepack', 'shader', 'datapack', 'plugin']),
							],
						}
					: undefined,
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
		processes: { query: Processes, args: () => ({}) },
		/** The servers of the instance that servers are added to. */
		worlds: {
			query: InstanceWorldList,
			args: ({ props }) =>
				props.projectType === 'server' && props.instanceId !== undefined
					? { instanceId: props.instanceId }
					: undefined,
		},
		results: {
			query: SearchProjects,
			// Typing and several picks in a row make one search, as in the old App.
			debounce: '200 millis',
			args: ({ props, model, queries }) => {
				// What the instance runs decides the search, so it waits for it.
				if (props.instanceId !== undefined && AsyncResult.isInitial(queries.instance))
					return undefined
				const modpacks = props.projectType === 'modpack'
				if (modpacks && AsyncResult.isInitial(queries.settings)) return undefined
				const hides = modpacks
					? AsyncResult.isSuccess(queries.settings) && queries.settings.value.hideInstalledModpacks
					: model.hideInstalled && props.instanceId !== undefined && props.from === undefined
				const content = queries.content[0]?.result
				const waits = modpacks
					? AsyncResult.isInitial(queries.instances)
					: props.projectType === 'server'
						? AsyncResult.isInitial(queries.worlds)
						: content !== undefined && AsyncResult.isInitial(content)
				if (hides && waits) return undefined
				const installed = modpacks
					? modpackIds(queries.instances)
					: props.projectType === 'server'
						? serverIds(queries.worlds)
						: contentIds(content)
				const hidden = [
					// What was just installed stays, to say so.
					...(hides ? installed.filter((id) => !model.justInstalled.includes(id)) : []),
					...(model.hidePicked ? pickedIds(AsyncResult.getOrElse(queries.picks, () => [])) : []),
				]
				const selected = settle(
					model.selected,
					props.projectType,
					AsyncResult.isSuccess(queries.tags) ? queries.tags.value : undefined,
				)
				const page = {
					query: model.text,
					offset: model.page * model.size,
					limit: model.size,
				}
				return props.projectType === 'server'
					? {
							...page,
							index: sortOf('server', model.sort),
							filters: [
								// Quoted, Modrinth ranks the servers differently.
								'project_types = minecraft_java_server',
								...serverClausesOf(selected),
								...noneOf('project_id', hidden),
							],
						}
					: {
							...page,
							index: sortOf(props.projectType, model.sort),
							filters: [
								anyOf('project_types', [props.projectType]),
								...clausesOf(
									inForce(selected, providedTo(props, queries.instance), model.unlocked),
									props.projectType,
									props.coreId === undefined
										? undefined
										: serverEnvironmentClauses(
												props.projectType,
												model.environment,
												props.from !== undefined,
											),
								),
								...noneOf('project_id', hidden),
							],
						}
			},
		},
	},
})
	.make({
		init: ({ props }) => ({
			text: '',
			offline: false,
			glides: props.fromTarget === true,
			sort: 'relevance',
			size: 20,
			page: 0,
			selected: [
				// Servers start on the ones that answered Modrinth's last ping.
				...(props.projectType === 'server' ? [{ type: 'server_status', option: 'online' }] : []),
				// A page opened without a link keeps the exclusions saved from the last one.
				...(isLinked(props)
					? (props.filters ?? []).map((option) => ({ type: LINKED, option }))
					: savedExclusions(props.projectType)),
				...(props.dependencies ?? []).map(linkedDependency),
			],
			expanded: [],
			linkOverrides: isLinked(props) && savedExclusions(props.projectType).length > 0,
			startedOnInstance: false,
			dependsOpen: false,
			dependsText: '',
			draftTypes: [],
			typesOpen: null,
			unlocked: [],
			hideInstalled: props.hideInstalled === true,
			hidePicked: false,
			environment: props.environment ?? null,
			installingPicks: false,
			leaving: false,
			menu: null,
			warning: false,
			installing: [],
			justInstalled: [],
			minecraftRequired: false,
			launchFailure: null,
			installToPlay: null,
			addingServer: null,
			addedServers: [],
			picking: null,
			choosing: null,
			choosingOpen: false,
			settingUp: null,
		}),
		update: {
			Searched: ($, { query }) => $.evolve({ text: query, page: 0 }),
			ChangedOffline: ($, { offline }) => $.evolve({ offline }),
			// Back leaves Browse, not the tab before this one.
			PickedTab: ($, { projectType }) =>
				$.run(
					Router.replace(AppRoute, {
						_tag: 'Browse',
						params: { projectType },
						search: tabSearchOf($.props, $.model),
					}).pipe(Command.asNoop),
				),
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
				return $.evolve({ page: 0, selected })
			},
			ChangedOptions: ($, { type, options, negative }) => {
				const settled = settle(
					$.model.selected,
					$.props.projectType,
					AsyncResult.isSuccess($.queries.tags) ? $.queries.tags.value : undefined,
				)
				const next = $.evolve({
					page: 0,
					selected: [
						...settled.filter((s) => s.type !== type),
						...options.map((option) => ({ type, option, ...(negative ? { negative } : {}) })),
					],
				})
				if (type !== 'advanced') return next
				const settings = AsyncResult.isSuccess($.queries.settings)
					? $.queries.settings.value
					: undefined
				const warned = 'epilepsy_triggers'
				const warn =
					options.includes(warned) &&
					!settled.some((s) => s.type === type && s.option === warned) &&
					settings?.dismissedPhotosensitivityFilterWarning === false &&
					!readAdvancedPrefs().includes(warned)
				return next.evolve({ linkOverrides: false, ...(warn ? { warning: true } : {}) }).run(
					SaveAdvancedPrefs.make({
						selected: options,
						offered: advancedIds($.props.projectType),
					}).pipe(Command.map(() => Message.Copied())),
				)
			},
			AppliedSaved: ($) =>
				$.evolve({
					page: 0,
					linkOverrides: false,
					selected: [
						...$.model.selected.filter((s) => s.type !== 'advanced'),
						...savedExclusions($.props.projectType),
					],
				}),
			// Servers start on those the instance can join, and mods on those a member of a share can add.
			LoadedInstance: ($, { gameVersion, member }) => {
				if ($.model.startedOnInstance || $.props.from !== undefined) return $.model
				const { projectType } = $.props
				const started = $.evolve({ startedOnInstance: true })
				const pick =
					projectType === 'server'
						? { type: 'server_game_version', option: gameVersion }
						: projectType === 'mod' && member
							? { type: 'environment', option: 'client' }
							: undefined
				return pick === undefined || $.model.selected.some((s) => s.type === pick.type)
					? started
					: started.evolve({ selected: (selected) => [...selected, pick] })
			},
			ToggledExpanded: ($, { type }) =>
				$.evolve({
					expanded: (types) =>
						types.includes(type) ? types.filter((each) => each !== type) : [...types, type],
				}),
			// Kept between sessions, as in the old App.
			ChangedAdvancedOpen: ($, { open }) =>
				$.run(
					SaveBrowseSetting.make({ key: 'advancedFiltersCollapsed', value: !open }).pipe(
						Command.map(() => Message.Copied()),
					),
				),
			ChangedDependsOpen: ($, { open }) => $.evolve({ dependsOpen: open }),
			TypedDependsOn: ($, { text }) => $.evolve({ dependsText: text }),
			PickedDependsOn: ($, { id }) => {
				const picked = $.model.selected.some(
					(s) => s.type === DEPENDS_ON && parseDependencyOption(s.option).projectId === id,
				)
				const option =
					$.props.projectType === 'modpack' ? id : formatDependencyOption(id, ['required'])
				return $.evolve({
					selected: picked ? $.model.selected : [...$.model.selected, { type: DEPENDS_ON, option }],
					page: 0,
					dependsOpen: false,
					dependsText: '',
				})
			},
			RemovedDependsOn: ($, { id }) =>
				$.evolve({
					selected: $.model.selected.filter(
						(s) => s.type !== DEPENDS_ON || parseDependencyOption(s.option).projectId !== id,
					),
					typesOpen: null,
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
			ChangedDependencyTypes: ($, { id, open }) => {
				const current = $.model.selected.find(
					(s) => s.type === DEPENDS_ON && parseDependencyOption(s.option).projectId === id,
				)
				if (current === undefined) return $.evolve({ typesOpen: null })
				const had = parseDependencyOption(current.option).types
				if (open) return $.evolve({ typesOpen: id, draftTypes: had })
				if ($.model.typesOpen !== id) return $.model
				const types: ReadonlyArray<DependencyType> =
					$.model.draftTypes.length === 0 ? ['required'] : $.model.draftTypes
				const closed = $.evolve({ typesOpen: null })
				return types.length === had.length && types.every((type) => had.includes(type))
					? closed
					: closed.evolve({
							page: 0,
							selected: $.model.selected.map((s) =>
								s === current ? { ...s, option: formatDependencyOption(id, types) } : s,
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
			// The section starts on what the instance runs.
			Unlocked: ($, { id }) =>
				$.evolve({
					unlocked: (ids) => [...ids, id],
					selected: (selected) => [
						...settle(
							selected,
							$.props.projectType,
							AsyncResult.isSuccess($.queries.tags) ? $.queries.tags.value : undefined,
						).filter((s) => s.type !== id),
						...providedTo($.props, $.queries.instance).filter((s) => s.type === id),
					],
				}),
			Relocked: ($, { id }) =>
				$.evolve({
					unlocked: (ids) => ids.filter((unlocked) => unlocked !== id),
					selected: (selected) => selected.filter((s) => s.type !== id),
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
					: $.evolve({ hideInstalled: hide, page: 0 }),
			HidPicked: ($, { hide }) => $.evolve({ hidePicked: hide, page: 0 }),
			// One that has nothing of this type goes to the mods, the only type every one has.
			PickedEnvironment: ($, { environment }) => {
				const next = environment === $.model.environment ? null : environment
				if (fitsEnvironment(next, $.props.projectType))
					return $.evolve({ environment: next, page: 0 })
				return $.run(
					Router.push(AppRoute, {
						_tag: 'Browse',
						params: { projectType: 'mod' },
						search: tabSearchOf($.props, { hideInstalled: $.model.hideInstalled, environment }),
					}).pipe(Command.asNoop),
				)
			},
			ChangedMenu: ($, { id, open }) =>
				open ? $.evolve({ menu: id }) : $.model.menu === id ? $.evolve({ menu: null }) : $.model,
			ClickedCopyLink: ($, { url }) =>
				$.evolve({ menu: null }).run(
					CopyText.make({ text: url }).pipe(Command.map(() => Message.Copied())),
				),
			Copied: ($) => $.model,
			ClickedInstall: ($, hit) => {
				const { instanceId, coreId } = $.props
				const server = collectingFor($.props)
				if (server !== undefined) {
					const target = serverTargetOf($.queries.instance)
					return target === undefined
						? $.model
						: $.evolve({ installing: (ids) => [...ids, hit.projectId] }).run(
								PickForServer.make({ ...server, project: hit, target, versionId: null }),
							)
				}
				if (hit.projectType === 'modpack' && instanceId === undefined)
					return $.send(
						NewInstance,
						CreateNewInstance({
							request: { _tag: 'Modpack', projectId: hit.projectId, versionId: hit.latestVersion },
						}),
					)
				if (instanceId === undefined) {
					const [loader] = pickedOf($.model.selected, 'loader')
					const [gameVersion] = pickedOf($.model.selected, 'game_version')
					return $.evolve({
						picking: {
							projectId: hit.projectId,
							versionId: null,
							title: hit.title,
							iconUrl: hit.iconUrl,
							projectType: hit.projectType,
							...(loader === undefined ? {} : { preferredLoader: loader }),
							...(gameVersion === undefined ? {} : { preferredGameVersion: gameVersion }),
						},
					})
				}
				// Filters unlocked to what the instance can't run ask for a version it can't run either.
				const conflict = conflictOf(
					hit.projectType,
					targetOf($.queries.instance),
					$.model.selected,
					$.model.unlocked,
				)
				if (conflict !== undefined)
					return $.evolve({
						choosingOpen: true,
						choosing: {
							projectId: hit.projectId,
							title: hit.title,
							iconUrl: hit.iconUrl,
							projectType: hit.projectType,
							filters: conflict,
						},
					})
				return $.evolve({ installing: (ids) => [...ids, hit.projectId] }).run(
					InstallProject.make({
						where: whereOf(coreId),
						instanceId,
						projectId: hit.projectId,
						versionId: null,
						projectType: hit.projectType,
					}),
				)
			},
			AskedVersion: ($, { choosing }) => $.evolve({ choosing, choosingOpen: true }),
			ClosedVersions: ($) => $.evolve({ choosingOpen: false }),
			PickedForSetup: ($, { project }) => {
				if (project.projectType === 'modpack') return $.evolve({ settingUp: project })
				const selected = settle(
					$.model.selected,
					$.props.projectType,
					AsyncResult.isSuccess($.queries.tags) ? $.queries.tags.value : undefined,
				)
				return $.evolve({ installing: (ids) => [...ids, project.projectId] }).run(
					PrepareServerProject.make({
						project,
						channel: serverTargetOf($.queries.instance)?.channel ?? 'release',
						wanted: {
							gameVersions: pickedOf(selected, 'game_version'),
							loaders: pickedOf(selected, 'loader'),
						},
					}),
				)
			},
			Prepared: ($, { project }) =>
				$.evolve(without(project.projectId)).evolve({ settingUp: project }),
			NotPrepared: ($, failure) =>
				$.evolve(without(failure.projectId)).send(
					Notifications,
					couldNotSetUp($.reads.intl, failure),
				),
			PickedForServer: ($, { projectId }) => $.evolve(without(projectId)),
			NotPicked: ($, failure) =>
				$.evolve(without(failure.projectId)).send(
					Notifications,
					couldNotSetUp($.reads.intl, failure),
				),
			ClickedPicked: ($, { projectId }) => {
				const server = collectingFor($.props)
				return server === undefined
					? $.model
					: $.run(Unpick.make({ ...server, projectId }).pipe(Command.map(() => Message.Copied())))
			},
			EmptiedPicks: ($) => $.evolve({ hidePicked: false }),
			ChangedInstallingPicks: ($, { installing }) => $.evolve({ installingPicks: installing }),
			StayedWithPicks: ($) => $.evolve({ leaving: false }),
			ClosedSetup: ($) => $.evolve({ settingUp: null }),
			ChoseVersion: ($, { versionId, compatible }) => {
				const { instanceId, coreId, from } = $.props
				const { choosing } = $.model
				if (choosing === null || instanceId === undefined) return $.model
				const { projectId, projectType, title, iconUrl } = choosing
				if (from !== undefined)
					return $.evolve({
						choosingOpen: false,
						settingUp: {
							projectId,
							versionId,
							title,
							iconUrl,
							projectType,
							loaders: [],
							gameVersions: [],
						},
					})
				const server = collectingFor($.props)
				const target = serverTargetOf($.queries.instance)
				if (server !== undefined && target !== undefined)
					return $.evolve({
						choosingOpen: false,
						installing: (ids) => [...ids, projectId],
					}).run(
						PickForServer.make({
							...server,
							project: { projectId, projectType, title, iconUrl },
							target,
							versionId,
						}),
					)
				const at = { where: whereOf(coreId), instanceId, projectId, versionId }
				const started = $.evolve({
					choosingOpen: false,
					installing: (ids) => [...ids, projectId],
				})
				return compatible
					? started.run(InstallProject.make({ ...at, projectType }))
					: started.run(InstallVersionAlone.make(at))
			},
			// Plays the server from the instance that has it, installing one first if none does. A
			// modpack asks before it installs, as in Modrinth.
			ClickedPlay: ($, { server }) =>
				$.evolve({ installing: (ids) => [...ids, server.projectId] }).run(join(server)),
			InstallServerForPlay: ($, { server }) =>
				server.content.kind === 'modpack'
					? $.evolve(without(server.projectId)).evolve({ installToPlay: server })
					: $.evolve(without(server.projectId)).send(NewInstance, InstallServer({ server })),
			ConfirmedInstallToPlay: ($) => {
				const server = $.model.installToPlay
				return server === null ? $.model : $.send(NewInstance, InstallServer({ server }))
			},
			ClosedInstallToPlay: ($) => $.evolve({ installToPlay: null }),
			Played: ($, { projectId }) => $.evolve(without(projectId)),
			NeededMinecraftAccount: ($, { projectId }) =>
				$.evolve(without(projectId)).evolve({ minecraftRequired: true }),
			ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
			FailedPlay: ($, { projectId, failure }) =>
				$.evolve({ ...without(projectId), launchFailure: () => failure }),
			ClosedLaunchError: ($) => $.evolve({ launchFailure: null }),
			ClickedStop: ($, { instanceId, force }) =>
				$.run(
					StopInstance.make({ instanceId, force }).pipe(
						Command.match({
							onSuccess: () => Message.Stopped(),
							onFailure: ({ reason }) => Message.FailedStop({ reason }),
						}),
					),
				),
			Stopped: ($) => $.model,
			FailedStop: ($, { reason }) => $.send(Notifications, failed($.reads.intl, reason)),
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
									onFailure: ({ reason }) => Message.FailedAddServer({ reason }),
								}),
							),
						),
			FailedAddServer: ($, { reason }) => $.send(Notifications, failed($.reads.intl, reason)),
			ClosedAddServer: ($) => $.evolve({ addingServer: null }),
			AddedServer: ($, { projectId }) => $.evolve({ addedServers: (ids) => [...ids, projectId] }),
			ClickedBack: ($) => {
				const { instanceId, from, projectType } = $.props
				if (instanceId === undefined) return $.model
				if (from !== undefined) return $.run(backToSetup(instanceId, from))
				const server = collectingFor($.props)
				if (server !== undefined) {
					if ($.model.installingPicks) return $.model
					if (AsyncResult.getOrElse($.queries.picks, () => []).length === 0)
						return $.run(backToContent(instanceId))
					const { settings } = $.queries
					return AsyncResult.isSuccess(settings) && settings.value.skipNonEssentialWarnings
						? $.run(
								Unpick.make({ ...server, projectId: null }).pipe(
									Command.map(() => Message.Copied()),
								),
							).run(backToContent(instanceId))
						: $.evolve({ leaving: true })
				}
				const params = { id: instanceId }
				return $.run(
					Router.push(
						AppRoute,
						projectType === 'server'
							? { _tag: 'InstanceWorlds', params, search: {} }
							: { _tag: 'InstanceContent', params, search: {} },
					).pipe(Command.asNoop),
				)
			},
			ClosedPicker: ($) => $.evolve({ picking: null }),
			Installed: ($, { projectId }) =>
				$.evolve({
					installing: (ids) => ids.filter((id) => id !== projectId),
					justInstalled: (ids) => [...ids, projectId],
				}),
			InstallFailed: ($, { projectId, reason }) =>
				$.evolve(without(projectId)).send(Notifications, failed($.reads.intl, reason)),
		},
		head: () => [Head.title('Discover content')],
		subscriptions: () => [
			Subscription.make('network', null, () =>
				offlineChanges((offline) => Message.ChangedOffline({ offline })),
			),
		],
		view: (h, model) => {
			const intl = h.reads.intl
			const { projectType, instanceId, coreId, from } = h.props
			const setup = from !== undefined
			const instance = h.queries.instance
			const instanceInfo = AsyncResult.isSuccess(instance) ? instance.value : undefined
			const target = targetOf(instance)
			const installed = new Set([
				...model.justInstalled,
				...contentIds(h.queries.content[0]?.result),
			])
			const collecting = collectingFor(h.props)
			const picks = AsyncResult.getOrElse(h.queries.picks, () => [])
			const pickedRoots = new Set(picks.map(({ projectId }) => projectId))
			const picked = pickedIds(picks)
			const instances = AsyncResult.getOrElse(h.queries.instances, () => [])
			const processes = AsyncResult.getOrElse(h.queries.processes, () => [])
			const stopOfServer = (projectId: string) => {
				const playing = instances.find(
					({ id, link }) => playedProjectOf(link) === projectId && isPlaying(processes, id),
				)
				return (
					playing &&
					stopOf(intl, processes, playing.id, (force) =>
						Message.ClickedStop({ instanceId: playing.id, force }),
					)
				)
			}
			const settings = AsyncResult.isSuccess(h.queries.settings)
				? h.queries.settings.value
				: undefined
			const pings = AsyncResult.isSuccess(h.queries.pings) ? h.queries.pings.value : undefined
			const addedServers = new Set([...model.addedServers, ...serverIds(h.queries.worlds)])
			const hideInstalled =
				projectType === 'modpack' ? settings?.hideInstalledModpacks === true : model.hideInstalled
			const hideable = (instanceId !== undefined && !setup) || projectType === 'modpack'
			const search =
				instanceId === undefined
					? {}
					: {
							i: instanceId,
							...(coreId === undefined ? {} : { core: coreId }),
							...(from === undefined ? {} : { from }),
							b: h.props.historyIndex,
						}
			// Content for a server is asked where it runs in a section of its own.
			const asksEnvironment = coreId !== undefined && projectType !== 'modpack'
			const tags = AsyncResult.isSuccess(h.queries.tags) ? h.queries.tags.value : undefined
			const selected = settle(model.selected, projectType, tags)
			// The project's Versions tab starts with these; with an instance open, with what that runs.
			const versionFilters =
				instanceId !== undefined && !setup
					? {}
					: {
							...linkedOf('g', pickedOf(selected, 'game_version')),
							...linkedOf('l', pickedOf(selected, 'loader')),
						}
			const groups =
				tags === undefined
					? []
					: projectType === 'server'
						? serverFilterGroups(intl, tags)
						: filterGroups(intl, projectType, tags).filter(
								({ id }) => id !== 'environment' || !asksEnvironment,
							)
			// A server is added to an instance from its worlds, which has only the one tab.
			const tabs = setup
				? SERVER_SETUP_TYPES.filter((tab) => fitsEnvironment(model.environment, tab))
				: instanceId === undefined
					? TABS.filter((tab) => tab !== 'plugin')
					: projectType === 'server'
						? []
						: TABS.filter((tab) =>
								target === undefined
									? tab !== 'plugin'
									: fits(tab, { ...target, server: collecting !== undefined }, tags) &&
										fitsEnvironment(model.environment, tab),
							)
			// The loaders of a resource or data pack say nothing about it.
			const excludeLoaders = ['resourcepack', 'datapack'].includes(projectType)
			// A tag every result has is the first to go when a card runs out of room.
			const deprioritizedTags = [
				...selected
					.filter((s) => s.type.startsWith('category:') && s.negative !== true)
					.map((s) => s.option),
				...(tags?.loaders ?? [])
					.filter((loader) => !loader.supportedProjectTypes.includes(projectType))
					.map((loader) => loader.name),
			]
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
			const dependsMatch = h.queries.dependsMatches
			const byId = h.queries.dependsById[0]?.result
			const idHit =
				byId !== undefined && AsyncResult.isSuccess(byId)
					? [{ id: byId.value.id, title: byId.value.title, iconUrl: byId.value.iconUrl }]
					: []
			const dependsResults =
				model.dependsOpen && AsyncResult.isSuccess(dependsMatch)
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
			const results = h.queries.results
			// The results before stay until the next ones are there. A search that failed found nothing.
			const loaded =
				AsyncResult.isSuccess(results) || results.waiting
					? Option.getOrUndefined(AsyncResult.value(results))
					: undefined
			const loading = loaded === undefined && (AsyncResult.isInitial(results) || results.waiting)
			const pager = {
				page: model.page + 1,
				count: loaded === undefined ? 1 : Math.max(1, Math.ceil(loaded.totalHits / model.size)),
				onPage: (page: number) => Message.Paged({ page: page - 1 }),
			}
			const sort = sortOf(projectType, model.sort)
			const hits = loaded?.hits ?? []
			return PageLayout(h, {
				loading: AsyncResult.isInitial(results),
				sidebar: [
					BrowseSidebar(h, {
						intl,
						// How the advanced part was last left is in the settings, so it waits for them.
						groups: groups.filter((group) => group.part !== 'advanced' || settings !== undefined),
						selected,
						provided: providedTo(h.props, instance),
						unlocked: model.unlocked,
						target:
							target === undefined
								? undefined
								: { name: target.name, server: coreId !== undefined },
						toggles: hideable
							? [
									{
										key: 'hide-installed',
										label: intl.formatMessage(
											projectType === 'server'
												? messages.hideAddedServers
												: projectType === 'modpack'
													? messages.hideInstalledModpacks
													: commonMessages.hideInstalledContentLabel,
										),
										value: hideInstalled,
										onInput: (hide) => Message.HidInstalled({ hide }),
									},
									...(picks.length > 0
										? [
												{
													key: 'hide-picked',
													label: intl.formatMessage(commonMessages.hideSelectedContentLabel),
													value: model.hidePicked,
													onInput: (hide: boolean) => Message.HidPicked({ hide }),
												},
											]
										: []),
								]
							: [],
						environment: asksEnvironment
							? {
									value: model.environment,
									onPick: (environment) => Message.PickedEnvironment({ environment }),
								}
							: undefined,
						expanded: model.expanded,
						advancedOpen: settings?.advancedFiltersCollapsed === false,
						project: DependsOn(h, {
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
							onTypesOpenChange: (id, open) => Message.ChangedDependencyTypes({ id, open }),
							onToggleType: (type) => Message.ToggledDependencyType({ type }),
						}),
						onToggle: (type, option, negative) => Message.ToggledFilter({ type, option, negative }),
						onChange: (type, options, negative) =>
							Message.ChangedOptions({ type, options, negative }),
						onToggleExpanded: (type) => Message.ToggledExpanded({ type }),
						onAdvancedOpen: (open) => Message.ChangedAdvancedOpen({ open }),
						onUnlock: (id) => Message.Unlocked({ id }),
						onRelock: (id) => Message.Relocked({ id }),
					}),
				],
				main: h.div.class('flex flex-col gap-2 p-6').children(
					instanceInfo !== undefined &&
						BrowseHeader(h, {
							key: 'header',
							props: {
								instance: instanceInfo,
								coreId,
								from,
								addingServer: projectType === 'server',
								glides: model.glides,
								warning:
									target?.playsServer === true &&
									target.loader !== 'vanilla' &&
									projectType !== 'server'
										? intl.formatMessage(messages.serverInstanceWarning)
										: undefined,
								class: 'mb-2',
							},
							onEmit: { Back: () => Message.ClickedBack() },
						}),
					h.div
						.key('toolbar')
						.class('flex flex-col gap-4')
						.children(
							tabs.length > 1 &&
								ToolbarTabs(h, {
									key: 'tabs',
									class: 'self-start',
									label: intl.formatMessage(messages.projectTypes),
									value: projectType,
									tabs: tabs.map((tab) => ({
										value: tab as string,
										label: intl.formatMessage(getProjectTypeCategoryMessage(tab)),
									})),
									onSelect: (projectType) => Message.PickedTab({ projectType }),
								}),
							ListToolbar(h, {
								key: 'search',
								intl,
								search: {
									value: model.text,
									maxlength: 256,
									placeholder: intl.formatMessage(messages.searchPlaceholder, {
										projectType: formatProjectTypeSentence(intl.formatMessage, projectType, 2),
									}),
									onInput: (query) => Message.Searched({ query }),
								},
								controls: [
									SelectMenu(h, {
										key: 'view',
										icon: ListOrderedIcon,
										label: intl.formatMessage(messages.resultsPerPageCurrent, {
											count: model.size,
										}),
										tooltip: intl.formatMessage(messages.resultsPerPage),
										options: VIEW_SIZES.map((size) => ({
											value: String(size),
											label: String(size),
										})),
										value: String(model.size),
										onSelect: (size) => Message.Viewed({ size: Number(size) }),
									}),
									SelectMenu(h, {
										key: 'sort',
										icon: ArrowUpDownIcon,
										label: intl.formatMessage(messages.sort, {
											mode: intl.formatMessage(SORT_LABELS[sort]),
										}),
										options: SORTS[projectType === 'server' ? 'server' : 'project'].map(
											(option) => ({
												value: option,
												label: intl.formatMessage(SORT_LABELS[option]),
											}),
										),
										value: sort,
										onSelect: (sort) => Message.Sorted({ sort }),
									}),
								],
								pager,
							}),
							model.linkOverrides &&
								h.div.key('link-overrides').children(
									Admonition(h, {
										type: 'info',
										header: intl.formatMessage(messages.linkOverrides),
										inlineActions: true,
										centerContent: true,
										actions: [
											Button(h, { type: 'colored', color: 'blue' })
												.on('click', Message.AppliedSaved())
												.children(
													RotateCounterClockwiseIcon(h).attr('aria-hidden', 'true'),
													intl.formatMessage(messages.applySaved),
												),
										],
									}),
								),
						),
					h.div
						.key('results')
						.class('mt-2 [overflow-anchor:none]')
						.children(
							loading
								? h.section.key('loading').children(LoadingIndicator(h))
								: model.offline && (loaded?.totalHits ?? 0) === 0
									? h.section.key('offline').children(intl.formatMessage(messages.offline))
									: hits.length === 0
										? h.section
												.key('none')
												.class('text-center')
												.children(h.p.children(intl.formatMessage(messages.noResults)))
										: ProjectCardList(h)
												.key('cards')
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
																		toInstance: instanceId !== undefined,
																		installed:
																			instanceId === undefined
																				? instances.some(
																						({ link }) => playedProjectOf(link) === hit.projectId,
																					)
																				: addedServers.has(hit.projectId),
																		stop: stopOfServer(hit.projectId),
																		preparing: model.installing.includes(hit.projectId),
																		installing: h.reads.newInstance.installingServers.includes(
																			hit.projectId,
																		),
																		ping:
																			pings?.[hit.minecraftJavaServer?.address ?? '']?.ping ??
																			undefined,
																	})
																: Card(h, intl, hit, {
																		href: AppRoute.Description.href({
																			params: { id: hit.projectId },
																			search: { ...search, ...versionFilters },
																		}),
																		installed:
																			!setup &&
																			projectType !== 'modpack' &&
																			installed.has(hit.projectId),
																		installing:
																			model.installing.includes(hit.projectId) ||
																			h.reads.newInstance.startingModpacks.includes(
																				hit.projectId,
																			) ||
																			model.settingUp?.projectId === hit.projectId ||
																			(model.installingPicks && pickedRoots.has(hit.projectId)),
																		validating:
																			coreId !== undefined &&
																			projectType !== 'modpack' &&
																			!model.installingPicks,
																		pick: pickedRoots.has(hit.projectId)
																			? 'picked'
																			: picked.has(hit.projectId)
																				? 'needed'
																				: null,
																		locked: model.installingPicks,
																		published: model.sort === 'newest',
																		inInstance: instanceId !== undefined,
																		setup,
																		projectType,
																		excludeLoaders,
																		deprioritizedTags,
																	}),
														),
													),
												),
							h.div
								.class('mt-3 flex justify-end')
								.children(Pagination(h, { ...pager, key: 'bottom', intl })),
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
					ChooseVersionModal(h, {
						key: 'choose-version',
						props: {
							open: model.choosingOpen,
							choosing: model.choosing,
							...(instanceInfo === undefined || setup
								? {}
								: {
										target: {
											gameVersion: instanceInfo.gameVersion,
											loader: instanceInfo.loader,
											channel: instanceInfo.updateChannel,
										},
									}),
						},
						onEmit: {
							Chose: ({ versionId, compatible }) => Message.ChoseVersion({ versionId, compatible }),
							Closed: () => Message.ClosedVersions(),
						},
					}),
					collecting !== undefined &&
						ServerPicksBar(h, {
							key: 'picks',
							props: {
								...collecting,
								leaving: model.leaving,
								covered: model.choosingOpen || model.warning,
							},
							onEmit: {
								ChangedInstalling: ({ installing }) =>
									Message.ChangedInstallingPicks({ installing }),
								Stayed: () => Message.StayedWithPicks(),
							},
						}),
					from !== undefined &&
						coreId !== undefined &&
						instanceId !== undefined &&
						SetUpFromBrowse(h, {
							key: 'set-up',
							props: { coreId, serverId: instanceId, from, project: model.settingUp },
							onEmit: { Closed: () => Message.ClosedSetup() },
						}),
					AddServerToInstanceModal(h, {
						key: 'add-server',
						props: { adding: model.addingServer },
						onEmit: { Closed: () => Message.ClosedAddServer() },
					}),
					model.installToPlay !== null &&
						InstallToPlayModal(h, {
							key: `install-to-play:${model.installToPlay.projectId}`,
							props: { install: model.installToPlay },
							onEmit: {
								Install: () => Message.ConfirmedInstallToPlay(),
								Closed: () => Message.ClosedInstallToPlay(),
							},
						}),
					MinecraftRequiredModal(h, {
						key: 'minecraft-required',
						props: { open: model.minecraftRequired },
						onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
					}),
					LaunchErrorModal(h, {
						key: 'launch-error',
						props: { failure: model.launchFailure },
						onEmit: { Closed: () => Message.ClosedLaunchError() },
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
				GetTags.layer,
				LocalInstances.layer,
				Processes.layer,
				InstanceWorldList.layer,
				StopInstance.layer,
				InstallProject.layer,
				InstallVersionAlone.layer,
				JoinServerProject.layer,
				AddServerToInstance.layer,
				ServerPings.layer,
				CopyText.layer,
				WatchClientSettings.layer,
				BrowseSettingsLayer,
				PrepareServerProject.layer,
				ServerPicksLayer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

/** The changes that end a project's install or play: it is no longer pending. */
const without = (projectId: string) => ({
	installing: (ids: ReadonlyArray<string>) => ids.filter((id) => id !== projectId),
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
					: Message.FailedPlay({ projectId: server.projectId, failure: error }),
		}),
	)

const whereOf = (coreId: string | undefined): Where =>
	coreId === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId, name: coreId }

/** The projects an instance or a server has. */
const contentIds = (
	content:
		| AsyncResult.AsyncResult<ReadonlyArray<{ readonly project_id: string | null }>, unknown>
		| undefined,
) =>
	content !== undefined && AsyncResult.isSuccess(content)
		? content.value.flatMap(({ project_id }) => (project_id === null ? [] : [project_id]))
		: []

/** The modpacks this computer has an instance of. */
const modpackIds = (instances: AsyncResult.AsyncResult<ReadonlyArray<Instance>, unknown>) =>
	AsyncResult.getOrElse(instances, () => []).flatMap(({ link }) =>
		link?._tag === 'ModrinthModpack' ? [link.projectId] : [],
	)

/** The server projects in an instance's server list. */
const serverIds = (worlds: AsyncResult.AsyncResult<ReadonlyArray<InstanceWorld>, unknown>) =>
	AsyncResult.getOrElse(worlds, () => []).flatMap(({ kind }) =>
		kind._tag === 'Server' && kind.projectId !== null ? [kind.projectId] : [],
	)

/** Says that something failed, and why. */
const failed = (intl: VIntl, reason: string) =>
	NotificationChange.Added({
		notification: {
			title: intl.formatMessage(commonMessages.errorNotificationTitle),
			text: reason,
			type: 'error',
		},
	})

/** What a tab's link keeps: what is added to, whether its content is hidden, and where it runs. */
const tabSearchOf = (
	{
		instanceId,
		coreId,
		from,
	}: {
		readonly instanceId?: string | undefined
		readonly coreId?: string | undefined
		readonly from?: SetupFrom | undefined
	},
	{
		hideInstalled,
		environment,
	}: { readonly hideInstalled: boolean; readonly environment: ServerEnvironment | null },
) =>
	instanceId === undefined
		? {}
		: {
				i: instanceId,
				...(coreId === undefined ? {} : { core: coreId }),
				...(from === undefined ? {} : { from }),
				...(hideInstalled ? { ai: 'true' } : {}),
				...(environment === null ? {} : { env: environment }),
			}

/** What the version picked for a server has to fit. */
const serverTargetOf = (instance: AsyncResult.AsyncResult<Instance, unknown>) =>
	AsyncResult.isSuccess(instance)
		? {
				gameVersion: instance.value.gameVersion,
				loader: instance.value.loader,
				channel: instance.value.updateChannel,
			}
		: undefined

/** What decides the filters of a page that adds to an instance or a server. */
const targetOf = (instance: AsyncResult.AsyncResult<Instance, unknown>) =>
	AsyncResult.isSuccess(instance)
		? {
				name: instance.value.name,
				gameVersion: instance.value.gameVersion,
				loader: instance.value.loader as string,
				playsServer:
					instance.value.link?._tag === 'ServerProject' ||
					instance.value.link?._tag === 'ServerProjectModpack',
			}
		: undefined

/** The filters the page sets: what the instance runs, or a modpack that has to run on the server. */
const providedTo = (
	{ projectType, from }: { readonly projectType: string; readonly from?: SetupFrom | undefined },
	instance: AsyncResult.AsyncResult<Instance, unknown>,
): ReadonlyArray<FilterValue> =>
	from === undefined
		? providedBy(projectType, targetOf(instance))
		: projectType === 'modpack'
			? [{ type: 'environment', option: 'server' }]
			: []

/** The page was opened with filters of its own. */
const isLinked = (props: {
	readonly filters?: ReadonlyArray<string> | undefined
	readonly dependencies?: ReadonlyArray<string> | undefined
}) => (props.filters ?? []).length > 0 || (props.dependencies ?? []).length > 0

/** The exclusions saved on this computer that a project type offers. */
const savedExclusions = (projectType: string) =>
	advancedIds(projectType)
		.filter((id) => readAdvancedPrefs().includes(id))
		.map((option) => ({ type: 'advanced', option, negative: true }))

/** The options picked of one filter, without those left out. */
const pickedOf = (selected: ReadonlyArray<FilterValue>, type: string) =>
	selected.filter((s) => s.type === type && s.negative !== true).map((s) => s.option)

/** A link's list of options, left out of it while there are none. */
const linkedOf = <const Key extends string>(key: Key, options: ReadonlyArray<string>) =>
	options.length === 0 ? {} : { [key]: options }

/** The versions and loaders the unlocked filters ask for, when what they are added to runs none of them. */
export const conflictOf = (
	projectType: string,
	target: { readonly gameVersion: string; readonly loader: string } | undefined,
	selected: ReadonlyArray<FilterValue>,
	unlocked: ReadonlyArray<string>,
) => {
	if (target === undefined) return undefined
	const fixed = providedBy(projectType, target).map(({ type }) => type)
	const locked = (type: string) => fixed.includes(type) && !unlocked.includes(type)
	const gameVersions = locked('game_version')
		? [target.gameVersion]
		: pickedOf(selected, 'game_version')
	const loaders =
		projectType !== 'mod' ? [] : locked('loader') ? [target.loader] : pickedOf(selected, 'loader')
	return (gameVersions.length > 0 && !gameVersions.includes(target.gameVersion)) ||
		(loaders.length > 0 && !loaders.includes(target.loader))
		? { gameVersions, loaders }
		: undefined
}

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
		atPointer: true,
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

/** A server search result: its stats and tags, and adding, playing or stopping it. */
const ServerCard = (
	h: H,
	intl: VIntl,
	hit: SearchHit,
	{
		href,
		toInstance,
		installed,
		stop,
		preparing,
		installing,
		ping,
	}: {
		readonly href: string
		/** An instance is open, so the server can only be added to it. */
		readonly toInstance: boolean
		readonly installed: boolean
		/** Stops the running game that plays it. */
		readonly stop: Stop<typeof Message.Type> | undefined
		readonly preparing: boolean
		readonly installing: boolean
		/** Milliseconds, once the App has pinged the server. */
		readonly ping: number | undefined
	},
) => {
	const server = hit.minecraftJavaServer
	const content = server?.content
	const address = server?.address
	const busy = preparing || installing
	const add = Message.ClickedAddServer({
		server: {
			projectId: hit.projectId,
			name: hit.title,
			address: address ?? '',
			contentKind: content?.kind ?? null,
		},
	})
	const addable = !installed && address != null
	const addIcon = (installed ? CheckIcon : PlusIcon)(h).attr('aria-hidden', 'true')
	return ProjectCard(h, {
		key: hit.projectId,
		intl,
		link: href,
		iconUrl: hit.iconUrl ?? null,
		tintBy: hit.projectId,
		title: hit.title,
		summary: hit.description,
		tags: hit.categories,
		maxTags: 2,
		excludeLoaders: true,
		server: {
			online: server?.ping?.data?.playersOnline ?? 0,
			statusOnline: server?.ping?.data != null,
			recentPlays: server?.verifiedPlays2w ?? 0,
			ping,
			region: hit.minecraftServer?.region,
			modpack:
				content?.kind === 'modpack' && content.projectName
					? {
							name: content.projectName,
							icon: content.projectIcon,
							custom: content.projectId === hit.projectId,
							link:
								content.projectId === hit.projectId || content.projectId == null
									? undefined
									: AppRoute.Description.href({ params: { id: content.projectId } }),
						}
					: undefined,
		},
		actions: h.div.class('flex gap-2').children(
			toInstance
				? ActionButton(h, { disabled: !addable })
						.key('add-to-instance')
						.on('click', add)
						.children(addIcon, intl.formatMessage(installed ? messages.added : messages.addServer))
				: Tooltip(h, {
						key: `add:${hit.projectId}`,
						text: intl.formatMessage(
							installed ? messages.alreadyAdded : commonMessages.addServerToInstanceButton,
						),
						trigger: IconButton(h, {
							label: intl.formatMessage(
								installed ? messages.alreadyAdded : commonMessages.addServerToInstanceButton,
							),
							disabled: !addable,
						})
							.on('click', add)
							.children(addIcon),
					}),
			!toInstance &&
				(stop === undefined
					? ActionButton(h, {
							disabled: busy || address == null || content == null,
						})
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
								(busy ? SpinnerIcon : PlayIcon)(h).attr('aria-hidden', 'true'),
								intl.formatMessage(
									installing ? commonMessages.installingLabel : commonMessages.playButton,
								),
							)
					: ActionButton(h, { type: 'colored', color: 'red', disabled: stop.disabled })
							.key('stop')
							.on('click', stop.onPick)
							.children(StopCircleIcon(h).attr('aria-hidden', 'true'), stop.label)),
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
		validating,
		pick,
		locked,
		published,
		inInstance,
		setup,
		projectType,
		excludeLoaders,
		deprioritizedTags,
	}: {
		readonly href: string
		readonly installed: boolean
		readonly installing: boolean
		/** A server first gets the project's version settled, so its button says that instead. */
		readonly validating: boolean
		/** Whether it is picked for the server, itself or as what a pick needs. */
		readonly pick: 'picked' | 'needed' | null
		/** Nothing can be picked while the picks are installed. */
		readonly locked: boolean
		readonly published: boolean
		readonly inInstance: boolean
		/** The server is set up with what is picked. */
		readonly setup: boolean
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
		author: {
			name: hit.organization ?? hit.author,
			link:
				hit.organizationId == null
					? AppRoute.User.href({ params: { user: hit.authorId ?? hit.author } })
					: `https://modrinth.com/organization/${hit.organizationId}`,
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
		// Modrinth may leave out a hit's version; then there is nothing to install.
		actions:
			hit.versionId === undefined && !installed
				? undefined
				: InstallButtons(h, intl, hit, {
						projectType,
						inInstance,
						setup,
						installed,
						installing,
						validating,
						pick,
						locked,
					}),
	})

const splitClass =
	'transition-[background-color,color,box-shadow,filter,opacity,transform,border-radius,width,margin] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]'

/** A card's button, which glides to its width when its label changes. */
const ActionButton = (h: H, options: Pick<ButtonProps, 'type' | 'color' | 'disabled'> = {}) =>
	Button(h, options)
		.class(splitClass, 'overflow-hidden [justify-content:safe_center]')
		.onMount(AnimateWidth({}))

/** A card's Install, joined for an instance or a server by a button that asks which version. */
const InstallButtons = (
	h: H,
	intl: VIntl,
	hit: SearchHit,
	{
		projectType,
		inInstance,
		setup,
		installed,
		installing,
		validating,
		pick,
		locked,
	}: Pick<
		Parameters<typeof Card>[3],
		| 'projectType'
		| 'inInstance'
		| 'setup'
		| 'installed'
		| 'installing'
		| 'validating'
		| 'pick'
		| 'locked'
	>,
) => {
	const project = {
		projectId: hit.projectId,
		title: hit.title,
		projectType,
		iconUrl: hit.iconUrl ?? null,
	}
	const chooseVersion = intl.formatMessage(messages.chooseVersion)
	const picked = pick !== null && !installed && !installing
	const disabled = installed || installing || locked || (picked && pick === 'needed')
	const choosable = inInstance && !picked && (!setup || projectType === 'modpack')
	return h.div.class('flex gap-2').children(
		ButtonGroup(h).children(
			ActionButton(h, { type: installed ? 'quiet' : 'base', disabled })
				.key('install')
				.class(
					installed && '!rounded-r-lg !text-secondary !opacity-100',
					picked && '!bg-button-bgSelected !text-button-textSelected [&>svg]:!text-inherit',
				)
				.on(
					'click',
					picked
						? Message.ClickedPicked({ projectId: hit.projectId })
						: setup
							? Message.PickedForSetup({ project: serverProjectOf(hit, projectType) })
							: Message.ClickedInstall({
									...project,
									latestVersion: hit.versionId ?? '',
								}),
				)
				.children(
					(picked || installed ? CheckIcon : installing ? SpinnerIcon : PlusIcon)(h).attr(
						'aria-hidden',
						'true',
					),
					intl.formatMessage(
						installed
							? commonMessages.installedLabel
							: installing
								? validating
									? commonMessages.validatingLabel
									: commonMessages.installingLabel
								: picked
									? commonMessages.selectedLabel
									: inInstance || projectType === 'modpack'
										? commonMessages.installButton
										: messages.addToInstance,
					),
				),
			choosable &&
				Tooltip(h, {
					key: `choose:${hit.projectId}`,
					text: disabled ? undefined : chooseVersion,
					trigger: IconButton(h, {
						label: chooseVersion,
						disabled,
					})
						.class(
							splitClass,
							// The tooltip's own box keeps the group from joining this one.
							'ms-px overflow-hidden !rounded-l-none',
							installed && 'pointer-events-none !ms-0 !w-0 !opacity-0',
						)
						.attr('aria-hidden', installed ? 'true' : undefined)
						.on('click', Message.AskedVersion({ choosing: { ...project, filters: null } }))
						.children(MoreHorizontalIcon(h).attr('aria-hidden', 'true')),
				}),
		),
	)
}
