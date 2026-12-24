import './Library.css'

import {
	instanceList,
	type ListedInstance,
	serversOnCores,
} from '@amberite/client-runtime/instanceList'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { WatchOnboarding } from '@amberite/client-runtime/queries/desktop'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { ClientSettings } from '@amberite/client-runtime/queries/settings/ClientSettings'
import { AccessibleShare, AccessibleShares } from '@amberite/client-runtime/queries/sharing'
import { Workflows } from '@amberite/client-runtime/queries/workflows'
import { CoreServers } from '@amberite/client-runtime/servers'
import type { Instance } from '@amberite/contracts/engine'
import type { Onboarding } from '@amberite/contracts/host'
import {
	FAVORITES_GROUP_ID,
	type InstanceGroups as Groups,
	type MinecraftAccountRequired,
} from '@amberite/contracts/playing'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import ImportIcon from '@modrinth/assets/icons/import.svg?view'
import LibraryIcon from '@modrinth/assets/icons/library.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { SettingsTab } from '../../settings/message.ts'
import { InstallShare, JoinShare } from '../../sharing/components/JoinShare.ts'
import { shareFailedNotification } from '../../sharing/share-errors.ts'
import {
	type ActionFailed,
	ChangeInstanceIcon,
	CreateInstanceGroup,
	CreateShortcut,
	DeleteInstanceGroup,
	GiveUpShare,
	PlayInstance,
	RemoveInstance,
	RenameInstanceGroup,
	RepairInstance,
	SetGroupMemberships,
	SetInstanceGroupOrder,
	SetInstanceHidden,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { isPlaying } from '../instance.ts'
import { KeptLibraryView, SaveLibraryView } from '../keptLibraryView.ts'
import {
	defaultLibraryView,
	followHoldings,
	type GroupMembership,
	holdingsOf,
	installsAfter,
	isNarrowed,
	isSearching,
	keepListed,
	type LibraryDisplay,
	libraryGroups,
	LibraryHoldings,
	LibrarySelection,
	LibraryView,
	moveCards,
	noSelection,
	reorderGroups,
	setMembers,
	ShareInstall,
	tabEntries,
	tabFilters,
	togglePick,
	UNGROUPED,
	visibleEntries,
} from '../library.ts'
import {
	HideFromHome,
	jumpItems,
	JumpServer,
	RecentWorlds,
	type RecentWithIcon,
	RefreshJumpServers,
} from '../jumpIn.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { GameVersions } from '../versions.ts'
import { CopyText } from '../../CopyText.ts'
import { giveUpLabel, messages } from '../libraryText.ts'
import { DuplicateInstanceModal } from './DuplicateInstanceModal.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'
import { GroupEditor, LibraryGroupEditor, selectGroupName } from './LibraryGroupEditor.ts'
import { JumpIn } from './JumpIn.ts'
import { LibraryGroups, newOptions } from './LibraryGroups.ts'
import { GROUP_PICKS_MENU, LibrarySelectionBar } from './LibrarySelectionBar.ts'
import { LibraryToolbar, newInstanceButton } from './LibraryToolbar.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const Message = LibraryMessage
type Message = LibraryMessage

export const LibraryEvents = UiSchema.TaggedEnum({
	RequestedNewInstance: {},
	RequestedImport: {},
	/** An instance's settings asked for the App settings, on the tab its section follows. */
	RequestedAppSettings: { tab: SettingsTab },
})

/** The menu a right click on the page opens. */
const PAGE_MENU = 'page'

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed) => Message.FailedAction({ reason: error.reason }),
})

const played = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed | MinecraftAccountRequired) =>
		error._tag === 'MinecraftAccountRequired'
			? Message.NeededMinecraftAccount()
			: Message.FailedPlay({ reason: error.reason }),
})

type Result<A> = AsyncResult.AsyncResult<A, unknown>

/** What the library's queries hold, as far as the lists below read them. */
interface Loaded {
	readonly view: Result<LibraryView>
	readonly instances: Result<ReadonlyArray<Instance>>
	readonly hidden: Result<ReadonlyArray<string>>
	readonly groups: Result<Groups>
	readonly shares: Result<ReadonlyArray<AccessibleShare>>
	readonly cores: Result<typeof AccountCores.success.Type>
	readonly servers: Parameters<typeof serversOnCores>[1]
}

const heldOr = <A>(result: Result<A>, otherwise: A) =>
	Option.getOrElse(AsyncResult.value(result), () => otherwise)

/** None while signed out. */
const coresOf = (cores: Loaded['cores']) => heldOr(cores, null) ?? []

const noGroups: Groups = { groups: [], memberships: {} }

/** The library as changed on this visit, else as it was kept. */
const viewOf = (model: { readonly view: LibraryView | null }, { view }: Pick<Loaded, 'view'>) =>
	model.view ?? heldOr(view, defaultLibraryView)

/** Everything the library can show, on both tabs. */
const entriesOf = (queries: Loaded): ReadonlyArray<ListedInstance> =>
	AsyncResult.isSuccess(queries.instances)
		? visibleEntries(
				instanceList({
					local: queries.instances.value,
					servers: serversOnCores(coresOf(queries.cores), queries.servers),
					shares: heldOr(queries.shares, []),
				}),
				new Set(heldOr(queries.hidden, [])),
			)
		: []

/** The groups the open tab shows, with the cards its search and filters leave. */
const groupsOf = ({
	model,
	queries,
}: {
	readonly model: { readonly view: LibraryView | null }
	readonly queries: Loaded
}) => libraryGroups(entriesOf(queries), viewOf(model, queries), heldOr(queries.groups, noGroups))

/** The picks that `groups` show. Bulk actions leave the others alone. */
const shownSelection = (
	selection: LibrarySelection,
	groups: ReturnType<typeof libraryGroups>,
): LibrarySelection =>
	keepListed(
		selection,
		groups.flatMap(({ entries }) => entries),
	)

