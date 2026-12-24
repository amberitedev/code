import './JumpIn.css'

import type { Instance } from '@amberite/contracts/engine'
import type { VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { getPingLevel } from '@amberite/shared/format'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SmartClickable } from '@amberite/ui/components/base/SmartClickable'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { formatRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { TransitionGroup } from '@amberite/ui/transition'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import minecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import BlocksIcon from '@modrinth/assets/icons/blocks.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import LinkIcon from '@modrinth/assets/icons/link-2.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import NoSignalIcon from '@modrinth/assets/icons/no-signal.svg?view'
import PickaxeIcon from '@modrinth/assets/icons/pickaxe.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SignalIcon from '@modrinth/assets/icons/signal.svg?view'
import SkullIcon from '@modrinth/assets/icons/skull.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Mount, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { isInstalling, isPlaying, loaderLabel } from '../instance.ts'
import {
	canQuickPlay,
	isIncompatible,
	type JumpItem,
	jumpRange,
	type JumpServerState,
	jumpTarget,
	type RecentWithIcon,
} from '../jumpIn.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { messages as libraryMessages } from '../libraryText.ts'
import { Motd, motdRuns } from '../motd.ts'
import { instanceMenu, type LibraryMenuState } from './LibraryCards.ts'
import { DragDivider } from './QuickInstances.ts'

const messages = defineMessages({
	title: { id: 'app.home.jump-back-in.title', defaultMessage: 'Jump in' },
	resize: { id: 'app.home.jump-back-in.resize', defaultMessage: 'Drag to resize' },
	neverPlayed: { id: 'app.home.jump-back-in.never-played', defaultMessage: 'Never played' },
	moreOptions: { id: 'app.home.jump-back-in.more-options', defaultMessage: 'More options' },
	worldActions: { id: 'instance.worlds.actions.label', defaultMessage: 'World actions' },
	viewInstance: { id: 'instance.worlds.view_instance', defaultMessage: 'View instance' },
	playInstance: { id: 'instance.worlds.play_instance', defaultMessage: 'Play instance' },
	playWorld: { id: 'instance.worlds.play_world', defaultMessage: 'Play world' },
	copyAddress: { id: 'instance.worlds.copy_address', defaultMessage: 'Copy address' },
	dontShowOnHome: { id: 'instance.worlds.dont_show_on_home', defaultMessage: "Don't show on Home" },
	alreadyOpen: {
		id: 'instance.worlds.game_already_open',
		defaultMessage: 'Instance is already open',
	},
	noServerQuickPlay: {
		id: 'instance.worlds.no_server_quick_play',
		defaultMessage: 'You can only jump straight into servers on Minecraft Alpha 1.0.5+',
	},
	noWorldQuickPlay: {
		id: 'instance.worlds.no_singleplayer_quick_play',
		defaultMessage: 'You can only jump straight into singleplayer worlds on Minecraft 1.20+',
	},
	noContact: {
		id: 'instance.worlds.no_contact',
		defaultMessage: "Server couldn't be contacted",
	},
	incompatibleServer: {
		id: 'instance.worlds.incompatible_server',
		defaultMessage: 'Server is incompatible',
	},
	incompatibleVersion: {
		id: 'app.world.world-item.incompatible-version',
		defaultMessage: 'Incompatible version {version}',
	},
	playersOnline: {
		id: 'app.world.world-item.players-online',
		defaultMessage: '{count} online',
	},
	offline: { id: 'app.world.world-item.offline', defaultMessage: 'Offline' },
	synced: { id: 'instance.worlds.synced_server', defaultMessage: 'Synced across instances' },
	cantConnect: { id: 'instance.worlds.cant_connect', defaultMessage: "Can't connect to server" },
	minecraftServer: {
		id: 'instance.worlds.a_minecraft_server',
		defaultMessage: 'A Minecraft Server',
	},
	hardcore: { id: 'instance.worlds.hardcore', defaultMessage: 'Hardcore mode' },
	survival: { id: 'instance.worlds.game_mode.survival', defaultMessage: 'Survival mode' },
	creative: { id: 'instance.worlds.game_mode.creative', defaultMessage: 'Creative mode' },
	adventure: { id: 'instance.worlds.game_mode.adventure', defaultMessage: 'Adventure mode' },
	spectator: { id: 'instance.worlds.game_mode.spectator', defaultMessage: 'Spectator mode' },
})

const GAME_MODE_ICONS = {
	survival: PickaxeIcon,
	creative: BlocksIcon,
	adventure: CompassIcon,
	spectator: EyeIcon,
} as const

/** The narrowest a card gets before the cards share fewer columns, and their gap, in pixels. */
const CARD_WIDTH = 670
const CARD_GAP = 12

/** How many cards fit beside each other. */
export const MeasureJumpColumns = Mount.makeStream('MeasureJumpColumns', {}, (node: HTMLElement) =>
	Stream.callback<number>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const observer = new ResizeObserver(() => {
					// A folded section has no width, and keeps the columns it had.
					if (node.clientWidth === 0) return
					Queue.offerUnsafe(
						queue,
						Math.max(1, Math.floor((node.clientWidth + CARD_GAP) / (CARD_WIDTH + CARD_GAP))),
					)
				})
				observer.observe(node)
				return observer
			}),
			(observer) => Effect.sync(() => observer.disconnect()),
		),
	).pipe(Stream.changes),
)

