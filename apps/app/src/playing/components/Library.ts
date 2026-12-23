import './Library.css'

import {
	instanceList,
	type ListedInstance,
	type ServerOnCore,
	serversOnCores,
} from '@amberite/client-runtime/instanceList'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { ClientSettings } from '@amberite/client-runtime/queries/settings/ClientSettings'
import { AccessibleShare, AccessibleShares } from '@amberite/client-runtime/queries/sharing'
import { CoreServers } from '@amberite/client-runtime/servers'
import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID } from '@amberite/contracts/playing'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { DropdownFilterBar } from '@amberite/ui/components/base/DropdownFilterBar'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import ArrowUpDownIcon from '@modrinth/assets/icons/arrow-up-down.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import GripVerticalIcon from '@modrinth/assets/icons/grip-vertical.svg?view'
import ImportIcon from '@modrinth/assets/icons/import.svg?view'
import LayoutGridIcon from '@modrinth/assets/icons/layout-grid.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { SortableList } from 'effect/ui/kit'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { runs } from '../../servers/servers.ts'
import { JoinShare } from '../../sharing/components/JoinShare.ts'
import {
	type ActionFailed,
	CreateInstanceGroup,
	DeleteInstanceGroup,
	GiveUpShare,
	PlayInstance,
	RemoveInstance,
	RenameInstanceGroup,
	SetInstanceGroupOrder,
	SetInstanceHidden,
	StopInstance,
} from '../commands.ts'
import { isInstalling, isPlaying, loaderLabel } from '../instance.ts'
import {
	defaultLibraryDisplay,
	filterValues,
	isNarrowed,
	LibraryDisplay,
	LibraryFilter,
	type LibraryGroup,
	LibraryGroupBy,
	libraryGroups,
	LibrarySort,
	UNGROUPED,
	visibleEntries,
} from '../library.ts'
import { drawnIcon } from './DrawnIcon.ts'
import { LibraryCard } from './LibraryCard.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const messages = defineMessages({
	library: { id: 'app.library.title', defaultMessage: 'Library' },
	search: { id: 'app.library.search.placeholder', defaultMessage: 'Search' },
	noSearchResults: {
		id: 'app.library.search.no-results.title',
		defaultMessage: 'No instances match your search.',
	},
	filterBy: { id: 'app.library.filter.label', defaultMessage: 'Filter by' },
	addFilter: { id: 'app.library.filter.add', defaultMessage: 'Add filter' },
	clearFilters: { id: 'app.library.filter.clear', defaultMessage: 'Clear filters' },
	sharing: { id: 'app.library.filter.sharing', defaultMessage: 'Sharing' },
	shared: { id: 'app.library.filter.sharing.shared', defaultMessage: 'Shared' },
	notShared: { id: 'app.library.filter.sharing.not-shared', defaultMessage: 'Not shared' },
	owner: { id: 'app.library.filter.owner', defaultMessage: 'Owner' },
	ownerMe: { id: 'app.library.filter.owner.me', defaultMessage: 'You' },
	ownerOthers: { id: 'app.library.filter.owner.others', defaultMessage: 'Others' },
	newInstance: { id: 'app.library.context-menu.create-instance', defaultMessage: 'New instance' },
	sortBy: { id: 'app.library.sort.label', defaultMessage: 'Sort by' },
	groupBy: { id: 'app.library.group-by.label', defaultMessage: 'Group by' },
	name: { id: 'app.library.sort.name', defaultMessage: 'Name' },
	lastPlayed: { id: 'app.library.sort.last-played', defaultMessage: 'Last played' },
	hoursPlayed: { id: 'app.library.sort.hours-played', defaultMessage: 'Hours played' },
	created: { id: 'app.library.sort.date-created', defaultMessage: 'Date created' },
	modified: { id: 'app.library.sort.date-modified', defaultMessage: 'Date modified' },
	loader: { id: 'app.library.sort.loader', defaultMessage: 'Loader' },
	gameVersion: { id: 'app.library.sort.game-version', defaultMessage: 'Game version' },
	instanceType: { id: 'app.library.group-by.instance-type', defaultMessage: 'Instance type' },
	noGrouping: { id: 'app.library.group-by.none', defaultMessage: 'No grouping' },
	customGroup: { id: 'app.library.group-by.group', defaultMessage: 'Custom group' },
	ungrouped: { id: 'app.library.group.none', defaultMessage: 'None' },
	newGroup: { id: 'app.library.group.new', defaultMessage: 'New group' },
	renameGroup: { id: 'app.library.group.rename', defaultMessage: 'Rename group' },
	deleteGroup: { id: 'app.library.group.delete', defaultMessage: 'Delete group' },
	moveGroup: { id: 'app.library.group.move', defaultMessage: 'Move {name}' },
	groupPickedUp: {
		id: 'app.library.group.picked-up',
		defaultMessage:
			'{name} picked up, position {position} of {count}. Use the arrow keys to move it, then press Enter to drop it.',
	},
	groupMoved: {
		id: 'app.library.group.moved',
		defaultMessage: '{name}, position {position} of {count}.',
	},
	sharedByYou: { id: 'app.library.instance.shared-by-you', defaultMessage: 'Shared by you' },
	sharedBy: { id: 'app.library.instance.shared-by', defaultMessage: 'Shared by {name}' },
	moreActions: { id: 'app.library.instance.more', defaultMessage: 'More actions for {name}' },
	hideFromLibrary: {
		id: 'app.library.instance.hide-from-library',
		defaultMessage: 'Hide from library',
	},
	deleteInstance: {
		id: 'instance.settings.tabs.general.delete',
		defaultMessage: 'Delete instance',
	},
	deleteInstanceDescription: {
		id: 'app.instance.delete.description',
		defaultMessage:
			'This permanently deletes {name} from your device, including its worlds, configs and content. It cannot be undone.',
	},
	deleteGroupDescription: {
		id: 'app.library.group.delete.description',
		defaultMessage: 'The instances in {name} stay in your library.',
	},
	groupName: { id: 'app.library.group.name', defaultMessage: 'Group name' },
	save: { id: 'app.library.group.save', defaultMessage: 'Save' },
	custom: { id: 'app.library.filter.instance-type.custom', defaultMessage: 'Custom' },
	modpack: { id: 'app.library.filter.instance-type.modpack', defaultMessage: 'Modpack' },
	server: { id: 'app.library.filter.instance-type.server', defaultMessage: 'Server' },
	notInstalled: {
		id: 'app.library.filter.instance-type.not-installed',
		defaultMessage: 'Not installed',
	},
	coreOffline: { id: 'app.library.server.core-offline', defaultMessage: 'Offline · {name}' },
	notSetUp: { id: 'app.library.server.not-set-up', defaultMessage: 'Not set up' },
	install: { id: 'app.library.share.install', defaultMessage: 'Install' },
	installWithName: { id: 'app.library.share.install-with-name', defaultMessage: 'Install {name}' },
	leaveShare: { id: 'app.library.share.leave', defaultMessage: 'Leave shared instance' },
	leaveShareDescription: {
		id: 'app.library.share.leave.description',
		defaultMessage:
			'This also removes you from servers that use {name}. You need a new invite to install it again.',
	},
	stopSharing: { id: 'app.library.share.stop', defaultMessage: 'Stop sharing' },
	stopSharingDescription: {
		id: 'app.library.share.stop.description',
		defaultMessage:
			'This deletes the shared {name} for everyone. Friends who installed it keep their copy but get no more updates.',
	},
	collapseGroup: { id: 'app.library.group.collapse', defaultMessage: 'Collapse group' },
	expandGroup: { id: 'app.library.group.expand', defaultMessage: 'Expand group' },
	play: { id: 'app.library.instance.play', defaultMessage: 'Play' },
	stop: { id: 'app.library.instance.stop', defaultMessage: 'Stop' },
	installing: { id: 'app.library.instance.installing', defaultMessage: 'Installing...' },
	openWithName: { id: 'app.library.instance.open-with-name', defaultMessage: 'Open {name}' },
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
	welcomeTitle: { id: 'app.welcome-screen.title', defaultMessage: 'Welcome to Amberite' },
	welcomeDescription: {
		id: 'app.welcome-screen.description',
		defaultMessage: 'Ready to start playing?',
	},
	createInstance: {
		id: 'app.welcome-screen.create-instance',
		defaultMessage: 'Create an instance',
	},
	importPrompt: {
		id: 'app.welcome-screen.import-prompt',
		defaultMessage: 'Escaping another launcher?',
	},
	importFromLauncher: {
		id: 'app.welcome-screen.import-from-launcher',
		defaultMessage: 'Import from launcher',
	},
})