/** Whether this computer, the backend and every Core answered, so what is missing is missing. */
const isSettled = ({ instances, shares, cores, servers }: Loaded) =>
	AsyncResult.isSuccess(instances) &&
	[shares, cores, ...servers.map(({ result }) => result)].every(({ _tag }) => _tag !== 'Initial')

/** Whether the welcome screen shows: nothing is here yet, and nothing ever was. */
const welcomes = (queries: Loaded & { readonly onboarding: Result<Onboarding> }) =>
	isSettled(queries) &&
	AsyncResult.isSuccess(queries.onboarding) &&
	!queries.onboarding.value.createdInstance &&
	entriesOf(queries).length === 0

const showsJumpIn = (settings: Result<typeof ClientSettings.success.Type>) =>
	AsyncResult.isSuccess(settings) && settings.value.showJumpIn

/** What Jump in offers: nothing while it is off or still loading. */
const jumpItemsOf = (
	queries: Loaded & {
		readonly recent: Result<ReadonlyArray<RecentWithIcon>>
		readonly settings: Result<typeof ClientSettings.success.Type>
	},
) =>
	showsJumpIn(queries.settings) && AsyncResult.isSuccess(queries.recent)
		? jumpItems(queries.recent.value, instancesOf(entriesOf(queries)))
		: []

/** The holdings, once nothing still loading could change where the library opens. */
const knownHoldings = (queries: Loaded) => {
	const holdings = holdingsOf(entriesOf(queries))
	return AsyncResult.isInitial(queries.view) || (holdings !== 'installed' && !isSettled(queries))
		? null
		: holdings
}

/** The user's own groups, in order. */
const ownGroups = (groups: Loaded['groups']) =>
	heldOr(groups, noGroups).groups.filter(({ id }) => id !== FAVORITES_GROUP_ID)

/** The instances of this computer that show, the only ones that can be in a group. */
const instancesOf = (entries: ReadonlyArray<ListedInstance>) =>
	entries.flatMap((entry) => (entry._tag === 'Local' ? [entry.instance] : []))

/** The view once a new group is first, with the ungrouped instances still after the same groups. */
const withNewGroup = (view: LibraryView) => {
	const { ungroupedAt } = view.displays[view.tab]
	return ungroupedAt === undefined ? view : changeDisplay(view, { ungroupedAt: ungroupedAt + 1 })
}

const deleteGroup = ({ groups }: Pick<Loaded, 'groups'>, id: string) => {
	const index = ownGroups(groups).findIndex((group) => group.id === id)
	return DeleteInstanceGroup.make({ id }).pipe(
		Command.match({
			onSuccess: () => Message.DeletedGroup({ index }),
			onFailure: ({ reason }) => Message.FailedAction({ reason }),
		}),
	)
}

/** Moves instances between groups, and says when they are there. Without changes there is no move. */
const place = (updates: ReadonlyArray<GroupMembership>, placed: () => Message) =>
	updates.length === 0
		? []
		: [
				SetGroupMemberships.make({ updates }).pipe(
					Command.match({
						onSuccess: placed,
						onFailure: ({ reason }) => Message.FailedAction({ reason }),
					}),
				),
			]

const isShare = (entry: ListedInstance) => entry._tag === 'Share'

const changeDisplay = (view: LibraryView, change: Partial<LibraryDisplay>): LibraryView => ({
	...view,
	displays: { ...view.displays, [view.tab]: { ...view.displays[view.tab], ...change } },
})

const Model = Schema.Struct({
	/** The library as changed on this visit; null shows the kept one. */
	view: Schema.NullOr(LibraryView),
	/** Where the entries were, to open Cloud or Installed when that changes. */
	holdings: Schema.NullOr(LibraryHoldings),
	selection: LibrarySelection,
	/** Shift is held, followed only while a selection or a menu needs it. */
	shift: Schema.Boolean,
	/** The world each instance was started into from Jump in, by instance id, until the game ends. */
	startedWorlds: Schema.Record(
		Schema.String,
		Schema.Struct({ key: Schema.String, seen: Schema.Boolean }),
	),
	/** How many of Jump in's cards fit beside each other. */
	jumpColumns: Schema.Number,
	/** The open right-click menu, and the one open inside it. */
	menu: Schema.NullOr(Schema.String),
	submenu: Schema.NullOr(Schema.String),
	/** The shares left to ask about, the first in the dialog, out of `queued`. */
	queue: Schema.Array(AccessibleShare),
	queued: Schema.Number,
	installs: Schema.Array(ShareInstall),
	minecraftRequired: Schema.Boolean,
	groupEditor: Schema.NullOr(GroupEditor),
	/** The instance whose settings show. Each opening has its `run`, so it starts from the instance. */
	settings: Schema.NullOr(
		Schema.Struct({ instanceId: Schema.String, open: Schema.Boolean, run: Schema.Number }),
	),
	/** The instance whose icon is being drawn. */
	duplicating: Schema.NullOr(
		Schema.Struct({ instanceId: Schema.String, open: Schema.Boolean, run: Schema.Number }),
	),
	iconEditor: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, open: Schema.Boolean })),
	/** The group whose name is being typed over. */
	renaming: Schema.NullOr(Schema.String),
	deletingGroup: Schema.NullOr(Schema.String),
	deleting: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
	givingUp: Schema.Array(AccessibleShare),
})

const atRest = {
	selection: noSelection,
	shift: false,
	menu: null,
	submenu: null,
	queue: [],
	queued: 0,
	minecraftRequired: false,
	groupEditor: null,
	settings: null,
	duplicating: null,
	iconEditor: null,
	renaming: null,
	deletingGroup: null,
	deleting: [],
	givingUp: [],
} satisfies Partial<typeof Model.Type>