const ResizeMessage = UiSchema.TaggedEnum({
	/** Rows from where the drag started; null when it ends. */
	Dragged: { rows: Schema.NullOr(Schema.Number) },
	Asked: { count: Schema.Number },
	ClearedOverdrag: {},
})

const JumpResizeEvents = UiSchema.TaggedEnum({ Resized: { count: Schema.Number } })

const ClearOverdrag = Command.make('ClearJumpOverdrag', { mode: 'switch' }, () =>
	Effect.sleep('500 millis').pipe(Effect.as(ResizeMessage.ClearedOverdrag())),
)

/** The grip below the cards, dragged or moved with the arrow keys to show more or fewer rows. */
const JumpResize = Html.component({
	name: 'JumpResize',
	props: Schema.Struct({
		label: Schema.String,
		min: Schema.Number,
		max: Schema.Number,
		shown: Schema.Number,
		columns: Schema.Number,
	}),
	model: Schema.Struct({
		/** How many showed when the drag began, and whether it is past either end. */
		drag: Schema.NullOr(Schema.Struct({ from: Schema.Number, past: Schema.Boolean })),
		overdrag: Schema.Boolean,
	}),
	message: ResizeMessage,
	events: JumpResizeEvents,
}).make({
	init: () => ({ drag: null, overdrag: false }),
	update: {
		Dragged: ($, { rows }) => {
			if (rows === null) return $.evolve({ drag: null, overdrag: false })
			const { min, max, shown, columns } = $.props
			const { drag } = $.model
			const from = drag?.from ?? shown
			const target = rows === 0 ? from : jumpTarget(from, rows, columns)
			const past = target < min || target > max
			const next = $.evolve({ drag: { from, past } }).emit(
				JumpResizeEvents.Resized({ count: Math.max(min, Math.min(target, max)) }),
			)
			// Only going past an end flashes, not staying there.
			return past && drag?.past !== true
				? next.evolve({ overdrag: true }).run(ClearOverdrag.make())
				: next
		},
		Asked: ($, { count }) => {
			const { min, max } = $.props
			const next = $.emit(JumpResizeEvents.Resized({ count: Math.max(min, Math.min(count, max)) }))
			return count < min || count > max
				? next.evolve({ overdrag: true }).run(ClearOverdrag.make())
				: next
		},
		ClearedOverdrag: ($) => $.evolve({ overdrag: false }),
	},
	view: (h, model) => {
		const { label, min, max, shown, columns } = h.props
		const nudged = (rows: number) =>
			ResizeMessage.Asked({ count: jumpTarget(shown, rows, columns) })
		return Tooltip(h, {
			key: 'resize',
			text: model.drag === null ? label : null,
			trigger: h.button
				.attrs({
					type: 'button',
					role: 'separator',
					'aria-orientation': 'horizontal',
					'aria-label': label,
					'aria-valuemin': String(min),
					'aria-valuemax': String(max),
					'aria-valuenow': String(shown),
				})
				.class(
					'absolute inset-x-0 top-full mx-auto flex h-6 w-1/3 cursor-ns-resize touch-none select-none items-center justify-center border-none bg-transparent p-0',
				)
				.onMount(
					DragDivider({ stepRem: 5.75 }).pipe(Mount.map((rows) => ResizeMessage.Dragged({ rows }))),
				)
				.on(
					'keydown',
					({ key }) => {
						switch (key) {
							case 'ArrowUp':
								return nudged(-1)
							case 'ArrowDown':
								return nudged(1)
							case 'Home':
								return ResizeMessage.Asked({ count: min })
							case 'End':
								return ResizeMessage.Asked({ count: max })
							default:
								return undefined
						}
					},
					{ preventDefault: true },
				)
				.children(
					h.div
						.class('flex flex-col gap-0.5')
						.children(
							['top', 'bottom'].map((line) =>
								h.span
									.key(line)
									.class('h-px w-6 transition-colors', model.overdrag ? 'bg-red' : 'bg-secondary'),
							),
						),
				),
		})
	},
})

