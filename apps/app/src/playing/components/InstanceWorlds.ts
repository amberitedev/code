import { Engine } from '@amberite/client-runtime/engine'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { InstanceWorld } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { FilterPills } from '@amberite/ui/components/base/FilterPills'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import ServerPlusIcon from '@modrinth/assets/icons/server-plus.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import { FileUrls } from '@rsfx/platform-tauri'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { type ActionFailed, PlayInstance } from '../commands.ts'
import { isListed, isPlaying } from '../instance.ts'
import { shownWorlds, WorldFilter } from '../worlds.ts'
import { CreateServerFromInstanceView } from './CreateServerFromInstance.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const messages = defineMessages({
	search: {
		id: 'app.instance.worlds.search-worlds-placeholder',
		defaultMessage: 'Search {count} worlds...',
	},
	all: { id: 'app.instance.worlds.filter-all', defaultMessage: 'All' },
	singleplayer: { id: 'app.instance.worlds.filter-singleplayer', defaultMessage: 'Singleplayer' },
	server: { id: 'app.instance.worlds.filter-server', defaultMessage: 'Servers' },
	addServer: { id: 'app.instance.worlds.add-server', defaultMessage: 'Add server' },
	addByAddress: { id: 'app.instance.worlds.add-by-address', defaultMessage: 'Add by address' },
	createServer: { id: 'app.instance.worlds.create-server', defaultMessage: 'Create server' },
	browseServers: { id: 'app.instance.worlds.browse-servers', defaultMessage: 'Browse servers' },
	emptyHeading: {
		id: 'app.instance.worlds.no-worlds-heading',
		defaultMessage: 'No servers or worlds added',
	},
	emptyDescription: {
		id: 'app.instance.worlds.no-worlds-description',
		defaultMessage: 'Add a server or browse to get started',
	},
	noResults: { id: 'app.instance.worlds.no-results', defaultMessage: 'No matching worlds' },
	play: { id: 'app.instance.worlds.play', defaultMessage: 'Play' },
	playing: { id: 'app.instance.worlds.playing', defaultMessage: 'The game is already running' },
	neverPlayed: { id: 'app.instance.worlds.never-played', defaultMessage: 'Never played' },
	survival: { id: 'app.instance.worlds.game-mode.survival', defaultMessage: 'Survival' },
	creative: { id: 'app.instance.worlds.game-mode.creative', defaultMessage: 'Creative' },
	adventure: { id: 'app.instance.worlds.game-mode.adventure', defaultMessage: 'Adventure' },
	spectator: { id: 'app.instance.worlds.game-mode.spectator', defaultMessage: 'Spectator' },
	hardcore: { id: 'app.instance.worlds.game-mode.hardcore', defaultMessage: 'Hardcore' },
	deleteWorld: { id: 'app.instance.worlds.delete-world', defaultMessage: 'Delete world' },
	renameWorld: { id: 'app.instance.worlds.rename-world', defaultMessage: 'Rename world' },
	rename: { id: 'app.instance.worlds.rename', defaultMessage: 'Rename' },
	players: {
		id: 'app.instance.worlds.players',
		defaultMessage: '{online, number}/{max, number} online',
	},
	pingMs: { id: 'app.instance.worlds.ping', defaultMessage: '{ping, number} ms' },
	offline: { id: 'app.instance.worlds.offline', defaultMessage: 'Offline' },
	deleteWorldDescription: {
		id: 'app.instance.worlds.delete-world-description',
		defaultMessage: 'Permanently delete {name}? This action cannot be undone.',
	},
	removeServer: { id: 'app.instance.worlds.remove-server', defaultMessage: 'Remove server' },
	removeServerDescription: {
		id: 'app.instance.worlds.remove-server-description',
		defaultMessage: 'Remove {name} from the server list?',
	},
	remove: { id: 'app.instance.worlds.remove', defaultMessage: 'Remove' },
	name: { id: 'app.instance.worlds.server-name', defaultMessage: 'Name' },
	namePlaceholder: {
		id: 'app.instance.worlds.server-name-placeholder',
		defaultMessage: 'Minecraft Server',
	},
	address: { id: 'app.instance.worlds.server-address', defaultMessage: 'Address' },
	addressPlaceholder: {
		id: 'app.instance.worlds.server-address-placeholder',
		defaultMessage: 'example.modrinth.gg',
	},
})