/**
 * Every instance of the account as cards, searched, sorted and grouped, in two tabs: this
 * computer's and the Cores' servers, and the shares to install. A card opens its instance or
 * server, or installs its share.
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
		friends: { query: WatchFriends, args: () => ({}) },
		runs: { query: Workflows, args: () => ({ where: { _tag: 'Local' as const } }) },
		onboarding: { query: WatchOnboarding, args: () => ({}) },
		recentIcons: {
			query: RecentIcons,
			args: ({ model }) => (model.iconEditor === null ? undefined : {}),
		},
		view: { query: KeptLibraryView, args: () => ({}) },
		recent: {
			query: RecentWorlds,
			args: ({ queries }) => (showsJumpIn(queries.settings) ? {} : undefined),
		},
		gameVersions: {
			query: GameVersions,
			args: ({ queries }) => (heldOr(queries.recent, []).length === 0 ? undefined : {}),
		},
		jumpServers: {
			queryMany: JumpServer,
			args: ({ queries }) =>
				heldOr(queries.recent, []).flatMap(({ instanceId, world }) =>
					world.kind._tag === 'Server' ? [{ instanceId, address: world.kind.address }] : [],
				),
		},
	},
	// Going back shows the library at rest, not a dialog or a selection from before.
	restore: (model) => ({
		...model,
		...atRest,
		// Leaving stops watching an install, so one that ended meanwhile must not stay pending.
		installs: model.installs.flatMap((install) =>
			install.instanceId === null ? [] : [{ ...install, seen: true }],
		),
	}),
}).make({
	init: ($) =>
		$.set({
			view: null,
			holdings: null,
			installs: [],
			startedWorlds: {},
			jumpColumns: 1,
			...atRest,
		}),
	update: {
		ChangedHoldings: ($, { holdings }) => {
			const view = viewOf($.model, $.queries)
			const tab = followHoldings(view.tab, $.model.holdings, holdings)
			if (tab === view.tab) return $.evolve({ holdings })
			const next = { ...view, tab }
			return $.evolve({ holdings, view: next, selection: noSelection }).run(
				SaveLibraryView.make({ view: next }),
			)
		},
		PickedTab: ($, { tab }) => {
			const view = { ...viewOf($.model, $.queries), tab }
			return $.evolve({ view, selection: noSelection }).run(SaveLibraryView.make({ view }))
		},
		ChangedSearch: ($, { search }) => {
			const view = { ...viewOf($.model, $.queries), search }
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		PickedSort: ($, { sort }) => {
			const view = changeDisplay(viewOf($.model, $.queries), { sort })
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		PickedGroupBy: ($, { groupBy }) => {
			const view = changeDisplay(viewOf($.model, $.queries), { groupBy })
			return $.evolve({ view, selection: noSelection }).run(SaveLibraryView.make({ view }))
		},
		ChangedFilter: ($, { filter, values }) => {
			const shown = viewOf($.model, $.queries)
			const view = { ...shown, filters: { ...shown.filters, [filter]: values } }
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		ToggledGroup: ($, { id }) => {
			const shown = viewOf($.model, $.queries)
			// A search opens every group, and leaves the folded ones as they were.
			if (isSearching(shown)) return $.model
			const { collapsed } = shown.displays[shown.tab]
			const view = changeDisplay(shown, {
				collapsed: collapsed.includes(id)
					? collapsed.filter((other) => other !== id)
					: [...collapsed, id],
			})
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		MovedGroup: ($, { shown }) => {
			const before = viewOf($.model, $.queries)
			const ids = ownGroups($.queries.groups).map(({ id }) => id)
			const { own, ungroupedAt } = reorderGroups(
				ids,
				before.displays[before.tab].ungroupedAt,
				shown,
			)
			const view = changeDisplay(before, { ungroupedAt })
			const placed = $.evolve({ view }).run(SaveLibraryView.make({ view }))
			return own.every((id, index) => id === ids[index])
				? placed
				: placed.run(SetInstanceGroupOrder.make({ ids: own }).pipe(finished))
		},
		ToggledMenu: ($, { id, open }) =>
			open
				? $.evolve({ menu: id, submenu: null, shift: false })
				: $.model.menu === id
					? $.evolve({ menu: null, submenu: null })
					: $.model,
		ToggledSubmenu: ($, { id, open }) =>
			open
				? $.evolve({ submenu: id })
				: $.model.submenu === id
					? $.evolve({ submenu: null })
					: $.model,
		ToggledPick: ($, { pick, range }) => {
			const entries = entriesOf($.queries)
			const cards = groupsOf($).flatMap((group) =>
				group.entries
					.filter((entry) => entry._tag !== 'Server')
					.map(({ id }) => ({ groupId: group.id, id })),
			)
			return $.evolve({
				shift: range,
				selection: togglePick(keepListed($.model.selection, entries), cards, pick, range),
			})
		},
		ClearedSelection: ($) => $.evolve({ selection: noSelection }),
		HeldShift: ($, { held }) => (held === $.model.shift ? $.model : $.evolve({ shift: held })),
		ClickedPlay: ($, { instanceId }) => {
			const { [instanceId]: _, ...startedWorlds } = $.model.startedWorlds
			return $.evolve({ startedWorlds }).run(
				PlayInstance.make({ instanceId, quickPlay: { _tag: 'None' } }).pipe(played),
			)
		},
		ClickedPlayWorld: ($, { recent: { instanceId, world } }) =>
			$.evolve({
				startedWorlds: { ...$.model.startedWorlds, [instanceId]: { key: world.key, seen: false } },
			}).run(
				PlayInstance.make({
					instanceId,
					quickPlay:
						world.kind._tag === 'Singleplayer'
							? { _tag: 'World', world: world.kind.path }
							: { _tag: 'Server', address: world.kind.address },
				}).pipe(played),
			),
		HidFromHome: ($, { recent }) => $.run(HideFromHome.make({ recent }).pipe(finished)),
		OpenedWorldFolder: ($, { instanceId, world }) =>
			$.run(UseInstanceFolder.make({ instanceId, use: 'open', world }).pipe(finished)),
		CopiedAddress: ($, { address }) => $.run(CopyText.make({ text: address }).pipe(Command.asNoop)),
		RefreshedJumpServers: ($) => $.run(RefreshJumpServers.make({}).pipe(Command.asNoop)),
		MeasuredJumpIn: ($, { columns }) => $.evolve({ jumpColumns: columns }),
		ResizedJumpIn: ($, { count }) => {
			const before = viewOf($.model, $.queries)
			// Showing them all keeps doing so when there are more.
			const jumpCount = count >= jumpItemsOf($.queries).length ? undefined : count
			if (jumpCount === before.jumpCount) return $.model
			const view = { ...before, jumpCount }
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		ClickedStop: ($, { instanceId }) => $.run(StopInstance.make({ instanceId }).pipe(finished)),
		UsedFolder: ($, { instanceId, use }) =>
			$.run(UseInstanceFolder.make({ instanceId, use }).pipe(finished)),
		ClickedDuplicate: ($, { instanceId }) =>
			$.evolve({
				duplicating: { instanceId, open: true, run: ($.model.duplicating?.run ?? 0) + 1 },
				settings: $.model.settings && { ...$.model.settings, open: false },
			}),
		ClosedDuplicate: ($) =>
			$.evolve({ duplicating: $.model.duplicating && { ...$.model.duplicating, open: false } }),
		ClickedCreateShortcut: ($, { instance }) =>
			$.run(
				CreateShortcut.make({ instanceId: instance.id, instanceName: instance.name }).pipe(
					Command.match({
						onSuccess: (path) => Message.CreatedShortcut({ path }),
						onFailure: ({ reason }) => Message.FailedShortcut({ reason }),
					}),
				),
			),
		CreatedShortcut: ($, { path }) =>
			path === null
				? $.model
				: $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.shortcutCreated),
								type: 'success',
							},
						}),
					),
		FailedShortcut: ($, { reason }) =>
			$.send(
				Notifications,
				failure($.reads.intl, reason, $.reads.intl.formatMessage(messages.shortcutFailed)),
			),
		ClickedHide: ($, { instanceId }) =>
			$.run(SetInstanceHidden.make({ instanceId, hidden: true }).pipe(finished)),
		ClickedIcon: ($, { instanceId, change }) =>
			$.run(ChangeInstanceIcon.make({ instanceId, change }).pipe(finished)),
		ClickedEditIcon: ($, { instanceId }) => $.evolve({ iconEditor: { instanceId, open: true } }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.model.iconEditor === null
				? $.model
				: $.run(
						SaveEditedIcon.make({
							instanceId: $.model.iconEditor.instanceId,
							config,
							symbolAsset,
						}).pipe(
							Command.match({
								onSuccess: () => Message.ClosedIconEditor(),
								onFailure: ({ reason }) => Message.FailedAction({ reason }),
							}),
						),
					),
		ClosedIconEditor: ($) =>
			$.evolve({ iconEditor: $.model.iconEditor && { ...$.model.iconEditor, open: false } }),
		ClickedSettings: ($, { instanceId }) =>
			$.evolve({
				settings: { instanceId, open: true, run: ($.model.settings?.run ?? 0) + 1 },
			}),
		ClosedSettings: ($) =>
			$.evolve({ settings: $.model.settings && { ...$.model.settings, open: false } }),
		OpenedAppSettings: ($, { tab }) =>
			$.evolve({ settings: $.model.settings && { ...$.model.settings, open: false } }).emit(
				LibraryEvents.RequestedAppSettings({ tab }),
			),
		ClickedRepair: ($, { instanceId }) => $.run(RepairInstance.make({ instanceId }).pipe(finished)),
		SetGroups: ($, { instanceId, groupIds }) =>
			$.run(SetGroupMemberships.make({ updates: [{ instanceId, groupIds }] }).pipe(finished)),
		MovedCards: ($, { cards, to, copy }) => {
			const { memberships } = heldOr($.queries.groups, noGroups)
			return $.run(...place(moveCards(memberships, cards, to, copy), Message.PlacedCards))
		},
		AddedToGroup: ($, { instanceIds, to }) => {
			const { memberships } = heldOr($.queries.groups, noGroups)
			const placing = place(
				setMembers(memberships, instanceIds, instanceIds, to),
				Message.PlacedCards,
			)
			return placing.length === 0 ? $.evolve({ selection: noSelection }) : $.run(...placing)
		},
		PlacedCards: ($) => $.evolve({ selection: noSelection }),
		ClickedDelete: ($, { instances }) =>
			$.evolve({
				deleting: instances,
				settings: $.model.settings && { ...$.model.settings, open: false },
			}),
		CancelledDelete: ($) => $.evolve({ deleting: [] }),
		ConfirmedDelete: ($) =>
			$.evolve({ deleting: [] }).run(
				...$.model.deleting.map(({ id }) => RemoveInstance.make({ instanceId: id }).pipe(finished)),
			),
		ClickedNewInstance: ($) => $.emit(LibraryEvents.RequestedNewInstance()),
		ClickedImport: ($) => $.emit(LibraryEvents.RequestedImport()),
		ClickedNewGroup: ($, { instanceIds }) =>
			$.evolve({
				groupEditor: {
					open: true,
					groupId: null,
					name: nextGroupName($.reads.intl, ownGroups($.queries.groups)),
					search: '',
					members: instanceIds,
				},
			}),
		ClickedGroupMembers: ($, { id }) => {
			const { memberships } = heldOr($.queries.groups, noGroups)
			const members = instancesOf(entriesOf($.queries))
				.map((instance) => instance.id)
				.filter((instanceId) => {
					const groupIds = memberships[instanceId] ?? []
					return id === UNGROUPED ? groupIds.length === 0 : groupIds.includes(id)
				})
			return $.evolve({ groupEditor: { open: true, groupId: id, name: '', search: '', members } })
		},
		ClickedGroupName: ($) => $.run(selectGroupName),
		ChangedGroupName: ($, { name }) =>
			$.evolve({ groupEditor: $.model.groupEditor && { ...$.model.groupEditor, name } }),
		SearchedMembers: ($, { search }) =>
			$.evolve({ groupEditor: $.model.groupEditor && { ...$.model.groupEditor, search } }),
		ToggledMember: ($, { instanceId }) => {
			const editor = $.model.groupEditor
			if (editor === null) return $.model
			const members = editor.members.includes(instanceId)
				? editor.members.filter((id) => id !== instanceId)
				: [...editor.members, instanceId]
			return $.evolve({ groupEditor: { ...editor, members } })
		},
		SavedGroupEditor: ($) => {
			const editor = $.model.groupEditor
			if (editor?.open !== true) return $.model
			const { memberships } = heldOr($.queries.groups, noGroups)
			const { groupId, members } = editor
			if (groupId !== null) {
				const ids = instancesOf(entriesOf($.queries)).map(({ id }) => id)
				const saving = place(
					setMembers(memberships, ids, members, groupId),
					Message.FinishedGroupEditor,
				)
				return saving.length === 0
					? $.evolve({ groupEditor: { ...editor, open: false } })
					: $.run(...saving)
			}
			const name = editor.name.trim()
			if (name === '') return $.model
			return $.run(
				CreateInstanceGroup.make({
					name,
					members: members.map((instanceId) => ({
						instanceId,
						groupIds: memberships[instanceId] ?? [],
					})),
				}).pipe(
					Command.match({
						onSuccess: () => Message.FinishedGroupEditor(),
						onFailure: ({ reason }) => Message.FailedAction({ reason }),
					}),
				),
			)
		},
		FinishedGroupEditor: ($) => {
			const editor = $.model.groupEditor
			const done = $.evolve({
				selection: noSelection,
				groupEditor: editor && { ...editor, open: false },
			})
			if (editor?.groupId !== null) return done
			// A new group shows once the library groups by them, which only Installed does.
			const view = changeDisplay(
				withNewGroup({ ...viewOf($.model, $.queries), tab: 'installed' }),
				{ groupBy: 'group' },
			)
			return done.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		ClosedGroupEditor: ($) =>
			$.evolve({ groupEditor: $.model.groupEditor && { ...$.model.groupEditor, open: false } }),
		HidGroupEditor: ($) =>
			$.model.groupEditor?.open === true ? $.model : $.evolve({ groupEditor: null }),
		ClickedGroupPicks: ($) => {
			const { memberships } = heldOr($.queries.groups, noGroups)
			const { picks } = shownSelection($.model.selection, groupsOf($))
			return $.run(
				CreateInstanceGroup.make({
					name: nextGroupName($.reads.intl, ownGroups($.queries.groups)),
					members: [...new Set(picks.map(({ id }) => id))].map((instanceId) => ({
						instanceId,
						groupIds: memberships[instanceId] ?? [],
					})),
				}).pipe(
					Command.match({
						onSuccess: (id) => Message.GroupedPicks({ id }),
						onFailure: ({ reason }) => Message.FailedAction({ reason }),
					}),
				),
			)
		},
		GroupedPicks: ($, { id }) => {
			const view = withNewGroup(viewOf($.model, $.queries))
			return $.evolve({ view, selection: noSelection, renaming: id }).run(
				SaveLibraryView.make({ view }),
			)
		},
		ClickedUngroupPicks: ($) => {
			const { memberships } = heldOr($.queries.groups, noGroups)
			const { picks } = shownSelection($.model.selection, groupsOf($))
			const moved = picks.filter(({ id, groupId }) => memberships[id]?.includes(groupId))
			return $.evolve({
				selection: {
					picks: $.model.selection.picks.filter((pick) => !moved.includes(pick)),
					anchor: null,
				},
			}).run(...place(moveCards(memberships, picks, UNGROUPED), Message.FinishedAction))
		},
		ClickedRename: ($, { id }) => $.evolve({ renaming: id }),
		// The header starts the renaming itself, and only its end takes the group back out.
		ChangedRenaming: ($, { renaming }) => (renaming ? $.model : $.evolve({ renaming: null })),
		RenamedGroup: ($, { id, name }) => $.run(RenameInstanceGroup.make({ id, name }).pipe(finished)),
		RefusedGroupName: ($, { name }) => {
			const { intl } = $.reads
			return $.send(
				Notifications,
				failure(
					intl,
					intl.formatMessage(name === '' ? messages.groupNameEmpty : messages.groupNameReserved),
					intl.formatMessage(messages.renameGroupFailed),
				),
			)
		},
		ClickedDeleteGroup: ($, { id, ask }) =>
			ask ? $.evolve({ deletingGroup: id }) : $.run(deleteGroup($.queries, id)),
		CancelledDeleteGroup: ($) => $.evolve({ deletingGroup: null }),
		ConfirmedDeleteGroup: ($) =>
			$.model.deletingGroup === null
				? $.model
				: $.evolve({ deletingGroup: null }).run(deleteGroup($.queries, $.model.deletingGroup)),
		DeletedGroup: ($, { index }) => {
			const before = viewOf($.model, $.queries)
			const { ungroupedAt } = before.displays[before.tab]
			if (ungroupedAt === undefined || index >= ungroupedAt) return $.model
			const view = changeDisplay(before, { ungroupedAt: ungroupedAt - 1 })
			return $.evolve({ view }).run(SaveLibraryView.make({ view }))
		},
		ClickedInstall: ($, { shares }) => {
			const pending = pendingIds($.model)
			const queue = shares.filter(({ id }) => !pending.has(id))
			return $.evolve({ queue, queued: queue.length })
		},
		AcceptedInstall: ($, { preview, sandbox }) => {
			const [share, ...queue] = $.model.queue
			if (share === undefined) return $.model
			const shareId = share.id
			return $.evolve({
				queue,
				installs: [...$.model.installs, { shareId, instanceId: null, seen: false }],
			}).run(
				InstallShare.make({ source: { _tag: 'Joined', share }, preview, sandbox }).pipe(
					Command.match({
						onSuccess: (instanceId) => Message.StartedInstall({ shareId, instanceId }),
						onFailure: (failed) => Message.FailedInstall({ shareId, failed }),
					}),
				),
			)
		},
		SkippedInstall: ($) => $.evolve({ queue: $.model.queue.slice(1) }),
		ClosedInstall: ($) => $.evolve({ queue: [] }),
		StartedInstall: ($, { shareId, instanceId }) =>
			$.evolve({
				installs: installsAfter(
					$.model.installs.map((install) =>
						install.shareId === shareId ? { ...install, instanceId } : install,
					),
					heldOr($.queries.runs, []),
				),
			}),
		FailedInstall: ($, { shareId, failed }) =>
			$.evolve({
				installs: $.model.installs.filter((install) => install.shareId !== shareId),
			}).send(Notifications, shareFailedNotification($.reads.intl, failed)),
		ChangedRuns: ($) =>
			$.evolve({ installs: installsAfter($.model.installs, heldOr($.queries.runs, [])) }),
		ChangedProcesses: ($) => {
			const processes = heldOr($.queries.processes, [])
			return $.evolve({
				startedWorlds: Object.fromEntries(
					Object.entries($.model.startedWorlds).flatMap(([id, started]) => {
						const running = isPlaying(processes, id)
						return !running && started.seen ? [] : [[id, { ...started, seen: running }] as const]
					}),
				),
			})
		},
		ClickedGiveUp: ($, { shares }) => $.evolve({ givingUp: shares }),
		CancelledGiveUp: ($) => $.evolve({ givingUp: [] }),
		ConfirmedGiveUp: ($) =>
			$.evolve({ givingUp: [] }).run(
				...$.model.givingUp.map(({ id, owned }) =>
					GiveUpShare.make({ sharedInstanceId: id, owned }).pipe(finished),
				),
			),
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedPlay: ($, { reason }) =>
			$.send(
				Notifications,
				failure($.reads.intl, reason, $.reads.intl.formatMessage(messages.couldNotStart)),
			),
		FailedAction: ($, { reason }) => $.send(Notifications, failure($.reads.intl, reason)),
		FinishedAction: ($) => $.model,
	},
	subscriptions: ({ model, queries }) => {
		const holdings = knownHoldings(queries)
		const selecting = model.selection.picks.length > 0
		const followsShift = selecting || model.menu !== null
		return [
			holdings !== null &&
				Subscription.make('holdings', holdings, () =>
					Stream.make(Message.ChangedHoldings({ holdings })),
				),
			model.installs.length > 0 &&
				Subscription.make(
					'runs',
					heldOr(queries.runs, []).map((run) => `${run.instanceId}:${run.status._tag}`),
					() => Stream.make(Message.ChangedRuns()),
				),
			Object.keys(model.startedWorlds).length > 0 &&
				Subscription.make(
					'processes',
					heldOr(queries.processes, []).map(({ instanceId }) => instanceId),
					() => Stream.make(Message.ChangedProcesses()),
				),
			(welcomes(queries) || followsShift) &&
				HtmlSubscription.onDocument(
					'keydown',
					({ key, defaultPrevented, modal, repeat, editable, ctrl, alt, meta }) => {
						if (followsShift && key === 'Shift') return Message.HeldShift({ held: true })
						if (defaultPrevented || modal) return undefined
						if (selecting && key === 'Escape') return Message.ClearedSelection()
						return welcomes(queries) &&
							key.toLowerCase() === 'n' &&
							!(repeat || editable || ctrl || alt || meta)
							? Message.ClickedNewInstance()
							: undefined
					},
				),
			followsShift &&
				HtmlSubscription.onDocument('keyup', ({ key }) =>
					key === 'Shift' ? Message.HeldShift({ held: false }) : undefined,
				),
			followsShift && HtmlSubscription.onWindow('blur', () => Message.HeldShift({ held: false })),
		]
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const { queries } = h
		const all = entriesOf(queries)
		const settled = isSettled(queries)
		const view = viewOf(model, queries)
		const { groupBy, collapsed } = view.displays[view.tab]
		const entries = tabEntries(all, view.tab)
		const narrowed = isNarrowed(view.search, tabFilters(view.filters, view.tab))
		const userGroups = heldOr(queries.groups, noGroups)
		const own = ownGroups(queries.groups)
		const { onboarding } = queries
		if (welcomes(queries)) return welcome(h, intl)
		// The onboarding says whether an empty library is the welcome screen.
		const empty = settled && entries.length === 0 && !AsyncResult.isInitial(onboarding)
		const loaded = AsyncResult.isSuccess(queries.instances) && !AsyncResult.isInitial(queries.view)
		const pending = pendingIds(model)
		const groups = libraryGroups(all, view, userGroups)
		const selection = shownSelection(model.selection, groups)
		const picked = new Set(selection.picks.map(({ id }) => id))
		const pickedShares = all
			.filter(isShare)
			.flatMap(({ id, share }) => (picked.has(id) ? [share] : []))
		const instances = instancesOf(all)
		const state = {
			intl,
			compact:
				AsyncResult.isSuccess(queries.settings) && queries.settings.value.compactInstanceCards,
			running: heldOr(queries.processes, []),
			starting: heldOr(queries.launching, []),
			pending,
			selection,
			shift: model.shift,
			menu: model.menu,
			submenu: model.submenu,
			groups: own,
			repairing: h.isRunning(RepairInstance),
			memberships: userGroups.memberships,
			people: heldOr(queries.friends, null)?.friends ?? [],
		}
		const jumps = jumpItemsOf(queries)
		const reviewed = model.queue[0]
		const instanceOf = (id: string | undefined) => instances.find((instance) => instance.id === id)
		const configured = instanceOf(model.settings?.instanceId)
		const duplicated = instanceOf(model.duplicating?.instanceId)
		const drawn = instanceOf(model.iconEditor?.instanceId)
		return h.div.children(
			ActionMenu(h, {
				key: 'page-menu',
				label: t(messages.libraryActions),
				open: model.menu === PAGE_MENU,
				onOpenChange: (open) => Message.ToggledMenu({ id: PAGE_MENU, open }),
				options: newOptions(intl),
				align: 'start',
				view: ({ context }) =>
					context(h.div.attr('tabindex', '-1'))
						.class('flex min-h-[500px] flex-col gap-3 p-6 pb-22 outline-none')
						.children(
							jumps.length > 0 &&
								h.section.class('mb-3').children(
									JumpIn(
										h,
										{
											...state,
											gameVersions: heldOr(queries.gameVersions, []).map(({ version }) => version),
											serverOf: (instanceId, address) =>
												heldOr(
													queries.jumpServers.find(
														({ args }) =>
															args.instanceId === instanceId && args.address === address,
													)?.result ?? AsyncResult.initial(),
													undefined,
												),
											startedWorlds: model.startedWorlds,
											columns: model.jumpColumns,
											kept: view.jumpCount,
										},
										jumps,
									),
								),
							h.h2.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.library)),
							loaded &&
								h.div.class('flex flex-col gap-4').children(
									LibraryToolbar(h, {
										intl,
										view,
										entries,
										emptyInstalled: empty && view.tab === 'installed',
										picked: instances.flatMap(({ id }) => (picked.has(id) ? [id] : [])),
									})
										// Its own right click, so its search field keeps Paste.
										.on('contextmenu', () => undefined),
									empty
										? emptyTab(h, intl, view.tab)
										: narrowed && groups.length === 0
											? h.p
													.class('m-0 text-base text-primary')
													.children(t(messages.noSearchResults))
											: LibraryGroups(h, state, groups, {
													byGroup: groupBy === 'group',
													searching: isSearching(view),
													headers: groupBy !== 'none',
													collapsed,
													renaming: model.renaming,
												}),
								),
						),
			}),
			picked.size > 0 &&
				!hasDialog(model) &&
				LibrarySelectionBar(h, {
					intl,
					count: selection.picks.length,
					instances: instances.filter(({ id }) => picked.has(id)),
					shares: pickedShares,
					installable: pickedShares.filter(({ id }) => !pending.has(id)),
					groupable: groupBy === 'group',
					grouped: selection.picks.some(({ id, groupId }) =>
						userGroups.memberships[id]?.includes(groupId),
					),
					groups: own,
					menuOpen: model.menu === GROUP_PICKS_MENU,
					busy: h.isRunning(RemoveInstance)
						? 'deleting'
						: h.isRunning(GiveUpShare)
							? 'givingUp'
							: h.isRunning(CreateInstanceGroup)
								? 'grouping'
								: null,
				}),
			reviewed !== undefined &&
				JoinShare(h, {
					key: 'install',
					props: {
						source: { _tag: 'Joined', share: reviewed },
						review: { current: model.queued - model.queue.length + 1, total: model.queued },
					},
					onEmit: {
						Accepted: (accepted) => Message.AcceptedInstall(accepted),
						Skipped: () => Message.SkippedInstall(),
						Closed: () => Message.ClosedInstall(),
					},
				}),
			MinecraftRequiredModal(h, {
				key: 'minecraft-required',
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			LibraryGroupEditor(h, {
				intl,
				editor: model.groupEditor,
				instances,
				groups: userGroups,
				saving: h.isRunning(CreateInstanceGroup) || h.isRunning(SetGroupMemberships),
			}),
			configured !== undefined &&
				InstanceSettingsModal(h, {
					key: `settings:${model.settings?.run}`,
					props: { open: model.settings?.open === true, instance: configured },
					onEmit: {
						Closed: () => Message.ClosedSettings(),
						Duplicate: () => Message.ClickedDuplicate({ instanceId: configured.id }),
						Delete: () => Message.ClickedDelete({ instances: [configured] }),
						OpenAppSettings: ({ tab }) => Message.OpenedAppSettings({ tab }),
					},
				}),
			duplicated !== undefined &&
				DuplicateInstanceModal(h, {
					key: `duplicate:${model.duplicating?.run}`,
					props: { open: model.duplicating?.open === true, instance: duplicated },
					onEmit: { Closed: () => Message.ClosedDuplicate() },
				}),
			drawn !== undefined &&
				IconEditorModal(h, {
					key: `icon-editor:${drawn.id}`,
					props: {
						open: model.iconEditor?.open === true,
						config: drawn.iconConfig,
						recents: heldOr(queries.recentIcons, []),
						saving: h.isRunning(SaveEditedIcon),
					},
					onEmit: {
						Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
						Hide: () => Message.ClosedIconEditor(),
					},
				}),
			ConfirmModal(h, {
				key: 'delete-instance',
				props: {
					open: model.deleting.length > 0,
					title: deleteTitle(intl, model.deleting.length),
					description: deleteDescription(intl, model.deleting),
					proceedLabel: deleteTitle(intl, model.deleting.length),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDelete(),
					Hide: () => Message.CancelledDelete(),
					AfterHide: () => undefined,
				},
			}),
			giveUpModal(h, intl, model.givingUp),
			ConfirmModal(h, {
				key: 'delete-group',
				props: {
					open: model.deletingGroup !== null,
					title: t(groupingMessages.deleteGroup),
					description: t(messages.deleteGroupDescription),
					proceedLabel: t(groupingMessages.deleteGroup),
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

/** The shares on their way in: waiting for an answer in the dialog, or for their instance. */
const pendingIds = ({ queue, installs }: Pick<typeof Model.Type, 'queue' | 'installs'>) =>
	new Set([...queue.map(({ id }) => id), ...installs.map(({ shareId }) => shareId)])