/** What Jump in reads beside the library's cards. */
export interface JumpInState extends LibraryMenuState {
	/** Modrinth's Minecraft versions, newest first; empty until they are known. */
	readonly gameVersions: ReadonlyArray<string>
	/** The answer of a server's last ping, or undefined while the first is out. */
	readonly serverOf: (instanceId: string, address: string) => JumpServerState | undefined
	/** The key of the world started from here, by its instance's id. */
	readonly startedWorlds: Readonly<Record<string, { readonly key: string }>>
	readonly columns: number
	readonly kept: number | undefined
}

/** Home's cards of what to play next: worlds and servers played lately, and instances. */
export const JumpIn = (
	h: Html.H<LibraryMessage>,
	state: JumpInState,
	items: ReadonlyArray<JumpItem>,
) => {
	const t = state.intl.formatMessage
	const range = jumpRange(items.length, state.columns, state.kept)
	return Accordion(h, {
		key: 'jump-in',
		props: {
			openByDefault: true,
			hasTitle: true,
			overflowVisible: true,
			buttonClass:
				'group flex w-fit cursor-pointer items-center border-0 bg-transparent p-0 text-left',
			contentClass: 'pt-3',
		},
		slots: {
			title: h.span
				.class('mr-1 flex items-center gap-1 text-2xl font-semibold text-contrast')
				.children(t(messages.title)),
			body: TransitionGroup(h, {
				key: 'cards',
				props: { name: 'jump-in-item' },
				view: (cards) =>
					h.div
						.class('relative grid w-full grid-cols-[repeat(auto-fill,minmax(670px,1fr))] gap-3')
						.onMount(
							MeasureJumpColumns({}).pipe(
								Mount.map((columns) => LibraryMessage.MeasuredJumpIn({ columns })),
							),
						)
						.children(
							items.slice(0, range.shown).map((item) =>
								cards.el(
									h.div
										.key(
											item._tag === 'World'
												? `${item.instance.id}:${item.recent.world.key}`
												: item.instance.id,
										)
										.class('jump-in-item min-w-0')
										.children(
											item._tag === 'World'
												? worldCard(h, state, item.instance, item.recent)
												: instanceCard(h, state, item.instance),
										),
								),
							),
							range.max > range.min &&
								JumpResize(h, {
									key: 'resize',
									props: {
										label: t(messages.resize),
										min: range.min,
										max: range.max,
										shown: range.shown,
										columns: state.columns,
									},
									onEmit: { Resized: ({ count }) => LibraryMessage.ResizedJumpIn({ count }) },
								}),
						),
			}),
		},
	})
}