/** The instance's worlds and servers, each icon as a URL the page can show, after each change. */
class Worlds extends Query.StreamService<Worlds>()('playing/InstanceWorlds', {
	args: { instanceId: Schema.String },
	success: Schema.Array(
		Schema.Struct({ ...InstanceWorld.fields, iconUrl: Schema.NullOr(Schema.String) }),
	),
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const urls = yield* FileUrls.FileUrls
			return ({ instanceId }) =>
				engine.WatchInstanceWorlds({ instanceId }).pipe(
					Stream.map((worlds) =>
						worlds.map((world) => ({
							...world,
							iconUrl:
								world.icon === null || /^(https?|data):/.test(world.icon)
									? world.icon
									: urls.url(world.icon),
						})),
					),
					Stream.tapError((error) => Effect.logWarning('Lost the worlds', error)),
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				)
		}),
	)
}
type ShownWorld = (typeof Worlds.success.Type)[number]

class WorldActionFailed extends Schema.TaggedError<WorldActionFailed>()('WorldActionFailed', {
	reason: Schema.String,
}) {}

const failed = (error: { readonly message: string }) =>
	new WorldActionFailed({ reason: error.message })

/** What the confirm modal is about to remove. */
const Removal = Schema.TaggedUnion({
	World: { world: Schema.String, name: Schema.String },
	Server: { index: Schema.Number, name: Schema.String },
})
type Removal = typeof Removal.Type

/** Deletes a singleplayer world's folder, or takes a server off the list. */
class RemoveWorld extends Command.Service<RemoveWorld>()('playing/RemoveWorld', {
	args: { instanceId: Schema.String, removal: Removal },
	error: WorldActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, removal }) =>
					(removal._tag === 'World'
						? engine.DeleteWorld({ instanceId, world: removal.world })
						: engine.RemoveInstanceServer({ instanceId, index: removal.index })
					).pipe(Effect.mapError(failed)),
		),
	)
}

class AddServer extends Command.Service<AddServer>()('playing/AddServer', {
	args: { instanceId: Schema.String, name: Schema.String, address: Schema.String },
	error: WorldActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, name, address }) =>
					engine
						.AddInstanceServer({
							instanceId,
							name,
							address,
							packStatus: 'prompt',
							projectId: null,
							contentKind: null,
						})
						.pipe(Effect.asVoid, Effect.mapError(failed)),
		),
	)
}

export class RenameWorld extends Command.Service<RenameWorld>()('playing/RenameWorld', {
	args: { instanceId: Schema.String, world: Schema.String, name: Schema.String },
	error: WorldActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (args) => engine.RenameWorld(args).pipe(Effect.mapError(failed)),
		),
	)
}

const Ping = Schema.Struct({
	online: Schema.Number,
	max: Schema.Number,
	ping: Schema.NullOr(Schema.Number),
})

/** Each server's ping, by address. An unreachable server is null. */
export class ServerPings extends Query.Service<ServerPings>()('playing/ServerPings', {
	args: { addresses: Schema.Array(Schema.String) },
	success: Schema.Record(Schema.String, Schema.NullOr(Ping)),
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ addresses }) =>
					Effect.forEach(
						addresses,
						(address) =>
							engine.GetServerStatus({ address, protocolVersion: null }).pipe(
								Effect.map((status) => ({
									online: status.players?.online ?? 0,
									max: status.players?.max ?? 0,
									ping: status.ping,
								})),
								Effect.orElseSucceed(() => null),
								Effect.map((ping) => [address, ping] as const),
							),
						{ concurrency: 'unbounded' },
					).pipe(Effect.map(Object.fromEntries)),
		),
	)
}

const isWorldFilter = Schema.is(WorldFilter)