const hasDialog = (model: typeof Model.Type) =>
	model.queue.length > 0 ||
	model.deleting.length > 0 ||
	model.givingUp.length > 0 ||
	model.deletingGroup !== null ||
	model.groupEditor?.open === true ||
	model.settings?.open === true ||
	model.iconEditor?.open === true ||
	model.duplicating?.open === true ||
	model.minecraftRequired

const failure = (
	intl: VIntl,
	reason: string,
	title = intl.formatMessage(commonMessages.errorNotificationTitle),
) => NotificationChange.Added({ notification: { title, text: reason, type: 'error' } })

/** "Group 3", counting on from the groups there are. */
const nextGroupName = (intl: VIntl, groups: ReadonlyArray<{ readonly name: string }>) => {
	const taken = new Set(groups.map(({ name }) => name.trim().toLowerCase()))
	const nameOf = (number: number) => intl.formatMessage(groupingMessages.defaultName, { number })
	let number = groups.length + 1
	while (taken.has(nameOf(number).toLowerCase())) number++
	return nameOf(number)
}

const namesOf = (named: ReadonlyArray<{ readonly name: string }>) =>
	named.map(({ name }) => name).join(', ')

const deleteTitle = (intl: VIntl, count: number) =>
	count > 1
		? intl.formatMessage(messages.deleteInstances, { count })
		: intl.formatMessage(messages.deleteInstance)