const sortLabels = {
	name: messages.name,
	lastPlayed: messages.lastPlayed,
	hoursPlayed: messages.hoursPlayed,
	created: messages.created,
	modified: messages.modified,
	loader: messages.loader,
	gameVersion: messages.gameVersion,
} satisfies Record<LibrarySort, unknown>

const groupByLabels = {
	group: messages.customGroup,
	instanceType: messages.instanceType,
	loader: messages.loader,
	gameVersion: messages.gameVersion,
	none: messages.noGrouping,
} satisfies Record<LibraryGroupBy, unknown>

const instanceTypeLabels: Record<string, (typeof messages)[keyof typeof messages]> = {
	custom: messages.custom,
	modpack: messages.modpack,
	server: messages.server,
	notInstalled: messages.notInstalled,
}

const Message = UiSchema.TaggedEnum({
	ChangedSearch: { search: Schema.String },
	PickedSort: { sortBy: LibrarySort },
	PickedGroupBy: { groupBy: LibraryGroupBy },
	ChangedFilter: { filter: LibraryFilter, values: Schema.Array(Schema.String) },
	ClearedFilters: {},
	ToggledGroup: { id: Schema.String },
	ReorderedGroups: { from: Schema.Number, to: Schema.Number },
	ClickedHide: { instanceId: Schema.String },
	ClickedPlay: { instanceId: Schema.String },
	ClickedStop: { instanceId: Schema.String },
	ClickedNewInstance: {},
	ClickedImport: {},
	ClickedNewGroup: {},
	ClickedRenameGroup: { id: Schema.String, name: Schema.String },
	ChangedGroupName: { name: Schema.String },
	ConfirmedGroupName: {},
	CancelledGroupName: {},
	ClickedDeleteGroup: { id: Schema.String, name: Schema.String },
	ClickedDeleteInstance: { id: Schema.String, name: Schema.String },
	ConfirmedDeleteInstance: {},
	CancelledDeleteInstance: {},
	ClickedInstall: { share: AccessibleShare },
	ClosedInstall: {},
	ClickedGiveUp: { share: AccessibleShare },
	ConfirmedGiveUp: {},
	CancelledGiveUp: {},
	ConfirmedDeleteGroup: {},
	CancelledDeleteGroup: {},
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { reason: Schema.String },
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
type Message = typeof Message.Type

export const LibraryEvents = UiSchema.TaggedEnum({ RequestedNewInstance: {}, RequestedImport: {} })

const DISPLAY_KEY = 'library/display'
const DisplayTag = Query.Tag('library/display')

const displayStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, LibraryDisplay),
)