/** The frame both kinds of card share: a link over the card, its columns, and its two menus. */
const card = <R>(
	h: Html.H<LibraryMessage>,
	{ intl, menu }: JumpInState,
	options: {
		readonly key: string
		readonly href: string | undefined
		readonly open: string
		readonly fresh?: boolean
		/** How far the card gives way under a press, and how much a hover lights it. */
		readonly feel: string
		readonly menuLabel: string
		/** The right-click menu, Play or Stop first. The button beside Play offers the others. */
		readonly options: ReadonlyArray<ActionMenuOption<LibraryMessage>>
		readonly children: View.Content<LibraryMessage, R>
		readonly play: View.Content<LibraryMessage, R>
	},
) => {
	const { key, href } = options
	const moreKey = `more:${key}`
	const moreLabel = intl.formatMessage(messages.moreOptions)
	const more = options.options
		.slice(1)
		.map((option, index) => (index === 0 ? { ...option, divided: false } : option))
	return ActionMenu(h, {
		key: `menu:${key}`,
		label: options.menuLabel,
		open: menu === key,
		onOpenChange: (open) => LibraryMessage.ToggledMenu({ id: key, open }),
		options: options.options,
		align: 'start',
		view: ({ context }) =>
			context(h.div.class('min-w-0 outline-none').attr('tabindex', '-1')).children(
				SmartClickable(h, {
					class: options.feel,
					clickable:
						href === undefined
							? undefined
							: h.a.class('rounded-[20px]').attrs({ href, 'aria-label': options.open }),
					children: [
						h.div
							.class(
								'smart-clickable:highlight-on-hover grid min-h-20 grid-cols-[auto_minmax(0,3fr)_minmax(0,4fr)_auto] items-center gap-2 rounded-[20px] border border-solid border-surface-4 p-3 transition-[filter] ease-out has-[[data-no-card-click]:hover]:[--hover-brightness:1]',
								options.fresh === true ? 'border-dashed bg-surface-2' : 'bg-surface-3',
							)
							.children(
								options.children,
								h.div
									.attr('data-no-card-click', '')
									.class('smart-clickable:allow-pointer-events flex justify-end gap-1')
									.children(
										options.play,
										ActionMenu(h, {
											key: moreKey,
											label: moreLabel,
											open: menu === moreKey,
											onOpenChange: (open) => LibraryMessage.ToggledMenu({ id: moreKey, open }),
											options: more,
											view: ({ button }) =>
												Tooltip(h, {
													key: moreKey,
													text: menu === moreKey ? null : moreLabel,
													trigger: button(
														IconButton(h, { label: moreLabel, type: 'quiet', size: 'lg' }),
													).children(MoreVerticalIcon(h).attr('aria-hidden', 'true')),
												}),
										}),
									),
							),
					],
				}),
			),
	})
}

/** Play, or Stop while the game runs. `reason` says on hover why Play is off or may not work. */
const playButton = (
	h: Html.H<LibraryMessage>,
	{ intl }: JumpInState,
	options: {
		readonly key: string
		readonly stop: LibraryMessage | undefined
		readonly play: LibraryMessage
		readonly disabled: boolean
		readonly waiting: boolean
		readonly installing?: boolean
		readonly reason: string | undefined
	},
) => {
	const t = intl.formatMessage
	if (options.stop !== undefined)
		return Button(h, { type: 'colored', color: 'red', size: 'lg' })
			.on('click', options.stop)
			.children(StopCircleIcon(h).attr('aria-hidden', 'true'), t(commonMessages.stopButton))
	const button = Button(h, {
		type: 'colored',
		color: 'brand',
		size: 'lg',
		disabled: options.disabled,
	})
		.on('click', options.play)
		.children(
			(options.waiting ? SpinnerIcon(h) : PlayIcon(h)).attr('aria-hidden', 'true'),
			t(options.installing === true ? commonMessages.installingLabel : commonMessages.playButton),
		)
	if (options.reason === undefined) return button
	const tip = { key: `play:${options.key}`, text: options.reason, trigger: button }
	// A disabled button hears no pointer, so its tip hangs on what is around it.
	return options.disabled ? HoverTip(h, { ...tip, labelled: false }) : Tooltip(h, tip)
}