const deleteDescription = (intl: VIntl, instances: ReadonlyArray<{ readonly name: string }>) =>
	instances.length > 1
		? intl.formatMessage(messages.deleteInstancesDescription, { names: namesOf(instances) })
		: intl.formatMessage(messages.deleteInstanceDescription, { name: namesOf(instances) })

/** What giving up each share does, first for the ones the user owns. */
const giveUpDescription = (intl: VIntl, shares: ReadonlyArray<AccessibleShare>) => {
	const about = (owned: boolean) => {
		const some = shares.filter((share) => share.owned === owned)
		return some.length === 0
			? []
			: [
					intl.formatMessage(
						owned ? messages.stopSharingDescription : messages.leaveShareDescription,
						{ names: namesOf(some), count: some.length },
					),
				]
	}
	return [...about(true), ...about(false)].join(' ')
}

/** Asks before leaving shares, or before the owner stops sharing them. */
const giveUpModal = (h: Html.H<Message>, intl: VIntl, shares: ReadonlyArray<AccessibleShare>) => {
	const t = intl.formatMessage
	const values = { count: shares.length }
	const stops = shares.some(({ owned }) => owned)
	return NewModal(h, {
		key: 'give-up-share',
		props: {
			open: shares.length > 0,
			header: t(giveUpLabel(shares), values),
			fade: 'warning',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.CancelledGiveUp(), AfterHide: () => undefined },
		slots: {
			body: Admonition(h, {
				type: 'warning',
				header: t(stops ? messages.stoppingSharing : messages.leavingShare, values),
				body: giveUpDescription(intl, shares),
			}).class('shadow-none'),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.CancelledGiveUp())
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
				Button(h, { type: 'colored', color: 'orange' })
					.on('click', Message.ConfirmedGiveUp())
					.children(
						(stops ? UnlinkIcon : LogOutIcon)(h).attr('aria-hidden', 'true'),
						t(giveUpLabel(shares), values),
					),
			),
		},
	})
}