/**
 * How the library was last laid out, else the default. A query, so a return to Home draws it from
 * the cache in its first frame, as the old App's kept view state did.
 */
class KeptLibraryDisplay extends Query.Service<KeptLibraryDisplay>()('playing/KeptLibraryDisplay', {
	success: LibraryDisplay,
	tags: [DisplayTag],
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			displayStore,
			(store) => () =>
				store.get(DISPLAY_KEY).pipe(
					Effect.map(Option.getOrElse(() => defaultLibraryDisplay)),
					Effect.orElseSucceed(() => defaultLibraryDisplay),
				),
		),
	)
}

/** Keeps the library's layout for the next visit. */
export class SaveLibraryDisplay extends Command.Service<SaveLibraryDisplay>()(
	'playing/SaveLibraryDisplay',
	{ args: { display: LibraryDisplay }, mode: 'switch', invalidates: () => [DisplayTag] },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			displayStore,
			(store) =>
				({ display }) =>
					store.set(DISPLAY_KEY, display).pipe(
						Effect.tapError((cause) => Effect.logError('Could not keep the library layout', cause)),
						Effect.ignore,
					),
		),
	)
}

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed) => Message.FailedAction({ reason: error.reason }),
})

/** The layout changed here, else the kept one, or null until that is read. */
const displayOf = (
	model: { readonly display: LibraryDisplay | null },
	kept: AsyncResult.AsyncResult<LibraryDisplay, unknown>,
) => model.display ?? (AsyncResult.isSuccess(kept) ? kept.value : null)

const shownDisplay = (
	model: { readonly display: LibraryDisplay | null },
	kept: AsyncResult.AsyncResult<LibraryDisplay, unknown>,
) => displayOf(model, kept) ?? defaultLibraryDisplay

type CoresResult = AsyncResult.AsyncResult<typeof AccountCores.success.Type, unknown>

const coresOf = (cores: CoresResult) => Option.getOrNull(AsyncResult.value(cores)) ?? []

const Model = Schema.Struct({
	search: Schema.String,
	/** The layout as changed on this visit; null shows the kept one. */
	display: Schema.NullOr(LibraryDisplay),
	minecraftRequired: Schema.Boolean,
	/** The group being named: a new one when `id` is null. */
	naming: Schema.NullOr(Schema.Struct({ id: Schema.NullOr(Schema.String), name: Schema.String })),
	deleting: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
	removing: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
	installing: Schema.NullOr(AccessibleShare),
	givingUp: Schema.NullOr(AccessibleShare),
})

/**
 * Every instance of the account as cards, searched, sorted and grouped: this computer's, the
 * Cores' servers, and shares to install. A card opens its instance or server, and its button plays,
 * stops or installs it.
 */