const NewServer = Schema.Struct({ name: Schema.String, address: Schema.String })

const Message = UiSchema.TaggedEnum({
	ChangedSearch: { search: Schema.String },
	PickedFilter: { filters: Schema.Array(Schema.String) },
	ClickedPlay: { world: InstanceWorld },
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	ClickedRemove: { removal: Removal },
	ClickedRename: { world: Schema.String, name: Schema.String },
	ChangedRename: { name: Schema.String },
	SubmittedRename: {},
	ClosedRename: {},
	ConfirmedRemove: {},
	CancelledRemove: {},
	ClickedAddServer: {},
	ToggledAddMenu: { open: Schema.Boolean },
	ClickedCreateServer: {},
	ClosedCreateServer: {},
	ChangedNewServer: { server: NewServer },
	SubmittedServer: {},
	ClosedAddServer: {},
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
type Message = typeof Message.Type

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: WorldActionFailed | ActionFailed) =>
		Message.FailedAction({ reason: error.reason }),
})

/** The Worlds tab: the instance's singleplayer worlds and server list, each playable directly. */
export const InstanceWorldsNoDeps = Html.component({
	name: 'InstanceWorlds',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({
		search: Schema.String,
		filter: WorldFilter,
		removing: Schema.NullOr(Removal),
		newServer: Schema.NullOr(NewServer),
		addMenuOpen: Schema.Boolean,
		creatingServer: Schema.Boolean,
		renaming: Schema.NullOr(Schema.Struct({ world: Schema.String, name: Schema.String })),
		minecraftRequired: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		worlds: { query: Worlds, args: ({ props }) => ({ instanceId: props.instanceId }) },
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		pings: {
			query: ServerPings,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.worlds)
					? {
							addresses: queries.worlds.value.flatMap((world) =>
								world.kind._tag === 'Server' ? [world.kind.address] : [],
							),
						}
					: undefined,
		},
	},
}).make({
	init: () => ({
		search: '',
		filter: 'all',
		removing: null,
		newServer: null,
		addMenuOpen: false,
		creatingServer: false,
		renaming: null,
		minecraftRequired: false,
	}),
	update: {
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		PickedFilter: ($, { filters }) => {
			const filter = filters.find((id) => id !== $.model.filter) ?? 'all'
			return $.evolve({ filter: isWorldFilter(filter) ? filter : 'all' })
		},
		ClickedPlay: ($, { world }) =>
			$.run(
				PlayInstance.make({
					instanceId: $.props.instanceId,
					quickPlay:
						world.kind._tag === 'Singleplayer'
							? { _tag: 'World', world: world.kind.path }
							: { _tag: 'Server', address: world.kind.address },
				}).pipe(
					Command.match({
						onSuccess: () => Message.FinishedAction(),
						onFailure: (error) =>
							error._tag === 'MinecraftAccountRequired'
								? Message.NeededMinecraftAccount()
								: Message.FailedAction({ reason: error.reason }),
					}),
				),
			),
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		ClickedRemove: ($, { removal }) => $.evolve({ removing: removal }),
		CancelledRemove: ($) => $.evolve({ removing: null }),
		ConfirmedRemove: ($) => {
			const removal = $.model.removing
			const closed = $.evolve({ removing: null })
			return removal === null
				? closed
				: closed.run(RemoveWorld.make({ instanceId: $.props.instanceId, removal }).pipe(finished))
		},
		ClickedRename: ($, { world, name }) => $.evolve({ renaming: { world, name } }),
		ChangedRename: ($, { name }) =>
			$.model.renaming === null ? $.model : $.evolve({ renaming: { ...$.model.renaming, name } }),
		ClosedRename: ($) => $.evolve({ renaming: null }),
		SubmittedRename: ($) => {
			const renaming = $.model.renaming
			if (renaming === null || renaming.name.trim() === '') return $.model
			return $.evolve({ renaming: null }).run(
				RenameWorld.make({
					instanceId: $.props.instanceId,
					world: renaming.world,
					name: renaming.name.trim(),
				}).pipe(finished),
			)
		},
		ClickedAddServer: ($) => $.evolve({ newServer: { name: '', address: '' }, addMenuOpen: false }),
		ToggledAddMenu: ($, { open }) => $.evolve({ addMenuOpen: open }),
		ClickedCreateServer: ($) => $.evolve({ creatingServer: true, addMenuOpen: false }),
		ClosedCreateServer: ($) => $.evolve({ creatingServer: false }),
		ChangedNewServer: ($, { server }) => $.evolve({ newServer: server }),
		ClosedAddServer: ($) => $.evolve({ newServer: null }),
		SubmittedServer: ($) => {
			const server = $.model.newServer
			if (server === null || server.address.trim() === '') return $.model
			return $.evolve({ newServer: null }).run(
				AddServer.make({
					instanceId: $.props.instanceId,
					name: server.name.trim() === '' ? server.address.trim() : server.name.trim(),
					address: server.address.trim(),
				}).pipe(finished),
			)
		},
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
		const worlds = AsyncResult.isSuccess(h.queries.worlds) ? h.queries.worlds.value : null
		const running =
			AsyncResult.isSuccess(h.queries.processes) &&
			isPlaying(h.queries.processes.value, h.props.instanceId)
		const shown = worlds === null ? [] : shownWorlds(worlds, model.search, model.filter)
		const busy = isListed(h.queries.launching, h.props.instanceId) || h.isRunning(PlayInstance)
		const pings = AsyncResult.isSuccess(h.queries.pings) ? h.queries.pings.value : undefined
		const addButtons = [
			ActionMenu(h, {
				key: 'add-server',
				label: intl.formatMessage(messages.addServer),
				open: model.addMenuOpen,
				onOpenChange: (open) => Message.ToggledAddMenu({ open }),
				options: [
					{
						id: 'add-by-address',
						label: intl.formatMessage(messages.addByAddress),
						icon: GlobeIcon,
						onPick: Message.ClickedAddServer(),
					},
					{
						id: 'create-server',
						label: intl.formatMessage(messages.createServer),
						icon: ServerPlusIcon,
						onPick: Message.ClickedCreateServer(),
					},
				],
				view: ({ button }) =>
					button(Button(h, { type: 'outlined', size: 'lg' })).children(
						PlusIcon(h).class('size-5'),
						intl.formatMessage(messages.addServer),
						DropdownIcon(h).class('size-5'),
					),
			}),
			ButtonLink(h, {
				href: AppRoute.Browse.href({
					params: { projectType: 'server' },
					search: { i: h.props.instanceId },
				}),
				type: 'colored',
				color: 'brand',
				size: 'lg',
			}).children(CompassIcon(h).class('size-5'), intl.formatMessage(messages.browseServers)),
		]
		const empty = worlds !== null && worlds.length === 0
		const instance = AsyncResult.isSuccess(h.queries.instances)
			? h.queries.instances.value.find((candidate) => candidate.id === h.props.instanceId)
			: undefined
		return h.div.class('flex flex-col gap-2').children(
			instance !== undefined &&
				CreateServerFromInstanceView(h, {
					key: 'create-server',
					props: {
						open: model.creatingServer,
						instanceId: h.props.instanceId,
						instanceName: instance.name,
						shared: instance.sharedInstance !== null,
					},
					onEmit: { Hide: () => Message.ClosedCreateServer() },
				}),
			empty &&
				EmptyState(h, {
					type: 'empty-inbox',
					heading: intl.formatMessage(messages.emptyHeading),
					description: intl.formatMessage(messages.emptyDescription),
					actions: addButtons,
				}),
			!empty &&
				h.div.class('flex flex-wrap items-center gap-2').children(
					Input(h, {
						key: 'search',
						value: model.search,
						icon: SearchIcon,
						type: 'text',
						size: 'medium',
						placeholder: intl.formatMessage(messages.search, { count: worlds?.length ?? 0 }),
						clearable: true,
						wrapperClass: 'min-w-0 flex-1',
						onInput: (value) => Message.ChangedSearch({ search: String(value ?? '') }),
						onClear: Message.ChangedSearch({ search: '' }),
					}),
					h.div.class('flex gap-2').children(...addButtons),
				),
			!empty &&
				FilterPills(h, {
					value: model.filter === 'all' ? [] : [model.filter],
					options: [
						{ id: 'singleplayer', label: intl.formatMessage(messages.singleplayer) },
						{ id: 'server', label: intl.formatMessage(messages.server) },
					],
					all: intl.formatMessage(messages.all),
					onInput: (filters) => Message.PickedFilter({ filters }),
				}),
			worlds !== null &&
				!empty &&
				shown.length === 0 &&
				h.div
					.key('empty')
					.class('flex items-center justify-center py-12')
					.children(
						EmptyState(h, {
							type: 'no-search-result',
							heading: intl.formatMessage(messages.noResults),
						}),
					),
			shown.length > 0 &&
				h.div
					.key('list')
					.class('flex flex-col gap-2')
					.children(shown.map((world) => row(h, intl, world, { running, busy, pings }))),
			MinecraftRequiredModal(h, {
				key: 'minecraft-required',
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			ConfirmModal(h, {
				key: 'remove',
				props: {
					open: model.removing !== null,
					title: intl.formatMessage(
						model.removing?._tag === 'Server' ? messages.removeServer : messages.deleteWorld,
					),
					description: intl.formatMessage(
						model.removing?._tag === 'Server'
							? messages.removeServerDescription
							: messages.deleteWorldDescription,
						{ name: model.removing?.name ?? '' },
					),
					proceedLabel: intl.formatMessage(
						model.removing?._tag === 'Server' ? messages.remove : commonMessages.deleteLabel,
					),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedRemove(),
					Hide: () => Message.CancelledRemove(),
					AfterHide: () => undefined,
				},
			}),
			addServerModal(h, intl, model.newServer),
			NewModal(h, {
				key: 'rename-world',
				props: {
					open: model.renaming !== null,
					header: intl.formatMessage(messages.renameWorld),
					hasActions: true,
					maxWidth: '480px',
				},
				onEmit: { Hide: () => Message.ClosedRename(), AfterHide: () => undefined },
				slots: {
					body: h.form.on('submit', Message.SubmittedRename(), { preventDefault: true }).children(
						model.renaming !== null &&
							Input(h, {
								key: 'world-name',
								value: model.renaming.name,
								placeholder: intl.formatMessage(messages.name),
								onInput: (value) => Message.ChangedRename({ name: String(value ?? '') }),
							}),
					),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.ClosedRename())
							.children(intl.formatMessage(commonMessages.cancelButton)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: (model.renaming?.name.trim() ?? '') === '',
						})
							.on('click', Message.SubmittedRename())
							.children(intl.formatMessage(messages.rename)),
					),
				},
			}),
		)
	},
})