const nameClass = 'truncate text-lg font-semibold text-contrast'
const aboutClass = 'flex min-w-0 items-center gap-1.5 text-base text-secondary'

/** "2 hours ago", with the whole date on hover. */
const playedAgo = (h: Html.H<LibraryMessage>, intl: VIntl, key: string, at: number) =>
	HoverTip(h, {
		key: `played:${key}`,
		text: formatDateTime(intl, at, { timeStyle: 'short', dateStyle: 'long' }),
		labelled: false,
		trigger: h.span
			.class('smart-clickable:allow-pointer-events w-fit shrink-0 cursor-help')
			.children(
				formatRelativeTime(at, new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' })),
			),
	})

const instanceCard = (h: Html.H<LibraryMessage>, state: JumpInState, instance: Instance) => {
	const { intl } = state
	const t = intl.formatMessage
	const { id, name } = instance
	const key = `jump:${id}`
	const playing = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const installing = isInstalling(instance)
	const fresh = instance.lastPlayed === null
	const menuKey = state.menu === `more:${key}` ? `more:${key}` : key
	return card(h, state, {
		key,
		open: t(libraryMessages.openWithName, { name }),
		href: installing ? undefined : AppRoute.InstanceContent.href({ params: { id } }),
		fresh,
		feel: '[--active-scale:0.99] [--hover-brightness:1.1]',
		menuLabel: t(libraryMessages.instanceActions),
		options: instanceMenu(state, menuKey, null, instance),
		children: h.div.class('contents').children(
			InstanceIcon(h, {
				key: `icon:${key}`,
				props: {
					instanceId: id,
					name: '',
					iconPath: instance.iconPath,
					size: '56px',
					noShadow: true,
					class: '!rounded-[14px]',
				},
			}),
			h.div
				.class('col-span-2 flex h-full min-w-0 flex-col justify-center gap-1')
				.children(
					h.div
						.class('flex min-w-0 items-center gap-1.5')
						.children(
							h.div.class(nameClass).children(name),
							fresh &&
								TagItem(h)
									.class('!border-green !bg-bg-green !px-2 !font-medium !text-green')
									.children(
										SparklesIcon(h).attr('aria-hidden', 'true'),
										t(libraryMessages.newInstance),
									),
						),
					h.div
						.class(aboutClass)
						.children(
							h.span
								.class('truncate')
								.children(
									instance.loader === 'vanilla'
										? `Minecraft ${instance.gameVersion}`
										: loaderLabel(instance),
								),
							BulletDivider(h).class('shrink-0'),
							instance.lastPlayed === null
								? h.span.class('shrink-0').children(t(messages.neverPlayed))
								: playedAgo(h, intl, key, instance.lastPlayed.epochMilliseconds),
						),
				),
		),
		play: playButton(h, state, {
			key,
			stop: playing ? LibraryMessage.ClickedStop({ instanceId: id }) : undefined,
			play: LibraryMessage.ClickedPlay({ instanceId: id }),
			disabled: starting || instance.installStage !== 'installed',
			waiting: starting || installing,
			installing,
			reason: undefined,
		}),
	})
}

const worldCard = (
	h: Html.H<LibraryMessage>,
	state: JumpInState,
	instance: Instance,
	recent: RecentWithIcon,
) => {
	const { intl } = state
	const t = intl.formatMessage
	const { id } = instance
	const { world, iconUrl } = recent
	const { kind } = world
	const key = `jump:${id}:${world.key}`
	const running = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const started = state.startedWorlds[id]?.key === world.key
	const server = kind._tag === 'Server' ? state.serverOf(id, kind.address) : undefined
	const supported = canQuickPlay(state.gameVersions, instance.gameVersion, kind._tag)
	const stop =
		running && (started || (kind._tag === 'Singleplayer' && kind.locked))
			? LibraryMessage.ClickedStop({ instanceId: id })
			: undefined
	const play = LibraryMessage.ClickedPlayWorld({ recent })
	const disabled = running || starting || !supported || instance.installStage !== 'installed'
	const reason = !supported
		? t(kind._tag === 'Server' ? messages.noServerQuickPlay : messages.noWorldQuickPlay)
		: running
			? t(messages.alreadyOpen)
			: server === undefined
				? undefined
				: server.status === null
					? t(messages.noContact)
					: isIncompatible(server)
						? t(messages.incompatibleServer)
						: undefined
	const options: ReadonlyArray<ActionMenuOption<LibraryMessage> | false> = [
		stop === undefined
			? {
					id: 'play',
					label: t(messages.playWorld),
					icon: PlayIcon,
					brand: true,
					disabled,
					tooltip: reason,
					onPick: play,
				}
			: {
					id: 'stop',
					label: t(commonMessages.stopButton),
					icon: StopCircleIcon,
					danger: true,
					onPick: stop,
				},
		{
			id: 'play-instance',
			label: t(messages.playInstance),
			icon: PlayIcon,
			divided: true,
			disabled: running || starting || instance.installStage !== 'installed',
			onPick: LibraryMessage.ClickedPlay({ instanceId: id }),
		},
		{
			id: 'open-instance',
			label: t(messages.viewInstance),
			icon: EyeIcon,
			href: AppRoute.InstanceContent.href({ params: { id } }),
		},
		kind._tag === 'Server' && {
			id: 'refresh',
			label: t(commonMessages.refreshButton),
			icon: UpdatedIcon,
			onPick: LibraryMessage.RefreshedJumpServers(),
		},
		kind._tag === 'Server' && {
			id: 'copy-address',
			label: t(messages.copyAddress),
			icon: ClipboardCopyIcon,
			onPick: LibraryMessage.CopiedAddress({ address: kind.address }),
		},
		kind._tag === 'Singleplayer' && {
			id: 'open-folder',
			label: t(commonMessages.openFolderButton),
			icon: FolderOpenIcon,
			onPick: LibraryMessage.OpenedWorldFolder({ instanceId: id, world: kind.path }),
		},
		{
			id: 'dont-show-on-home',
			label: t(messages.dontShowOnHome),
			icon: XIcon,
			divided: true,
			onPick: LibraryMessage.HidFromHome({ recent }),
		},
	]
	return card(h, state, {
		key,
		open: t(libraryMessages.openWithName, { name: world.name }),
		href: AppRoute.InstanceWorlds.href({ params: { id } }),
		feel: '[--active-scale:0.985] [--hover-brightness:1.25]',
		menuLabel: t(messages.worldActions),
		options: options.filter((option) => option !== false),
		children: h.div.class('contents').children(
			Avatar(h, {
				key: `icon:${key}`,
				props: {
					src:
						server?.status?.favicon ??
						iconUrl ??
						(kind._tag === 'Server' ? minecraftServerIcon : null),
					alt: '',
					size: '56px',
					noShadow: true,
					class: '!rounded-[14px]',
				},
			}),
			h.div.class('flex h-full min-w-0 flex-col justify-center gap-0.5').children(
				h.div.class('flex min-w-0 items-center gap-1.5').children(
					h.div.class(nameClass).children(world.name),
					kind._tag === 'Server' &&
						kind.source === 'userSynced' &&
						HoverTip(h, {
							key: 'synced',
							text: t(messages.synced),
							trigger: h.span
								.class(
									'smart-clickable:allow-pointer-events inline-flex shrink-0 cursor-help items-center justify-center rounded-full border border-solid border-blue bg-highlight-blue px-2.5 py-1 text-blue',
								)
								.children(LinkIcon(h).class('size-5').attr('aria-hidden', 'true')),
						}),
					h.div
						.class(
							'flex shrink-0 items-center gap-1 whitespace-nowrap text-base font-semibold text-secondary',
						)
						.children(
							kind._tag === 'Singleplayer'
								? [small(h, UserIcon), t(commonMessages.singleplayerLabel)]
								: connection(h, intl, server),
						),
				),
				h.div.class(aboutClass).children(
					h.a
						.attrs({
							href: AppRoute.InstanceContent.href({ params: { id } }),
							'data-no-card-click': '',
						})
						.class(
							'smart-clickable:allow-pointer-events flex min-w-0 items-center gap-1 text-secondary no-underline hover:underline',
						)
						.children(
							InstanceIcon(h, {
								key: `instance-icon:${key}`,
								props: {
									instanceId: id,
									name: '',
									iconPath: instance.iconPath,
									size: '16px',
									noShadow: true,
									class: 'shrink-0',
								},
							}),
							h.span.class('truncate').children(instance.name),
						),
					BulletDivider(h).class('shrink-0'),
					world.lastPlayed !== null && playedAgo(h, intl, key, world.lastPlayed.epochMilliseconds),
				),
			),
			h.div
				.class(
					'flex min-w-0 items-center justify-center gap-1 text-center font-semibold',
					kind._tag === 'Singleplayer' && kind.hardcore ? 'text-red' : 'text-secondary',
				)
				.children(
					kind._tag === 'Server'
						? greeting(h, intl, server)
						: kind.hardcore
							? [small(h, SkullIcon), t(messages.hardcore)]
							: [small(h, GAME_MODE_ICONS[kind.gameMode]), t(messages[kind.gameMode])],
				),
		),
		play: playButton(h, state, {
			key,
			stop,
			play,
			disabled,
			waiting: starting && started,
			reason,
		}),
	})
}

const small = (h: Html.H<LibraryMessage>, icon: Icon) =>
	icon(h).class('size-4 shrink-0').attr('aria-hidden', 'true')

const loading = (h: Html.H<LibraryMessage>, intl: VIntl) => [
	SpinnerIcon(h).class('shrink-0').attr('aria-hidden', 'true'),
	intl.formatMessage(commonMessages.loadingLabel),
]

/** How well a server answers, and how many play on it. */
const connection = (
	h: Html.H<LibraryMessage>,
	intl: VIntl,
	server: JumpServerState | undefined,
): View.Children<LibraryMessage, never> => {
	const t = intl.formatMessage
	if (server === undefined) return loading(h, intl)
	const { status } = server
	if (status === null)
		return [
			NoSignalIcon(h).class('shrink-0 [stroke-width:3px]').attr('aria-hidden', 'true'),
			t(messages.offline),
		]
	if (isIncompatible(server))
		return [
			HoverTip(h, {
				key: 'incompatible',
				text: t(messages.incompatibleVersion, { version: status.version?.name ?? '' }),
				trigger: IssuesIcon(h)
					.class('smart-clickable:allow-pointer-events shrink-0 cursor-help text-orange')
					.attr('aria-hidden', 'true'),
			}),
		]
	const online = t(messages.playersOnline, {
		count: new Intl.NumberFormat(intl.locale).format(status.players?.online ?? 0),
	})
	const names = (status.players?.sample ?? []).map(({ name }) => name).join(', ')
	const signal = SignalIcon(h)
		.class('smart-clickable:allow-pointer-events shrink-0 [stroke-width:3px]')
		.style({ [`--_signal-${getPingLevel(status.ping ?? 0)}`]: 'var(--color-green)' })
		.attr('aria-hidden', 'true')
	return [
		status.ping === null
			? signal
			: HoverTip(h, { key: 'ping', text: `${status.ping}ms`, trigger: signal }),
		names === ''
			? h.span.children(online)
			: HoverTip(h, {
					key: 'players',
					text: names,
					labelled: false,
					trigger: h.span
						.class('smart-clickable:allow-pointer-events cursor-help')
						.children(online),
				}),
	]
}

/** The server's message of the day, or why there is none. */
const greeting = (
	h: Html.H<LibraryMessage>,
	intl: VIntl,
	server: JumpServerState | undefined,
): View.Children<LibraryMessage, never> => {
	if (server === undefined) return loading(h, intl)
	const plain = (text: string, color: string) =>
		h.div.class('font-minecraft font-normal leading-5', color).children(text)
	if (server.status === null) return [plain(intl.formatMessage(messages.cantConnect), 'text-red')]
	const runs = motdRuns(server.status.description)
	return [
		runs.length === 0
			? plain(intl.formatMessage(messages.minecraftServer), 'text-secondary')
			: Motd(h, runs),
	]
}