export const LibraryNoDeps = Html.component({
	name: 'Library',
	model: Model,
	message: Message,
	events: LibraryEvents,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
		settings: { query: ClientSettings, args: () => ({}) },
		groups: { query: InstanceGroups, args: () => ({}) },
		shares: { query: AccessibleShares, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		// Not `CoreReachable`: it retries a Core that is off for as long as this page is open, and each
		// try asks the backend where the Core is.
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
		display: { query: KeptLibraryDisplay, args: () => ({}) },
	},
}).make({
	init: ($) =>
		$.set({
			search: '',
			display: null,
			minecraftRequired: false,
			naming: null,
			deleting: null,
			removing: null,
			installing: null,
			givingUp: null,
		}),
	update: {
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		ReorderedGroups: ($, { from, to }) => {
			const ids = AsyncResult.isSuccess($.queries.groups)
				? $.queries.groups.value.groups
						.map(({ id }) => id)
						.filter((id) => id !== FAVORITES_GROUP_ID)
				: []
			ids.splice(to, 0, ...ids.splice(from, 1))
			return $.run(SetInstanceGroupOrder.make({ ids }).pipe(finished))
		},
		ClickedHide: ($, { instanceId }) =>
			$.run(SetInstanceHidden.make({ instanceId, hidden: true }).pipe(finished)),
		PickedSort: ($, { sortBy }) => {
			const display = { ...shownDisplay($.model, $.queries.display), sortBy }
			return $.evolve({ display }).run(SaveLibraryDisplay.make({ display }))
		},
		PickedGroupBy: ($, { groupBy }) => {
			const display = { ...shownDisplay($.model, $.queries.display), groupBy }
			return $.evolve({ display }).run(SaveLibraryDisplay.make({ display }))
		},
		ChangedFilter: ($, { filter, values }) => {
			const shown = shownDisplay($.model, $.queries.display)
			const display = { ...shown, filters: { ...shown.filters, [filter]: values } }
			return $.evolve({ display }).run(SaveLibraryDisplay.make({ display }))
		},
		ClearedFilters: ($) => {
			const display = {
				...shownDisplay($.model, $.queries.display),
				filters: defaultLibraryDisplay.filters,
			}
			return $.evolve({ display }).run(SaveLibraryDisplay.make({ display }))
		},
		ToggledGroup: ($, { id }) => {
			const { collapsed, ...rest } = shownDisplay($.model, $.queries.display)
			const display = {
				...rest,
				collapsed: collapsed.includes(id)
					? collapsed.filter((other) => other !== id)
					: [...collapsed, id],
			}
			return $.evolve({ display }).run(SaveLibraryDisplay.make({ display }))
		},
		ClickedPlay: ($, { instanceId }) =>
			$.run(
				PlayInstance.make({ instanceId, quickPlay: { _tag: 'None' } }).pipe(
					Command.match({
						onSuccess: () => Message.FinishedAction(),
						onFailure: (error) =>
							error._tag === 'MinecraftAccountRequired'
								? Message.NeededMinecraftAccount()
								: Message.FailedPlay({ reason: error.reason }),
					}),
				),
			),
		ClickedStop: ($, { instanceId }) => $.run(StopInstance.make({ instanceId }).pipe(finished)),
		ClickedNewInstance: ($) => $.emit(LibraryEvents.RequestedNewInstance()),
		ClickedImport: ($) => $.emit(LibraryEvents.RequestedImport()),
		ClickedNewGroup: ($) => $.evolve({ naming: { id: null, name: '' } }),
		ClickedRenameGroup: ($, { id, name }) => $.evolve({ naming: { id, name } }),
		ChangedGroupName: ($, { name }) =>
			$.model.naming === null ? $.model : $.evolve({ naming: { ...$.model.naming, name } }),
		ConfirmedGroupName: ($) => {
			const naming = $.model.naming
			if (naming === null || naming.name.trim() === '') return $.model
			if (naming.id !== null)
				return $.evolve({ naming: null }).run(
					RenameInstanceGroup.make({ id: naming.id, name: naming.name }).pipe(finished),
				)
			// A new group shows once the library groups by them.
			const display = { ...shownDisplay($.model, $.queries.display), groupBy: 'group' as const }
			return $.evolve({ naming: null, display })
				.run(SaveLibraryDisplay.make({ display }))
				.run(CreateInstanceGroup.make({ name: naming.name }).pipe(finished))
		},
		CancelledGroupName: ($) => $.evolve({ naming: null }),
		ClickedDeleteGroup: ($, { id, name }) => $.evolve({ deleting: { id, name } }),
		ConfirmedDeleteGroup: ($) =>
			$.model.deleting === null
				? $.model
				: $.evolve({ deleting: null }).run(
						DeleteInstanceGroup.make({ id: $.model.deleting.id }).pipe(finished),
					),
		CancelledDeleteGroup: ($) => $.evolve({ deleting: null }),
		ClickedDeleteInstance: ($, removing) => $.evolve({ removing }),
		CancelledDeleteInstance: ($) => $.evolve({ removing: null }),
		ConfirmedDeleteInstance: ($) =>
			$.model.removing === null
				? $.model
				: $.evolve({ removing: null }).run(
						RemoveInstance.make({ instanceId: $.model.removing.id }).pipe(finished),
					),
		ClickedInstall: ($, { share }) => $.evolve({ installing: share }),
		ClosedInstall: ($) => $.evolve({ installing: null }),
		ClickedGiveUp: ($, { share }) => $.evolve({ givingUp: share }),
		CancelledGiveUp: ($) => $.evolve({ givingUp: null }),
		ConfirmedGiveUp: ($) =>
			$.model.givingUp === null
				? $.model
				: $.evolve({ givingUp: null }).run(
						GiveUpShare.make({
							sharedInstanceId: $.model.givingUp.id,
							owned: $.model.givingUp.owned,
						}).pipe(finished),
					),
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedPlay: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotStart),
						text: reason,
						type: 'error',
					},
				}),
			),
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		FinishedAction: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { instances, processes, hidden, settings, groups: userGroups } = h.queries
		const { shares, cores, servers } = h.queries
		const display = displayOf(model, h.queries.display)
		const narrowed = isNarrowed(model.search, shownDisplay(model, h.queries.display).filters)
		const list = AsyncResult.isSuccess(instances)
			? instanceList({
					local: instances.value,
					servers: serversOnCores(coresOf(cores), servers),
					shares: Option.getOrElse(AsyncResult.value(shares), () => []),
				})
			: undefined
		const entries = visibleEntries(
			list ?? [],
			new Set(AsyncResult.isSuccess(hidden) ? hidden.value : []),
		)
		const groups =
			display !== null && list !== undefined
				? libraryGroups(
						entries,
						model.search,
						display,
						AsyncResult.isSuccess(userGroups) ? userGroups.value : { groups: [], memberships: {} },
					)
				: undefined
		const running = AsyncResult.isSuccess(processes) ? processes.value : []
		const compact = AsyncResult.isSuccess(settings) && settings.value.compactInstanceCards
		const asked = [shares, cores, ...servers.map(({ result }) => result)]
		// Until the backend and every Core answered, the account may still have something to show.
		if (list?.length === 0 && !asked.some(({ _tag }) => _tag === 'Initial')) return welcome(h, intl)
		return h.div.class('p-6').children(
			h.section.class('flex min-h-[500px] flex-col gap-3 pb-16').children(
				h.h2
					.class('m-0 text-2xl font-semibold text-contrast')
					.children(intl.formatMessage(messages.library)),
				toolbar(h, intl, model.search, shownDisplay(model, h.queries.display), entries),
				groups === undefined || display === null
					? undefined
					: groups.length === 0
						? !narrowed
							? undefined
							: h.p
									.class('m-0 text-base text-primary')
									.children(intl.formatMessage(messages.noSearchResults))
						: groupList(h, intl, groups, {
								// The user's own groups, all of them shown, move by dragging.
								sortable: display.groupBy === 'group' && !narrowed,
								section: (group, handle) =>
									groupSection(h, intl, group, {
										collapsed: !narrowed && display.collapsed.includes(group.id),
										// A lone ungrouped section needs no header.
										showHeader:
											display.groupBy !== 'none' &&
											!(groups.length === 1 && group.id === UNGROUPED),
										editable: display.groupBy === 'group' && isUserGroup(group.id),
										handle,
										running,
										compact,
										starting: AsyncResult.isSuccess(h.queries.launching)
											? h.queries.launching.value
											: [],
									}),
							}),
			),
			MinecraftRequiredModal(h, {
				key: 'minecraft-required',
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			NewModal(h, {
				key: 'group-name',
				props: {
					open: model.naming !== null,
					header: intl.formatMessage(
						model.naming?.id === null ? messages.newGroup : messages.renameGroup,
					),
					width: '420px',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.CancelledGroupName(), AfterHide: () => undefined },
				slots: {
					body: h.form
						.on('submit', Message.ConfirmedGroupName(), { preventDefault: true })
						.children(
							model.naming !== null &&
								Input(h, {
									key: 'group-name-input',
									value: model.naming?.name ?? '',
									placeholder: intl.formatMessage(messages.groupName),
									onInput: (value) => Message.ChangedGroupName({ name: String(value ?? '') }),
								}),
						),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h, {})
							.on('click', Message.CancelledGroupName())
							.children(intl.formatMessage(commonMessages.cancelButton)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: (model.naming?.name.trim() ?? '') === '',
						})
							.on('click', Message.ConfirmedGroupName())
							.children(intl.formatMessage(messages.save)),
					),
				},
			}),
			ConfirmModal(h, {
				key: 'delete-instance',
				props: {
					open: model.removing !== null,
					title: intl.formatMessage(messages.deleteInstance),
					description: intl.formatMessage(messages.deleteInstanceDescription, {
						name: model.removing?.name ?? '',
					}),
					proceedLabel: intl.formatMessage(messages.deleteInstance),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDeleteInstance(),
					Hide: () => Message.CancelledDeleteInstance(),
					AfterHide: () => undefined,
				},
			}),
			model.installing !== null &&
				JoinShare(h, {
					key: `install:${model.installing.id}`,
					props: { source: { _tag: 'Joined', share: model.installing } },
					onEmit: { Closed: () => Message.ClosedInstall(), Joined: () => undefined },
				}),
			ConfirmModal(h, {
				key: 'give-up-share',
				props: {
					open: model.givingUp !== null,
					title: intl.formatMessage(giveUpLabel(model.givingUp)),
					description: intl.formatMessage(
						model.givingUp?.owned
							? messages.stopSharingDescription
							: messages.leaveShareDescription,
						{ name: model.givingUp?.name ?? '' },
					),
					proceedIcon: model.givingUp?.owned ? UnlinkIcon : LogOutIcon,
					proceedLabel: intl.formatMessage(giveUpLabel(model.givingUp)),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedGiveUp(),
					Hide: () => Message.CancelledGiveUp(),
					AfterHide: () => undefined,
				},
			}),
			ConfirmModal(h, {
				key: 'delete-group',
				props: {
					open: model.deleting !== null,
					title: intl.formatMessage(messages.deleteGroup),
					description: intl.formatMessage(messages.deleteGroupDescription, {
						name: model.deleting?.name ?? '',
					}),
					proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDeleteGroup(),
					Hide: () => Message.CancelledDeleteGroup(),
					AfterHide: () => undefined,
				},
			}),
		)
	},
})