/** A tab with nothing on it, whatever the search and the filters say. */
const emptyTab = (h: Html.H<Message>, intl: VIntl, tab: LibraryView['tab']) =>
	tab === 'cloud'
		? EmptyState(h, {
				icon: UserPlusIcon,
				heading: intl.formatMessage(messages.emptyCloudHeading),
				description: intl.formatMessage(messages.emptyCloudDescription),
			})
		: EmptyState(h, {
				icon: LibraryIcon,
				heading: intl.formatMessage(messages.emptyHeading),
				description: intl.formatMessage(messages.emptyDescription),
				actions: [newInstanceButton(h, intl)],
			})

/** Before the first instance: make one, or bring them over from another launcher. */
const welcome = (h: Html.H<Message>, intl: VIntl) =>
	h.div.class('flex min-h-full flex-col px-6 pt-16 pb-6').children(
		h.div.class('relative flex grow items-center justify-center').children(
			h.div.class('relative isolate flex flex-col items-center gap-6').children(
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
				h.div.class('flex w-72 flex-col items-center gap-4').children(
					Button(h, { type: 'colored', color: 'brand', size: 'lg' })
						.on('click', Message.ClickedNewInstance())
						.children(PlusIcon(h), intl.formatMessage(messages.createInstance)),
					h.span.class('flex items-center gap-1 text-sm leading-5 text-secondary').children(
						IntlFormatted(h, {
							intl,
							messageId: messages.quickCreateHint,
							tags: {
								shortcut: (children) =>
									h.kbd
										.class(
											'inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-solid border-surface-5 bg-surface-4 px-1 text-xs font-normal leading-4 text-primary',
										)
										.children(children),
							},
						}),
					),
				),
			),
		),
		h.div
			.class('flex h-max flex-col items-center justify-end gap-4 text-sm leading-5 text-secondary')
			.children(
				h.span.class('whitespace-nowrap').children(intl.formatMessage(messages.importPrompt)),
				Button(h, { size: 'lg' })
					.on('click', Message.ClickedImport())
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
			ClientSettings.layer,
			InstanceGroups.layer,
			WatchFriends.layer,
			Workflows.layer,
			WatchOnboarding.layer,
			KeptLibraryView.layer,
			SaveLibraryView.layer,
			InstallShare.layer,
			GiveUpShare.layer,
			PlayInstance.layer,
			StopInstance.layer,
			UseInstanceFolder.layer,
			CreateShortcut.layer,
			SetInstanceHidden.layer,
			SetGroupMemberships.layer,
			ChangeInstanceIcon.layer,
			RepairInstance.layer,
			RecentIcons.layer,
			SaveEditedIcon.layer,
			SetInstanceGroupOrder.layer,
			CreateInstanceGroup.layer,
			RenameInstanceGroup.layer,
			DeleteInstanceGroup.layer,
			RemoveInstance.layer,
			RecentWorlds.layer,
			GameVersions.layer,
			JumpServer.layer,
			HideFromHome.layer,
			RefreshJumpServers.layer,
			CopyText.layer,
		),
	),
)