const subtitle = (
	intl: VIntl,
	world: ShownWorld,
	pings: Readonly<Record<string, typeof Ping.Type | null>> | undefined,
) => {
	if (world.kind._tag === 'Server') {
		const ping = pings?.[world.kind.address]
		const status =
			ping === undefined
				? undefined
				: ping === null
					? intl.formatMessage(messages.offline)
					: [
							intl.formatMessage(messages.players, ping),
							ping.ping === null
								? undefined
								: intl.formatMessage(messages.pingMs, { ping: ping.ping }),
						]
							.filter((part) => part !== undefined)
							.join(', ')
		return status === undefined ? world.kind.address : `${world.kind.address}, ${status}`
	}
	const mode = intl.formatMessage(messages[world.kind.gameMode])
	return world.kind.hardcore ? `${mode}, ${intl.formatMessage(messages.hardcore)}` : mode
}

const row = (
	h: Html.H<Message>,
	intl: VIntl,
	world: ShownWorld,
	{
		running,
		busy,
		pings,
	}: {
		readonly running: boolean
		readonly busy: boolean
		readonly pings: Readonly<Record<string, typeof Ping.Type | null>> | undefined
	},
) => {
	const playLabel = intl.formatMessage(running ? messages.playing : messages.play)
	const removal: Removal =
		world.kind._tag === 'Singleplayer'
			? { _tag: 'World', world: world.kind.path, name: world.name }
			: { _tag: 'Server', index: world.kind.index, name: world.name }
	const removeLabel = intl.formatMessage(
		world.kind._tag === 'Singleplayer' ? messages.deleteWorld : messages.removeServer,
	)
	return h.div
		.key(world.key)
		.class(
			'flex items-center gap-3 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-3',
		)
		.children(
			Avatar(h, {
				key: `icon:${world.key}`,
				props: { src: world.iconUrl, alt: world.name, size: '48px', tintBy: world.key },
			}),
			h.div.class('flex min-w-0 flex-1 flex-col').children(
				h.div.class('truncate font-semibold text-contrast').children(world.name),
				h.div.class('truncate text-sm text-secondary').children(
					subtitle(intl, world, pings),
					' · ',
					world.lastPlayed === null
						? intl.formatMessage(messages.neverPlayed)
						: formatDateTime(intl, DateTime.toEpochMillis(world.lastPlayed), {
								dateStyle: 'medium',
								timeStyle: 'short',
							}),
				),
			),
			world.kind._tag === 'Singleplayer' &&
				Tooltip(h, {
					key: `rename:${world.key}`,
					text: intl.formatMessage(messages.renameWorld),
					trigger: IconButton(h, { label: intl.formatMessage(messages.renameWorld), type: 'quiet' })
						.on('click', Message.ClickedRename({ world: world.kind.path, name: world.name }))
						.children(EditIcon(h)),
				}),
			Tooltip(h, {
				key: `remove:${world.key}`,
				text: removeLabel,
				trigger: IconButton(h, { label: removeLabel, type: 'quiet', color: 'red' })
					.on('click', Message.ClickedRemove({ removal }))
					.children(TrashIcon(h)),
			}),
			Tooltip(h, {
				key: `play:${world.key}`,
				text: playLabel,
				trigger: Button(h, { type: 'colored', color: 'brand', disabled: running || busy })
					.on('click', Message.ClickedPlay({ world }))
					.children(PlayIcon(h), intl.formatMessage(messages.play)),
			}),
		)
}