const giveUpLabel = (share: AccessibleShare | null) =>
	share?.owned ? messages.stopSharing : messages.leaveShare

const isLibraryFilter = Schema.is(LibraryFilter)

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** The filters the library offers, from the values its entries have. */
const filterCategories = (
	intl: VIntl,
	entries: ReadonlyArray<ListedInstance>,
	filters: LibraryDisplay['filters'],
) => {
	const values = (filter: LibraryFilter) => filterValues(entries, filter)
	const options = (pairs: ReadonlyArray<readonly [string, string]>) =>
		pairs.map(([value, label]) => ({ value, label }))
	const shared = values('sharing').includes('shared')
	const installable =
		values('instanceType').includes('notInstalled') || filters.instanceType.includes('notInstalled')
	return [
		{
			key: 'instanceType',
			label: intl.formatMessage(messages.instanceType),
			options: options([
				['modpack', intl.formatMessage(messages.modpack)],
				['server', intl.formatMessage(messages.server)],
				['custom', intl.formatMessage(messages.custom)],
				...(installable
					? [['notInstalled', intl.formatMessage(messages.notInstalled)] as const]
					: []),
			]),
		},
		{
			key: 'gameVersion',
			label: intl.formatMessage(messages.gameVersion),
			options: values('gameVersion')
				.filter((version) => version !== '')
				.toSorted((a, b) => numeric(b, a))
				.map((version) => ({ value: version, label: version })),
		},
		{
			key: 'loader',
			label: intl.formatMessage(messages.loader),
			options: values('loader')
				.filter((loader) => loader !== '')
				.map((loader) => ({ value: loader, label: formatLoaderLabel(loader) }))
				.toSorted((a, b) => a.label.localeCompare(b.label)),
		},
		...(shared || filters.sharing.length > 0
			? [
					{
						key: 'sharing',
						label: intl.formatMessage(messages.sharing),
						options: options([
							['shared', intl.formatMessage(messages.shared)],
							['notShared', intl.formatMessage(messages.notShared)],
						]),
					},
				]
			: []),
		...(shared || filters.owner.length > 0
			? [
					{
						key: 'owner',
						label: intl.formatMessage(messages.owner),
						options: options([
							['me', intl.formatMessage(messages.ownerMe)],
							['others', intl.formatMessage(messages.ownerOthers)],
						]),
					},
				]
			: []),
	]
}

