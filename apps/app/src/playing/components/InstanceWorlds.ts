import { serversOnCores, type ServerOnCore } from '@amberite/client-runtime/instanceList'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { GetProjectV3 } from '@amberite/client-runtime/queries/modrinth'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { CoreServers } from '@amberite/client-runtime/servers'
import { DesyncServerMode, type Instance, WorldKind } from '@amberite/contracts/engine'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { ToolbarTabs } from '@amberite/ui/components/base/ToolbarTabs'
import type { ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import ServerPlusIcon from '@modrinth/assets/icons/server-plus.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CopyText } from '../../CopyText.ts'
import { AppRoute } from '../../routes.ts'
import { SetServerPower } from '../../servers/components/ServerHeader.ts'
import { isUp, joinAddress, playAddress } from '../../servers/servers.ts'
import { coresOf, serversOf } from '../../sharing/linked-servers.ts'
import {
	ActionFailed,
	CreateShortcut,
	JoinServerProject,
	playedProjectOf,
	PlayInstance,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { isListed, isPlaying } from '../instance.ts'
import {
	AddServer,
	DesyncServer,
	EditServer,
	EditWorld,
	InstanceWorldList,
	InstanceWorldListLive,
	KeepProjectServer,
	RefreshInstanceWorlds,
	RemoveWorld,
} from '../instanceWorldList.ts'
import { JumpServer, type JumpServerState, RefreshJumpServer } from '../jumpIn.ts'
import { GameVersions } from '../versions.ts'
import {
	addressToShare,
	byLastPlayed,
	isSaved,
	isServer,
	nameMatches,
	oncePerAddress,
	quickPlayInto,
	sameServerKey,
	type SavedWorld,
	type ServerWorld,
	worldId,
	worldName,
	type WorldWithIcon,
} from '../worlds.ts'
import { CreateServerFromInstanceView } from './CreateServerFromInstance.ts'
import { LaunchErrorModal } from './LaunchErrorModal.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'
import { NoServers, NoWorlds } from './NoServers.ts'
import { managedByProject, worldCard, type WorldLink } from './WorldCard.ts'
import { WorldDialog, WorldDialogs } from './WorldDialogs.ts'
import { stopOf } from '../stop.ts'

const messages = defineMessages({
	tabs: { id: 'app.instance.worlds.tabs-label', defaultMessage: 'World types' },
	searchServers: {
		id: 'app.instance.worlds.search-servers-label',
		defaultMessage: 'Search servers',
	},
	searchWorlds: { id: 'app.instance.worlds.search-worlds-label', defaultMessage: 'Search worlds' },
	searchServersPlaceholder: {
		id: 'app.instance.worlds.search-servers-placeholder',
		defaultMessage: 'Search {count, number} servers...',
	},
	searchWorldsPlaceholder: {
		id: 'app.instance.worlds.search-worlds-placeholder',
		defaultMessage: 'Search {count, number} worlds...',
	},
	vanilla: { id: 'app.instance.worlds.filter-vanilla', defaultMessage: 'Vanilla' },
	modded: { id: 'app.instance.worlds.filter-modded', defaultMessage: 'Modded' },
	online: { id: 'app.instance.worlds.filter-online', defaultMessage: 'Online' },
	offline: { id: 'app.instance.worlds.filter-offline', defaultMessage: 'Offline' },
	refreshing: { id: 'label.refreshing', defaultMessage: 'Refreshing...' },
	moreWays: { id: 'app.instance.worlds.more-ways', defaultMessage: 'More ways to add a server' },
	addByAddress: { id: 'app.instance.worlds.add-by-address', defaultMessage: 'Add by address' },
	createServer: { id: 'app.instance.worlds.create-server', defaultMessage: 'Create server' },
	browseServers: { id: 'app.instance.worlds.browse-servers', defaultMessage: 'Browse servers' },
	linkedUpdating: {
		id: 'app.instance.worlds.linked.updating',
		defaultMessage: 'Updating from this instance',
	},
	linkedPending: {
		id: 'app.instance.worlds.linked.pending',
		defaultMessage: 'Update applies when the server stops',
	},
	linkedFailed: { id: 'app.instance.worlds.linked.failed', defaultMessage: 'Update failed' },
	coreOffline: { id: 'app.instance.worlds.linked.core-offline', defaultMessage: 'Core offline' },
	startServer: { id: 'instance.worlds.start-server', defaultMessage: 'Start server' },
	stopServer: { id: 'instance.worlds.stop-server', defaultMessage: 'Stop server' },
	serverSettings: { id: 'instance.worlds.server-settings', defaultMessage: 'Server settings' },
	backups: { id: 'instance.worlds.server-backups', defaultMessage: 'Backups' },
	howToJoin: { id: 'instance.worlds.how-to-join', defaultMessage: 'How friends join' },
	copyAddress: { id: 'instance.worlds.copy_address', defaultMessage: 'Copy address' },
	desync: { id: 'instance.worlds.desync_server', defaultMessage: 'Desync' },
	worldInUse: { id: 'instance.worlds.world_in_use', defaultMessage: 'World is in use' },
	createShortcut: { id: 'instance.worlds.create_shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: { id: 'instance.worlds.shortcut-created', defaultMessage: 'Shortcut created' },
	shortcutFailed: {
		id: 'instance.worlds.shortcut-failed',
		defaultMessage: 'Failed to create shortcut',
	},
})

const Tab = Schema.Literals(['servers', 'worlds'])
type Tab = typeof Tab.Type

const Filter = Schema.Literals(['vanilla', 'modded', 'online', 'offline'])
type Filter = typeof Filter.Type
const isFilter = Schema.is(Filter)

/** What Play starts: the row's key, and where its game goes. */
const Target = Schema.Struct({ key: Schema.String, world: WorldKind })

const Message = UiSchema.TaggedEnum({
	PickedTab: { tab: Tab },
	ChangedSearch: { search: Schema.String },
	ChangedFilters: { filters: Schema.Array(Schema.String) },
	ClickedRefresh: {},
	RefreshedServer: { address: Schema.String },
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	ClickedPlay: { target: Target },
	ClickedStop: { force: Schema.Boolean },
	Played: {},
	FailedPlay: { failure: ActionFailed },
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	ClosedFailure: {},
	ChangedPlaying: { playing: Schema.Boolean },
	FoundProjectServer: {},
	CopiedAddress: { address: Schema.String },
	OpenedFolder: { world: Schema.String },
	ClickedShortcut: { name: Schema.String, world: WorldKind },
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	FailedShortcut: { reason: Schema.String },
	ClickedServerPower: {
		coreId: Schema.String,
		serverId: Schema.String,
		action: Schema.Literals(['start', 'stop']),
	},
	ClickedCreateServer: {},
	ClosedCreateServer: {},
	OpenedDialog: { dialog: WorldDialog },
	EditedDialog: { dialog: WorldDialog },
	ClosedDialog: {},
	SubmittedDialog: { play: Schema.Boolean },
	AddedServer: { index: Schema.Number, address: Schema.String, play: Schema.Boolean },
	ConfirmedRemove: { onlyHere: Schema.Boolean },
	ConfirmedDesync: { mode: DesyncServerMode },
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
type Message = typeof Message.Type

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed) => Message.FailedAction({ reason: error.reason }),
})
const played = Command.match({
	onSuccess: () => Message.Played(),
	onFailure: (error: ActionFailed | MinecraftAccountRequired) =>
		error._tag === 'MinecraftAccountRequired'
			? Message.NeededMinecraftAccount()
			: Message.FailedPlay({ failure: error }),
})

type Result<A> = AsyncResult.AsyncResult<A, unknown>
const heldOr = <A, B = A>(result: Result<A>, otherwise: B) =>
	Option.getOrElse(AsyncResult.value(result), () => otherwise)

interface ProjectServer {
	readonly id: string
	readonly name: string
	readonly address: string
}

const projectServerOf = (project: Result<typeof GetProjectV3.success.Type>) => {
	const found = heldOr(project, null)
	const address = found?.minecraftJavaServer?.address
	return found === null || !address ? null : { id: found.id, name: found.name, address }
}

interface ServerRow {
	readonly world: ServerWorld<WorldWithIcon>
	readonly managed: boolean
	readonly linked: ServerOnCore | undefined
}

/** The Core's server as the list's rows are. It is in no list of the instance's. */
const linkedWorld = (
	{ server }: ServerOnCore,
	address: string,
	own: WorldWithIcon | undefined,
): ServerWorld<WorldWithIcon> => ({
	key: `linked:${server.serverId}`,
	name: server.name,
	lastPlayed: own?.lastPlayed ?? null,
	icon: null,
	iconUrl: null,
	displayStatus: 'normal',
	kind: {
		_tag: 'Server',
		index: 0,
		serverId: null,
		source: 'localDesynced',
		address,
		packStatus: 'enabled',
		projectId: null,
		contentKind: null,
	},
})

/**
 * The instance's servers, once per address: the Cores' servers that follow it, then its own list.
 * Its project's own server is `managed`, so it can't be changed.
 */
export const serverRows = (
	worlds: ReadonlyArray<WorldWithIcon>,
	linked: ReadonlyArray<ServerOnCore>,
	project: ProjectServer | null,
): ReadonlyArray<ServerRow> => {
	const own = worlds.filter(isServer)
	const at = (...addresses: ReadonlyArray<string>) => {
		const keys = new Set(addresses.map(sameServerKey))
		return (server: ServerWorld) => keys.has(sameServerKey(server.kind.address))
	}
	// The instance's own entry can be the one it was given to join from another computer.
	const entriesOf = ({ server }: ServerOnCore) =>
		at(...[playAddress(server), joinAddress(server)].filter((address) => address !== null))
	const isProjects = project === null ? () => false : at(project.address)
	const linkedRows = linked.flatMap((each) => {
		const address = playAddress(each.server)
		return address === null
			? []
			: [
					{
						world: linkedWorld(
							each,
							address,
							own.filter(entriesOf(each)).toSorted(byLastPlayed)[0],
						),
						managed: false,
						linked: each,
					},
				]
	})
	const taken = linked.map(entriesOf)
	return [
		...linkedRows,
		...oncePerAddress(
			own.filter((server) => !taken.some((isTaken) => isTaken(server))),
			(server) => isProjects(server) && server.name === project?.name,
		).map((world) => ({ world, managed: isProjects(world), linked: undefined })),
	].toSorted((a, b) => byLastPlayed(a.world, b.world))
}

const isModded = ({ world }: ServerRow) => world.kind.contentKind === 'modpack'

/** The Worlds tab: the instance's servers and singleplayer worlds, each played directly. */
export const InstanceWorldsNoDeps = Html.component({
	name: 'InstanceWorlds',
	props: Schema.Struct({
		instanceId: Schema.String,
		/** The world a card on Home led to, marked for a moment. */
		highlight: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		/** Null until the user picks one. */
		tab: Schema.NullOr(Tab),
		search: Schema.String,
		filters: Schema.Array(Filter),
		menu: Schema.NullOr(Schema.String),
		creatingServer: Schema.Boolean,
		dialog: Schema.NullOr(WorldDialog),
		dialogOpen: Schema.Boolean,
		/** The world started from here, and whether its game has been seen running. */
		started: Schema.NullOr(Schema.Struct({ key: Schema.String, seen: Schema.Boolean })),
		minecraftRequired: Schema.Boolean,
		failure: Schema.NullOr(ActionFailed),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		worlds: { query: InstanceWorldList, args: ({ props }) => ({ instanceId: props.instanceId }) },
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		gameVersions: { query: GameVersions, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
		project: {
			query: GetProjectV3,
			args: ({ props, queries }) => {
				const id = playedProjectOf(
					heldOr(queries.instances, []).find(({ id }) => id === props.instanceId)?.link,
				)
				return id === null ? undefined : { id }
			},
		},
		pings: {
			queryMany: JumpServer,
			args: ({ props, queries }) => {
				const addresses = [
					...heldOr<ReadonlyArray<WorldWithIcon>>(queries.worlds, [])
						.filter(isServer)
						.map(({ kind }) => kind.address),
					...linkedTo(props.instanceId, queries).flatMap(({ server }) => playAddress(server) ?? []),
				]
				return [...new Set(addresses)].map((address) => ({ instanceId: props.instanceId, address }))
			},
		},
	},
}).make({
	init: () => ({
		tab: null,
		search: '',
		filters: [],
		menu: null,
		creatingServer: false,
		dialog: null,
		dialogOpen: false,
		started: null,
		minecraftRequired: false,
		failure: null,
	}),
	update: {
		PickedTab: ($, { tab }) => $.evolve({ tab, search: '' }),
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		ChangedFilters: ($, { filters }) => $.evolve({ filters: filters.filter(isFilter) }),
		ClickedRefresh: ($) =>
			$.run(RefreshInstanceWorlds.make({ instanceId: $.props.instanceId }).pipe(Command.asNoop)),
		RefreshedServer: ($, { address }) =>
			$.run(
				RefreshJumpServer.make({ instanceId: $.props.instanceId, address }).pipe(Command.asNoop),
			),
		ToggledMenu: ($, { id, open }) =>
			$.evolve({ menu: open ? id : $.model.menu === id ? null : $.model.menu }),
		ClickedPlay: ($, { target: { key, world } }) =>
			$.evolve({ started: { key, seen: false } }).run(
				start($.props.instanceId, world, projectServerOf($.queries.project)),
			),
		ClickedStop: ($, { force }) =>
			$.run(StopInstance.make({ instanceId: $.props.instanceId, force }).pipe(finished)),
		Played: ($) => $.model,
		FailedPlay: ($, { failure }) => $.evolve({ started: null, failure: () => failure }),
		NeededMinecraftAccount: ($) => $.evolve({ started: null, minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		ClosedFailure: ($) => $.evolve({ failure: () => null }),
		ChangedPlaying: ($, { playing }) => {
			const { started } = $.model
			if (started === null) return $.model
			if (playing) return $.evolve({ started: { ...started, seen: true } })
			return started.seen ? $.evolve({ started: null }) : $.model
		},
		FoundProjectServer: ($) => {
			const server = projectServerOf($.queries.project)
			return server === null
				? $.model
				: $.run(
						KeepProjectServer.make({ instanceId: $.props.instanceId, ...server }).pipe(
							Command.asNoop,
						),
					)
		},
		CopiedAddress: ($, { address }) =>
			$.run(
				CopyText.make({
					text: addressToShare(
						address,
						serversOnCores(coresOf($.queries.cores), $.queries.servers),
					),
				}).pipe(Command.asNoop),
			),
		OpenedFolder: ($, { world }) =>
			$.run(
				UseInstanceFolder.make({ instanceId: $.props.instanceId, use: 'open', world }).pipe(
					finished,
				),
			),
		ClickedShortcut: ($, { name, world }) =>
			$.run(
				CreateShortcut.make({
					instanceId: $.props.instanceId,
					name,
					quickPlay: quickPlayInto(world),
				}).pipe(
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
			$.send(Notifications, failure(reason, $.reads.intl.formatMessage(messages.shortcutFailed))),
		ClickedServerPower: ($, server) =>
			$.run(
				SetServerPower.make({
					coreId: server.coreId,
					serverId: server.serverId,
					action: server.action,
				}).pipe(
					Command.map((answer) =>
						answer._tag === 'FailedPower'
							? Message.FailedAction({ reason: answer.message })
							: Message.FinishedAction(),
					),
				),
			),
		ClickedCreateServer: ($) => $.evolve({ creatingServer: true }),
		ClosedCreateServer: ($) => $.evolve({ creatingServer: false }),
		OpenedDialog: ($, { dialog }) => $.evolve({ dialog: () => dialog, dialogOpen: true }),
		EditedDialog: ($, { dialog }) => $.evolve({ dialog: () => dialog }),
		ClosedDialog: ($) => $.evolve({ dialogOpen: false }),
		SubmittedDialog: ($, { play }) => {
			const { dialog } = $.model
			const { instanceId } = $.props
			const closed = $.evolve({ dialogOpen: false })
			if (dialog?._tag === 'AddServer') {
				const { name, address, packStatus } = dialog
				return closed.run(
					AddServer.make({ instanceId, name: name || address, address, packStatus }).pipe(
						Command.match({
							onSuccess: (index) => Message.AddedServer({ index, address, play }),
							onFailure: ({ reason }) => Message.FailedAction({ reason }),
						}),
					),
				)
			}
			if (dialog?._tag === 'EditServer') {
				const { index, name, address, packStatus } = dialog
				return closed.run(
					EditServer.make({
						instanceId,
						index,
						name: name || address,
						address,
						packStatus,
						displayStatus: changedStatus(dialog),
					}).pipe(finished),
				)
			}
			if (dialog?._tag === 'EditWorld') {
				const { world, name, resetIcon } = dialog
				return closed.run(
					EditWorld.make({
						instanceId,
						world,
						name,
						resetIcon,
						displayStatus: changedStatus(dialog),
					}).pipe(finished),
				)
			}
			return closed
		},
		AddedServer: ($, { index, address, play }) =>
			play
				? $.evolve({ started: { key: `server:${index}`, seen: false } }).run(
						PlayInstance.make({
							instanceId: $.props.instanceId,
							quickPlay: { _tag: 'Server', address },
						}).pipe(played),
					)
				: $.model,
		ConfirmedRemove: ($, { onlyHere }) => {
			const { dialog } = $.model
			const closed = $.evolve({ dialogOpen: false })
			return dialog?._tag === 'Remove'
				? closed.run(
						RemoveWorld.make({
							instanceId: $.props.instanceId,
							world: dialog.world,
							onlyHere,
						}).pipe(finished),
					)
				: closed
		},
		ConfirmedDesync: ($, { mode }) => {
			const { dialog } = $.model
			const closed = $.evolve({ dialogOpen: false })
			return dialog?._tag === 'Desync'
				? closed.run(
						DesyncServer.make({
							instanceId: $.props.instanceId,
							serverId: dialog.serverId,
							mode,
						}).pipe(finished),
					)
				: closed
		},
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				failure(reason, $.reads.intl.formatMessage(commonMessages.errorNotificationTitle)),
			),
		FinishedAction: ($) => $.model,
	},
	subscriptions: ({ props, model, queries }) => {
		const server = projectServerOf(queries.project)
		return [
			server !== null &&
				Subscription.make('project-server', [server.name, server.address], () =>
					Stream.make(Message.FoundProjectServer()),
				),
			model.started !== null &&
				Subscription.make(
					'playing',
					isPlaying(heldOr(queries.processes, []), props.instanceId),
					(playing) => Stream.make(Message.ChangedPlaying({ playing })),
				),
		].filter((subscription) => subscription !== false)
	},
	view: (h, model) => {
		const { queries, props } = h
		const { intl } = h.reads
		const { instanceId } = props
		const instance = heldOr(queries.instances, []).find(({ id }) => id === instanceId)
		const worlds = heldOr(queries.worlds, null)
		const pings = new Map(
			queries.pings.map(({ args, result }) => [
				args.address,
				AsyncResult.isSuccess(result) && !result.waiting ? result.value : undefined,
			]),
		)
		const content = () => {
			if (instance === undefined || worlds === null) return h.div
			const servers = serverRows(
				worlds,
				linkedTo(instanceId, queries),
				projectServerOf(queries.project),
			)
			const saved = worlds.filter(isSaved).toSorted(byLastPlayed)
			const any = servers.length > 0 || saved.length > 0
			const tab: Tab = !any
				? 'servers'
				: (model.tab ??
					(servers.length === 0 || saved.some((world) => worldId(world) === props.highlight)
						? 'worlds'
						: 'servers'))
			const offered = filtersOf(servers, pings)
			const picked = model.filters.filter((filter) => offered.includes(filter))
			const rows: ReadonlyArray<ServerRow | SavedRow> =
				tab === 'servers'
					? servers.filter((row) => passes(row, picked, pings))
					: saved.map((world) => ({ world, managed: false, linked: undefined }))
			const count = tab === 'servers' ? servers.length : saved.length
			const canCreateServer = !instance.quarantined && instance.installStage === 'installed'
			const stop = stopOf(intl, heldOr(queries.processes, []), instanceId, (force) =>
				Message.ClickedStop({ force }),
			)
			const starting =
				isListed(queries.launching, instanceId) ||
				h.isRunning(PlayInstance) ||
				h.isRunning(JoinServerProject)
			const gameVersions = heldOr(queries.gameVersions, []).map(({ version }) => version)
			return h.div.class('flex flex-col gap-4').children(
				h.div.class('flex flex-col gap-4').children(
					h.div.class('flex min-h-[42px] items-center justify-between gap-2').children(
						ToolbarTabs(h, {
							label: intl.formatMessage(messages.tabs),
							tabs: [
								{ value: 'servers', label: intl.formatMessage(commonMessages.serversLabel) },
								{ value: 'worlds', label: intl.formatMessage(commonMessages.singleplayerLabel) },
							],
							value: tab,
							onSelect: (tab) => Message.PickedTab({ tab }),
						}),
						tab === 'servers' &&
							servers.length > 0 &&
							addServer(h, intl, model.menu, instanceId, canCreateServer),
					),
					count > 0 &&
						toolbar(h, intl, {
							tab,
							count,
							search: model.search,
							filters: tab === 'servers' ? offered : [],
							picked,
							refreshing: queries.pings.some(
								({ result }) => AsyncResult.isSuccess(result) && result.waiting,
							),
						}),
				),
				count > 0
					? h.div
							.key(tab)
							.class('flex w-full flex-col gap-2')
							.children(
								rows
									.filter(({ world }) => nameMatches(world.name, model.search))
									.map((row) =>
										h.div.key(row.world.key).children(
											worldCard(
												h,
												{
													intl,
													menu: model.menu,
													onToggleMenu: (id, open) => Message.ToggledMenu({ id, open }),
												},
												{
													key: row.world.key,
													world: row.world,
													server: isServer(row.world)
														? pings.get(row.world.kind.address)
														: undefined,
													play: {
														instance,
														gameVersions,
														starting,
														started: model.started?.key === row.world.key,
														play: Message.ClickedPlay({
															target: { key: row.world.key, world: row.world.kind },
														}),
														stop,
													},
													href:
														row.linked &&
														AppRoute.ServerManageOverview.href({
															params: { id: row.linked.server.serverId },
														}),
													open: worldName(row.world),
													highlighted: worldId(row.world) === props.highlight,
													managed: row.managed,
													link: row.linked && linkOf(intl, row.linked),
													options: rowOptions(intl, row, instance.launchBlocked),
												},
											),
										),
									),
							)
					: tab === 'servers'
						? NoServers(h, {
								intl,
								instanceName: instance.name,
								browseHref: browseHref(instanceId),
								onCreate: canCreateServer ? Message.ClickedCreateServer() : undefined,
								onAddByAddress: addByAddress,
							})
						: NoWorlds(h, intl),
			)
		}
		return h.div.children(
			ReadyTransition(h, {
				key: 'ready',
				pending: instance === undefined || worlds === null,
				content: content(),
			}),
			WorldDialogs(h, {
				intl,
				dialog: model.dialog,
				open: model.dialogOpen,
				actions: {
					edit: (dialog) => Message.EditedDialog({ dialog }),
					close: Message.ClosedDialog(),
					submit: (play) => Message.SubmittedDialog({ play }),
					remove: (onlyHere) => Message.ConfirmedRemove({ onlyHere }),
					desync: (mode) => Message.ConfirmedDesync({ mode }),
				},
			}),
			instance !== undefined &&
				CreateServerFromInstanceView(h, {
					key: 'create-server',
					props: {
						open: model.creatingServer,
						instanceId,
						instanceName: instance.name,
					},
					onEmit: { Hide: () => Message.ClosedCreateServer() },
				}),
			MinecraftRequiredModal(h, {
				key: 'minecraft-required',
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			LaunchErrorModal(h, {
				key: 'launch-error',
				props: { failure: model.failure },
				onEmit: { Closed: () => Message.ClosedFailure() },
			}),
		)
	},
})

interface SavedRow {
	readonly world: SavedWorld<WorldWithIcon>
	readonly managed: false
	readonly linked: undefined
}

/** Starts the game into the world. The project's own server is joined as its page joins it. */
const start = (instanceId: string, world: WorldKind, project: ProjectServer | null) =>
	world._tag === 'Server' &&
	project !== null &&
	sameServerKey(world.address) === sameServerKey(project.address)
		? JoinServerProject.make({ instanceId, projectId: project.id }).pipe(played)
		: PlayInstance.make({ instanceId, quickPlay: quickPlayInto(world) }).pipe(played)

const changedStatus = ({
	hidden,
	displayStatus,
}: Extract<WorldDialog, { readonly _tag: 'EditServer' | 'EditWorld' }>) =>
	hidden === (displayStatus === 'hidden') ? undefined : hidden ? 'hidden' : 'normal'

const failure = (text: string, title: string) =>
	NotificationChange.Added({ notification: { title, text, type: 'error' } })

/** The instance's servers on the account's Cores. */
const linkedTo = (
	instanceId: string,
	queries: {
		readonly instances: Result<ReadonlyArray<Instance>>
		readonly cores: Parameters<typeof coresOf>[0]
		readonly servers: Parameters<typeof serversOnCores>[1]
	},
) => {
	const instance = heldOr(queries.instances, []).find(({ id }) => id === instanceId)
	return instance === undefined ? [] : serversOf(instance, queries.cores, queries.servers)
}

const linkOf = (intl: VIntl, { online, server }: ServerOnCore): WorldLink => {
	const t = intl.formatMessage
	const up =
		server.power === 'running' || server.power === 'starting' || server.power === 'stopping'
	const { state, error } = server.linkedInstance ?? { state: 'upToDate', error: null }
	const note = (): WorldLink['note'] => {
		// Its state is the last one the Core told, so it is not known now.
		if (!online) return { text: t(messages.coreOffline), tone: 'orange' }
		if (state === 'failed') return { text: error ?? t(messages.linkedFailed), tone: 'red' }
		if (state === 'downloading' || state === 'applying' || server.installing)
			return { text: t(messages.linkedUpdating), tone: 'blue' }
		return state === 'pending' && up
			? { text: t(messages.linkedPending), tone: 'orange' }
			: undefined
	}
	return {
		serverId: server.serverId,
		note: note(),
		unreachable:
			server.power === 'running' && server.reachability?.state === 'unreachable'
				? server.reachability.title
				: undefined,
	}
}

type Pings = ReadonlyMap<string, JumpServerState | undefined>

/** Whether the server answered its last ping, or undefined while one is out. */
const isOnline = ({ world }: ServerRow, pings: Pings) => {
	const answer = pings.get(world.kind.address)
	return answer && answer.status !== null
}

/** The filters that tell the servers apart: each pair only when there is one of both. */
const filtersOf = (rows: ReadonlyArray<ServerRow>, pings: Pings): ReadonlyArray<Filter> => {
	const online = rows.map((row) => isOnline(row, pings))
	return [
		...(rows.some(isModded) && !rows.every(isModded) ? (['vanilla', 'modded'] as const) : []),
		...(online.includes(true) && online.includes(false) ? (['online', 'offline'] as const) : []),
	]
}

const passes = (row: ServerRow, picked: ReadonlyArray<Filter>, pings: Pings) => {
	const types = picked.filter((filter) => filter === 'vanilla' || filter === 'modded')
	const states = picked.filter((filter) => filter === 'online' || filter === 'offline')
	const online = isOnline(row, pings)
	return (
		(types.length === 0 || types.includes(isModded(row) ? 'modded' : 'vanilla')) &&
		(states.length === 0 ||
			(online !== undefined && states.includes(online ? 'online' : 'offline')))
	)
}

const browseHref = (instanceId: string) =>
	AppRoute.Browse.href({ params: { projectType: 'server' }, search: { i: instanceId } })

const addByAddress = Message.OpenedDialog({
	dialog: { _tag: 'AddServer', name: '', address: '', packStatus: 'enabled' },
})

/** Makes a server on a Core, once the instance is installed, with the other ways in its menu. */
const addServer = (
	h: Html.H<Message>,
	intl: VIntl,
	menu: string | null,
	instanceId: string,
	canCreateServer: boolean,
) => {
	const look = { type: 'colored', color: 'brand', size: 'lg' } as const
	return SplitButton(h, {
		key: 'add-server',
		...look,
		primary: Button(h, { ...look, disabled: !canCreateServer })
			.on('click', Message.ClickedCreateServer())
			.children(
				ServerPlusIcon(h).attr('aria-hidden', 'true'),
				intl.formatMessage(messages.createServer),
			),
		menuLabel: intl.formatMessage(messages.moreWays),
		open: menu === 'add-server',
		onOpenChange: (open) => Message.ToggledMenu({ id: 'add-server', open }),
		options: [
			{
				id: 'add-by-address',
				label: intl.formatMessage(messages.addByAddress),
				icon: GlobeIcon,
				onPick: addByAddress,
			},
			{
				id: 'browse-servers',
				label: intl.formatMessage(messages.browseServers),
				icon: CompassIcon,
				href: browseHref(instanceId),
			},
		],
	})
}

const FILTER_KEY = 'type'

const toolbar = (
	h: Html.H<Message>,
	intl: VIntl,
	state: {
		readonly tab: Tab
		readonly count: number
		readonly search: string
		readonly filters: ReadonlyArray<Filter>
		readonly picked: ReadonlyArray<Filter>
		readonly refreshing: boolean
	},
) => {
	const t = intl.formatMessage
	const servers = state.tab === 'servers'
	const refresh = t(state.refreshing ? messages.refreshing : commonMessages.refreshButton)
	return ListToolbar(h, {
		key: 'toolbar',
		intl,
		search: {
			value: state.search,
			onInput: (search) => Message.ChangedSearch({ search }),
			label: t(servers ? messages.searchServers : messages.searchWorlds),
			placeholder: t(
				servers ? messages.searchServersPlaceholder : messages.searchWorldsPlaceholder,
				{ count: state.count },
			),
		},
		filters: {
			categories: [],
			value: state.picked.length > 0 ? { [FILTER_KEY]: state.picked } : {},
			quickFilters: state.filters.map((filter) => ({
				key: FILTER_KEY,
				value: filter,
				label: t(messages[filter]),
			})),
			onChange: (_, filters) => Message.ChangedFilters({ filters }),
		},
		actions: [
			Tooltip(h, {
				key: 'refresh',
				text: refresh,
				trigger: IconButton(h, {
					size: 'lg',
					label: refresh,
					disabled: state.refreshing,
				})
					.on('click', Message.ClickedRefresh())
					.children(RefreshCwIcon(h).attr('aria-hidden', 'true')),
			}),
		],
	})
}

/** What can be done with the instance's own server from its card, which itself opens the overview. */
const serverOptions = (
	intl: VIntl,
	{ coreId, online, server }: ServerOnCore,
): ReadonlyArray<ActionMenuOption<Message>> => {
	const t = intl.formatMessage
	const { serverId } = server
	const up = isUp(server.power)
	const params = { params: { id: serverId } }
	return [
		{
			id: 'power',
			label: t(up ? messages.stopServer : messages.startServer),
			icon: up ? StopCircleIcon : PlayIcon,
			disabled: !online || server.installing || server.power === 'stopping',
			onPick: Message.ClickedServerPower({ coreId, serverId, action: up ? 'stop' : 'start' }),
		},
		{
			id: 'server-settings',
			label: t(messages.serverSettings),
			icon: SettingsIcon,
			href: AppRoute.ServerManageOverview.href({ ...params, search: { open: 'settings' } }),
		},
		{
			id: 'backups',
			label: t(messages.backups),
			icon: DatabaseBackupIcon,
			href: AppRoute.ServerManageBackups.href(params),
		},
		{
			id: 'how-to-join',
			label: t(messages.howToJoin),
			icon: UsersIcon,
			href: AppRoute.ServerManagePlay.href(params),
		},
	]
}

const rowOptions = (
	intl: VIntl,
	{ world, managed, linked }: ServerRow | SavedRow,
	launchBlocked: boolean,
): ReadonlyArray<ActionMenuOption<Message>> => {
	const t = intl.formatMessage
	const { kind } = world
	const server = kind._tag === 'Server' ? kind : null
	const locked = kind._tag === 'Singleplayer' && kind.locked
	const why = locked ? t(messages.worldInUse) : managed ? t(managedByProject) : undefined
	const name = worldName(world)
	const hidden = world.displayStatus === 'hidden'
	const options: ReadonlyArray<ActionMenuOption<Message> | false | null> = [
		...(linked === undefined ? [] : serverOptions(intl, linked)),
		server && {
			id: 'refresh',
			label: t(commonMessages.refreshButton),
			icon: UpdatedIcon,
			onPick: Message.RefreshedServer({ address: server.address }),
		},
		server && {
			id: 'copy-address',
			label: t(messages.copyAddress),
			icon: ClipboardCopyIcon,
			onPick: Message.CopiedAddress({ address: server.address }),
		},
		server !== null &&
			server.source === 'userSynced' &&
			server.serverId !== null && {
				id: 'desync',
				label: t(messages.desync),
				icon: XIcon,
				onPick: Message.OpenedDialog({ dialog: { _tag: 'Desync', serverId: server.serverId } }),
			},
		linked === undefined && {
			id: 'edit',
			label: t(commonMessages.editButton),
			icon: EditIcon,
			disabled: why !== undefined,
			tooltip: why,
			onPick: Message.OpenedDialog({
				dialog:
					kind._tag === 'Server'
						? {
								_tag: 'EditServer',
								index: kind.index,
								name: world.name,
								address: kind.address,
								packStatus: kind.packStatus,
								hidden,
								displayStatus: world.displayStatus,
							}
						: {
								_tag: 'EditWorld',
								world: kind.path,
								name: world.name,
								iconUrl: world.iconUrl,
								resetIcon: false,
								hidden,
								displayStatus: world.displayStatus,
							},
			}),
		},
		kind._tag === 'Singleplayer' && {
			id: 'open-folder',
			label: t(commonMessages.openFolderButton),
			icon: FolderOpenIcon,
			onPick: Message.OpenedFolder({ world: kind.path }),
		},
		!launchBlocked && {
			id: 'create-shortcut',
			label: t(messages.createShortcut),
			icon: ExternalIcon,
			onPick: Message.ClickedShortcut({ name, world: kind }),
		},
		linked === undefined && {
			id: 'delete',
			label: t(server ? commonMessages.removeButton : commonMessages.deleteLabel),
			icon: TrashIcon,
			danger: true,
			divided: true,
			disabled: why !== undefined,
			tooltip: why,
			onPick: Message.OpenedDialog({ dialog: { _tag: 'Remove', name, world: kind } }),
		},
	]
	return options.filter((option) => option !== false && option !== null)
}

export const InstanceWorlds = InstanceWorldsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceWorldListLive,
			LocalInstances.layer,
			Processes.layer,
			Launching.layer,
			GameVersions.layer,
			AccountCores.layer,
			CoreServers.layer,
			GetProjectV3.layer,
			JumpServer.layer,
			RefreshJumpServer.layer,
			PlayInstance.layer,
			JoinServerProject.layer,
			StopInstance.layer,
			SetServerPower.layer,
			UseInstanceFolder.layer,
			CreateShortcut.layer,
			CopyText.layer,
		),
	),
)