const addServerModal = (h: Html.H<Message>, intl: VIntl, server: typeof NewServer.Type | null) =>
	NewModal(h, {
		key: 'add-server',
		props: {
			open: server !== null,
			header: intl.formatMessage(messages.addServer),
			hasActions: true,
			maxWidth: '480px',
		},
		onEmit: { Hide: () => Message.ClosedAddServer(), AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-4').children(
				server !== null &&
					h.label.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(intl.formatMessage(messages.name)),
						Input(h, {
							key: 'server-name',
							value: server?.name ?? '',
							placeholder: intl.formatMessage(messages.namePlaceholder),
							onInput: (value) =>
								Message.ChangedNewServer({
									server: { name: String(value ?? ''), address: server?.address ?? '' },
								}),
						}),
					),
				server !== null &&
					h.label.class('flex flex-col gap-2').children(
						h.span
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.address)),
						Input(h, {
							key: 'server-address',
							value: server?.address ?? '',
							placeholder: intl.formatMessage(messages.addressPlaceholder),
							onInput: (value) =>
								Message.ChangedNewServer({
									server: { name: server?.name ?? '', address: String(value ?? '') },
								}),
						}),
					),
			),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.ClosedAddServer())
					.children(intl.formatMessage(commonMessages.cancelButton)),
				Button(h, {
					type: 'colored',
					color: 'brand',
					disabled: server === null || server.address.trim() === '',
				})
					.on('click', Message.SubmittedServer())
					.children(PlusIcon(h), intl.formatMessage(messages.addServer)),
			),
		},
	})

export const InstanceWorlds = InstanceWorldsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			Worlds.layer,
			Processes.layer,
			LocalInstances.layer,
			Launching.layer,
			PlayInstance.layer,
			RemoveWorld.layer,
			RenameWorld.layer,
			AddServer.layer,
			ServerPings.layer,
		),
	),
)