const toolbar = (
	h: Html.H<Message>,
	intl: VIntl,
	search: string,
	display: LibraryDisplay,
	entries: ReadonlyArray<ListedInstance>,
) =>
	h.div.class('flex flex-col gap-2').children(
		h.div.class('flex flex-wrap gap-2').children(
			Input(h, {
				key: 'search',
				value: search,
				icon: SearchIcon,
				type: 'text',
				placeholder: intl.formatMessage(messages.search),
				clearable: true,
				wrapperClass: 'min-w-[16rem] flex-1',
				onInput: (value) => Message.ChangedSearch({ search: String(value ?? '') }),
				onClear: Message.ChangedSearch({ search: '' }),
			}),
			Button(h, {})
				.on('click', Message.ClickedNewGroup())
				.children(SquarePlusIcon(h), intl.formatMessage(messages.newGroup)),
			Button(h, {})
				.on('click', Message.ClickedNewInstance())
				.children(PlusIcon(h), intl.formatMessage(messages.newInstance)),
		),
		h.div.class('flex flex-wrap items-center gap-2').children(
			h.div.class('contents').children(
				Combobox(h, {
					key: 'sort',
					prefix: ArrowUpDownIcon(h).class('size-5 text-primary'),
					label: intl.formatMessage(messages.sortBy),
					class: 'w-max',
					menuClass: 'min-w-40',
					maxHeight: 320,
					value: display.sortBy,
					options: LibrarySort.literals.map((sort) => ({
						value: sort,
						label: intl.formatMessage(sortLabels[sort]),
					})),
					onSelect: (sortBy) => Message.PickedSort({ sortBy }),
				}),
				Combobox(h, {
					key: 'group-by',
					prefix: LayoutGridIcon(h).class('size-5 text-primary'),
					label: intl.formatMessage(messages.groupBy),
					class: 'w-max',
					menuClass: 'min-w-40',
					value: display.groupBy,
					options: LibraryGroupBy.literals.map((groupBy) => ({
						value: groupBy,
						label: intl.formatMessage(groupByLabels[groupBy]),
					})),
					onSelect: (groupBy) => Message.PickedGroupBy({ groupBy }),
				}),
			),
			h.div.class('mx-2 h-6 w-px bg-surface-5'),
			DropdownFilterBar(h, {
				key: 'filters',
				props: {
					label: intl.formatMessage(messages.filterBy),
					addLabel: intl.formatMessage(messages.addFilter),
					clearLabel: intl.formatMessage(messages.clearFilters),
					categories: filterCategories(intl, entries, display.filters),
					value: display.filters,
				},
				onEmit: {
					Changed: ({ key, values }) =>
						isLibraryFilter(key) ? Message.ChangedFilter({ filter: key, values }) : undefined,
					ClearedAll: () => Message.ClearedFilters(),
					Toggled: () => undefined,
					Hovered: () => undefined,
				},
			}),
		),
	)

const isUserGroup = (id: string) => id !== UNGROUPED && id !== FAVORITES_GROUP_ID

type Handle = ReturnType<typeof IconButton<Message>>

/** The library's groups, the user's own between Favorites and the ungrouped instances. */
const groupList = (
	h: Html.H<Message>,
	intl: VIntl,
	groups: ReadonlyArray<LibraryGroup>,
	{
		sortable,
		section,
	}: {
		readonly sortable: boolean
		readonly section: (group: LibraryGroup, handle?: Handle) => ReturnType<typeof groupSection>
	},
) => {
	const movable = groups.filter((group) => isUserGroup(group.id))
	if (!sortable || movable.length < 2)
		return h.div.class('flex flex-col').children(groups.map((group) => section(group)))
	const nameOf = (id: string) => movable.find((group) => group.id === id)?.name ?? ''
	return h.div.class('flex flex-col').children(
		groups.filter((group) => group.id === FAVORITES_GROUP_ID).map((group) => section(group)),
		SortableList(h, {
			props: { items: movable.map(({ id }) => id) },
			onEmit: ({ from, to }) => Message.ReorderedGroups({ from, to }),
			view: (list) =>
				h.div.class('contents').children(
					list.list(h.div.class('flex flex-col')).children(
						movable.map((group) =>
							list
								.item({ element: h.div, id: group.id })
								.class(
									'rounded-xl data-[moving]:opacity-40 data-[drop-position=after]:shadow-[0_2px_0_0_var(--color-brand)] data-[drop-position=before]:shadow-[0_-2px_0_0_var(--color-brand)]',
								)
								.children(
									section(
										group,
										list
											.handle({
												element: IconButton(h, {
													label: intl.formatMessage(messages.moveGroup, { name: group.name }),
													type: 'quiet',
													size: 'sm',
												}),
												id: group.id,
											})
											.class('cursor-grab')
											.children(GripVerticalIcon(h)),
									),
								),
						),
					),
					list.status(h.div.class('sr-only')).children(
						list.announcement === undefined
							? ''
							: intl.formatMessage(
									list.announcement._tag === 'PickedUp'
										? messages.groupPickedUp
										: messages.groupMoved,
									{
										name: nameOf(list.announcement.id),
										position: list.announcement.position,
										count: list.announcement.count,
									},
								),
					),
				),
		}),
		groups.filter((group) => group.id === UNGROUPED).map((group) => section(group)),
	)
}

const groupSection = (
	h: Html.H<Message>,
	intl: VIntl,
	group: LibraryGroup,
	options: {
		readonly collapsed: boolean
		readonly showHeader: boolean
		/** A group the user made, which they can rename and delete. */
		readonly editable: boolean
		/** Moves the group, when the user can reorder their groups. */
		readonly handle?: Handle | undefined
		readonly running: Parameters<typeof isPlaying>[0]
		readonly compact: boolean
		/** The ids of the instances starting. */
		readonly starting: ReadonlyArray<string>
	},
) => {
	const typeLabel = instanceTypeLabels[group.name]
	const name =
		group.id === UNGROUPED
			? intl.formatMessage(messages.ungrouped)
			: typeLabel !== undefined
				? intl.formatMessage(typeLabel)
				: group.name === ''
					? // A server with nothing installed has no game version or loader.
						intl.formatMessage(messages.notSetUp)
					: group.name
	return h.div
		.key(group.id)
		.class('min-w-0 pb-3')
		.children(
			options.showHeader &&
				h.button
					.attrs({
						type: 'button',
						'aria-expanded': options.collapsed ? 'false' : 'true',
						'aria-label': intl.formatMessage(
							options.collapsed ? messages.expandGroup : messages.collapseGroup,
						),
					})
					.class(
						'group/header flex h-10 w-full cursor-pointer items-center gap-2 border-0 border-b border-solid border-b-surface-5 bg-transparent p-0 text-left',
					)
					.on('click', Message.ToggledGroup({ id: group.id }))
					.children(
						DropdownIcon(h).class(
							'size-5 shrink-0 text-secondary transition-transform group-hover/header:text-primary',
							!options.collapsed && 'rotate-180',
						),
						h.span
							.class('text-base font-semibold text-primary group-hover/header:text-contrast')
							.children(name),
						h.span
							.class(
								'rounded-full border border-solid border-surface-3 bg-surface-2 px-2 text-sm font-medium text-primary',
							)
							.children(String(group.entries.length)),
					),
			options.showHeader &&
				options.editable &&
				h.div.class('-mt-10 mb-0 flex h-10 justify-end gap-1').children(
					options.handle,
					Tooltip(h, {
						key: `rename:${group.id}`,
						text: intl.formatMessage(messages.renameGroup),
						trigger: IconButton(h, {
							label: intl.formatMessage(messages.renameGroup),
							type: 'quiet',
							size: 'sm',
						})
							.on('click', Message.ClickedRenameGroup({ id: group.id, name: group.name }))
							.children(EditIcon(h)),
					}),
					Tooltip(h, {
						key: `delete:${group.id}`,
						text: intl.formatMessage(messages.deleteGroup),
						trigger: IconButton(h, {
							label: intl.formatMessage(messages.deleteGroup),
							type: 'quiet',
							size: 'sm',
						})
							.on('click', Message.ClickedDeleteGroup({ id: group.id, name: group.name }))
							.children(TrashIcon(h)),
					}),
				),
			!options.collapsed &&
				h.div
					.class(
						'grid gap-3',
						options.showHeader ? 'mt-2.5' : 'mt-3.5',
						options.compact
							? 'grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]'
							: 'grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] xl:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]',
					)
					.children(
						group.entries.map((entry) => {
							switch (entry._tag) {
								case 'Local':
									return instanceCard(h, intl, entry.instance, {
										playing: isPlaying(options.running, entry.id),
										compact: options.compact,
										starting: options.starting.includes(entry.id),
									})
								case 'Server':
									return serverCard(h, intl, entry, options.compact)
								case 'Share':
									return shareCard(h, intl, entry.share, options.compact)
							}
						}),
					),
		)
}

/** An instance on this computer: the card opens it, and its button plays or stops it. */
const instanceCard = (
	h: Html.H<Message>,
	intl: VIntl,
	instance: Instance,
	{
		playing,
		compact,
		starting,
	}: {
		readonly playing: boolean
		readonly compact: boolean
		readonly starting: boolean
	},
) => {
	const installing = isInstalling(instance)
	const action = playing
		? Tooltip(h, {
				key: `stop:${instance.id}`,
				text: intl.formatMessage(messages.stop),
				trigger: IconButton(h, {
					label: intl.formatMessage(messages.stop),
					type: 'colored',
					color: 'red',
					size: compact ? 'md' : 'lg',
				})
					.on('click', Message.ClickedStop({ instanceId: instance.id }))
					.children(StopCircleIcon(h)),
			})
		: installing || instance.installStage !== 'installed'
			? undefined
			: Tooltip(h, {
					key: `play:${instance.id}`,
					text: intl.formatMessage(messages.play),
					trigger: IconButton(h, {
						label: intl.formatMessage(messages.play),
						type: 'colored',
						color: 'brand',
						size: compact ? 'md' : 'lg',
						disabled: starting,
					})
						.class(
							'origin-bottom scale-75 opacity-0 transition-opacity group-hover/card:scale-100 group-hover/card:opacity-100 group-focus-within/card:scale-100 group-focus-within/card:opacity-100',
						)
						.on('click', Message.ClickedPlay({ instanceId: instance.id }))
						.children(PlayIcon(h).class('translate-x-px')),
				})
	return LibraryCard(h, {
		key: instance.id,
		name: instance.name,
		about: loaderLabel(instance),
		compact,
		link: {
			href: AppRoute.InstanceContent.href({ params: { id: instance.id } }),
			label: intl.formatMessage(messages.openWithName, { name: instance.name }),
		},
		menu: {
			label: intl.formatMessage(messages.moreActions, { name: instance.name }),
			items: [
				{
					icon: EyeOffIcon,
					label: intl.formatMessage(messages.hideFromLibrary),
					onClick: Message.ClickedHide({ instanceId: instance.id }),
				},
				{
					icon: TrashIcon,
					label: intl.formatMessage(messages.deleteInstance),
					danger: true,
					onClick: Message.ClickedDeleteInstance({ id: instance.id, name: instance.name }),
				},
			],
		},
		picture: h.div.class('contents').children(
			InstanceIcon(h, {
				key: `icon:${instance.id}`,
				props: {
					instanceId: instance.id,
					name: '',
					iconPath: instance.iconPath,
					size: '100%',
					class: compact ? '!rounded-lg' : '!rounded-2xl',
				},
			}),
			instance.sharedInstance !== null &&
				h.span
					.attrs({
						role: 'img',
						'aria-label':
							instance.sharedInstance.role !== 'owner' &&
							instance.sharedInstance.serverManagerName !== null
								? intl.formatMessage(messages.sharedBy, {
										name: instance.sharedInstance.serverManagerName,
									})
								: intl.formatMessage(messages.sharedByYou),
					})
					.class(
						'absolute z-[2] flex items-center justify-center rounded-full bg-white/70 text-surface-1',
						compact ? 'left-0 top-0 size-4' : 'left-1.5 top-1.5 size-6',
					)
					.children(UsersIcon(h).class(compact ? 'size-2.5' : 'size-4', '[stroke-width:2.5]')),
			installing &&
				h.div
					.class('pointer-events-none absolute inset-0 flex items-center justify-center')
					.attr('title', intl.formatMessage(messages.installing))
					.children(h.div.class('absolute inset-0 bg-surface-1 opacity-30')),
		),
		action,
	})
}

/** A server on one of the account's Cores: the card opens its page. Dimmed while its Core is off. */
const serverCard = (
	h: Html.H<Message>,
	intl: VIntl,
	{ server, coreName, online }: ServerOnCore,
	compact: boolean,
) =>
	LibraryCard(h, {
		key: server.serverId,
		name: server.name,
		about: online
			? [runs(server) ?? intl.formatMessage(messages.notSetUp), coreName].join(' · ')
			: intl.formatMessage(messages.coreOffline, { name: coreName }),
		compact,
		link: {
			href: AppRoute.ServerManageOverview.href({ params: { id: server.serverId } }),
			label: intl.formatMessage(messages.openWithName, { name: server.name }),
		},
		picture: h.div
			.class('flex size-full items-center justify-center bg-button-bg', !online && 'opacity-50')
			.children(ServerIcon(h).class(compact ? 'size-6' : 'size-1/2', 'text-secondary')),
	})

/** A share this computer does not have: its button installs it, and its menu gives it up. */
const shareCard = (h: Html.H<Message>, intl: VIntl, share: AccessibleShare, compact: boolean) =>
	LibraryCard(h, {
		key: share.id,
		name: share.name,
		about: loaderLabel(share),
		compact,
		menu: {
			label: intl.formatMessage(messages.moreActions, { name: share.name }),
			items: [
				{
					icon: share.owned ? UnlinkIcon : LogOutIcon,
					label: intl.formatMessage(giveUpLabel(share)),
					danger: true,
					onClick: Message.ClickedGiveUp({ share }),
				},
			],
		},
		picture: h.div
			.class('size-full overflow-hidden opacity-50', compact ? 'rounded-lg' : 'rounded-2xl')
			.children(
				drawnIcon(h, share.iconConfig, '') ??
					Avatar(h, {
						key: `icon:${share.id}`,
						props: {
							src: share.icon,
							alt: '',
							size: '100%',
							tintBy: share.id,
							padTransparentCorners: true,
							class: compact ? '!rounded-lg' : '!rounded-2xl',
						},
					}),
			),
		action: Tooltip(h, {
			key: `install:${share.id}`,
			text: intl.formatMessage(messages.install),
			trigger: IconButton(h, {
				label: intl.formatMessage(messages.installWithName, { name: share.name }),
				type: 'colored',
				color: 'brand',
				size: compact ? 'md' : 'lg',
			})
				.on('click', Message.ClickedInstall({ share }))
				.children(DownloadIcon(h)),
		}),
	})

/** Before the first instance: make one, or bring them over from another launcher. */
const welcome = (h: Html.H<Message>, intl: VIntl) =>
	h.div
		.class('flex min-h-full flex-col px-6 pt-16 pb-6')
		.children(
			h.div
				.class('relative flex grow items-center justify-center')
				.children(
					h.div
						.class('relative isolate flex flex-col items-center gap-6')
						.children(
							h.div
								.class(
									'welcome-dots pointer-events-none absolute -top-52 left-1/2 -z-10 h-[29.875rem] w-[min(25.9375rem,80vw)] -translate-x-1/2 rounded-2xl',
								)
								.attr('aria-hidden', 'true'),
							h.div
								.class('flex flex-col items-center gap-2')
								.children(
									h.h1
										.class('m-0 text-2xl leading-8 font-semibold text-contrast')
										.children(intl.formatMessage(messages.welcomeTitle)),
									h.p
										.class('m-0 text-center text-base leading-6 text-primary')
										.children(intl.formatMessage(messages.welcomeDescription)),
								),
							Button(h, { type: 'colored', color: 'brand', size: 'lg' })
								.on('click', Message.ClickedNewInstance())
								.children(PlusIcon(h), intl.formatMessage(messages.createInstance)),
						),
				),
			h.div
				.class(
					'flex h-max flex-col items-center justify-end gap-4 text-sm leading-5 text-secondary',
				)
				.children(
					h.span.class('whitespace-nowrap').children(intl.formatMessage(messages.importPrompt)),
					Button(h, { size: 'lg' })
						.on('click', Message.ClickedImport())
						.class('!font-medium')
						.children(ImportIcon(h), intl.formatMessage(messages.importFromLauncher)),
				),
		)

export const Library = LibraryNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LocalInstances.layer,
			Processes.layer,
			Launching.layer,
			HiddenInstances.layer,
			AccessibleShares.layer,
			AccountCores.layer,
			CoreServers.layer,
			GiveUpShare.layer,
			SetInstanceHidden.layer,
			SetInstanceGroupOrder.layer,
			ClientSettings.layer,
			InstanceGroups.layer,
			CreateInstanceGroup.layer,
			RenameInstanceGroup.layer,
			DeleteInstanceGroup.layer,
			RemoveInstance.layer,
			PlayInstance.layer,
			StopInstance.layer,
			KeptLibraryDisplay.layer,
			SaveLibraryDisplay.layer,
		),
	),
)
