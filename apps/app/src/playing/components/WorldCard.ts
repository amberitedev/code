import './WorldCard.css'

import type { Instance } from '@amberite/contracts/engine'
import { getPingLevel } from '@amberite/shared/format'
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
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BlocksIcon from '@modrinth/assets/icons/blocks.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import LinkIcon from '@modrinth/assets/icons/link-2.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import NoSignalIcon from '@modrinth/assets/icons/no-signal.svg?view'
import PickaxeIcon from '@modrinth/assets/icons/pickaxe.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SignalIcon from '@modrinth/assets/icons/signal.svg?view'
import SkullIcon from '@modrinth/assets/icons/skull.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { canQuickPlay, isIncompatible, type JumpServerState } from '../jumpIn.ts'
import { Motd, motdRuns } from '../motd.ts'
import { type WorldWithIcon, worldName } from '../worlds.ts'
import type { Stop } from '../stop.ts'

const messages = defineMessages({
	moreOptions: { id: 'instance.worlds.more-options', defaultMessage: 'More options' },
	worldActions: { id: 'instance.worlds.actions.label', defaultMessage: 'World actions' },
	playWorld: { id: 'instance.worlds.play_world', defaultMessage: 'Play world' },
	instanceLocked: {
		id: 'instance.worlds.instance-locked',
		defaultMessage: 'This instance has been locked',
	},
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
	notPlayedYet: { id: 'app.world.world-item.not-played-yet', defaultMessage: 'Not played yet' },
	synced: { id: 'instance.worlds.synced_server', defaultMessage: 'Synced across instances' },
	managed: { id: 'instance.worlds.linked_server', defaultMessage: 'Managed by server project' },
	linkedToInstance: {
		id: 'instance.worlds.linked_to_instance',
		defaultMessage: 'Your server, linked to this instance',
	},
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

/** What a server project's own server says for being locked. */
export const managedByProject = messages.managed

const GAME_MODE_ICONS = {
	survival: PickaxeIcon,
	creative: BlocksIcon,
	adventure: CompassIcon,
	spectator: EyeIcon,
} as const

/** The one open menu of a list of cards: a card's `key`, or `more:` and it for its More button. */
export interface CardMenus<M> {
	readonly intl: VIntl
	readonly menu: string | null
	readonly onToggleMenu: (id: string, open: boolean) => M
}

/**
 * The frame of a world's, server's or instance's card: a link over the card when it leads
 * somewhere, its columns, and its two menus.
 */
export const card = <M, R>(
	h: Html.H<M>,
	{ intl, menu, onToggleMenu }: CardMenus<M>,
	options: {
		readonly key: string
		readonly href: string | undefined
		readonly open: string
		/** How far the card gives way under a press, and how much a hover lights it. */
		readonly feel: string
		readonly menuLabel: string
		/** The right-click menu, Play or Stop first. The button beside Play offers the others. */
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly highlighted?: boolean
		/** An instance nobody has played yet. */
		readonly fresh?: boolean
		readonly children: View.Content<M, R>
		readonly play: View.Content<M, R>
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
		onOpenChange: (open) => onToggleMenu(key, open),
		options: options.options,
		atPointer: true,
		view: ({ context }) =>
			context(h.div.class('min-w-0 outline-none').attr('tabindex', '-1')).children(
				SmartClickable(h, {
					class: options.feel,
					clickable:
						href === undefined
							? undefined
							: h.a.class('rounded-xl').attrs({ href, 'aria-label': options.open }),
					children: [
						h.div
							.class(
								'smart-clickable:highlight-on-hover grid min-h-20 grid-cols-[auto_minmax(0,3fr)_minmax(0,4fr)_auto] items-center gap-2 rounded-xl border border-surface-4 p-3 transition-[filter] ease-out has-[[data-no-card-click]:hover]:[--hover-brightness:1]',
								options.fresh === true ? 'border-dashed bg-surface-2' : 'border-solid bg-surface-3',
								options.highlighted === true && 'world-card-highlighted',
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
											onOpenChange: (open) => onToggleMenu(moreKey, open),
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
export const playButton = <M>(
	h: Html.H<M>,
	intl: VIntl,
	options: {
		readonly key: string
		readonly stop: Stop<M> | undefined
		readonly play: M
		readonly disabled: boolean
		readonly waiting: boolean
		readonly installing?: boolean
		readonly reason: string | undefined
	},
) => {
	const t = intl.formatMessage
	const { stop } = options
	if (stop !== undefined)
		return Button(h, { type: 'colored', color: 'red', size: 'lg', disabled: stop.disabled })
			.on('click', stop.onPick)
			.children(StopCircleIcon(h).attr('aria-hidden', 'true'), stop.label)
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

export const nameClass = 'truncate text-lg font-semibold text-contrast'
export const aboutClass = 'flex min-w-0 items-center gap-1.5 text-base text-secondary'

/** "2 hours ago", with the whole date on hover. */
export const playedAgo = <M>(h: Html.H<M>, intl: VIntl, key: string, at: number) =>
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

/** The instance a world's card plays, and what its game does now. */
export interface WorldPlay<M> {
	readonly instance: Instance
	/** Modrinth's Minecraft versions, newest first; empty until they are known. */
	readonly gameVersions: ReadonlyArray<string>
	readonly starting: boolean
	/** Whether the game was started into this world. */
	readonly started: boolean
	readonly play: M
	/** Undefined while no game of the instance runs. */
	readonly stop: Stop<M> | undefined
}

/** A server on the account's Core that follows the instance. */
export interface WorldLink {
	readonly serverId: string
	/** In place of the server's greeting, such as while it takes an update. */
	readonly note: { readonly text: string; readonly tone: 'blue' | 'orange' | 'red' } | undefined
	/** Why players on the internet can't join it. */
	readonly unreachable: string | undefined
}

/** A world or server as a row: what it is, how its server answers, Play or Stop, and its menus. */
export const worldCard = <M>(
	h: Html.H<M>,
	menus: CardMenus<M>,
	options: {
		readonly key: string
		readonly world: WorldWithIcon
		/** The answer to its last ping, or undefined while one is out. */
		readonly server: JumpServerState | undefined
		readonly play: WorldPlay<M>
		readonly href?: string | undefined
		readonly open: string
		/** Names the instance too, for a list of more than one's worlds. */
		readonly showInstance?: boolean
		readonly highlighted?: boolean
		readonly managed?: boolean
		readonly link?: WorldLink | undefined
		/** The menu after Play. */
		readonly options: ReadonlyArray<ActionMenuOption<M>>
	},
) => {
	const { intl } = menus
	const t = intl.formatMessage
	const { key, world, server, link } = options
	const { kind } = world
	const { instance, starting, started, gameVersions, play } = options.play
	const running = options.play.stop !== undefined
	const locked = kind._tag === 'Singleplayer' && kind.locked
	const supported = canQuickPlay(gameVersions, instance.gameVersion, kind._tag)
	const stop = (started || locked) && !starting ? options.play.stop : undefined
	const playingOther = running && !started
	const disabled =
		instance.launchBlocked ||
		playingOther ||
		starting ||
		!supported ||
		instance.installStage !== 'installed'
	const serverReason =
		server === undefined
			? undefined
			: server.status === null
				? messages.noContact
				: isIncompatible(server)
					? messages.incompatibleServer
					: undefined
	const why = instance.launchBlocked
		? messages.instanceLocked
		: !supported
			? kind._tag === 'Server'
				? messages.noServerQuickPlay
				: messages.noWorldQuickPlay
			: playingOther || locked
				? messages.alreadyOpen
				: serverReason
	const reason = why && t(why)
	return card(h, menus, {
		key,
		open: options.open,
		href: options.href,
		feel: '[--active-scale:0.985] [--hover-brightness:1.25]',
		menuLabel: t(messages.worldActions),
		highlighted: options.highlighted === true,
		options: [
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
						...stop,
						id: 'stop',
						icon: StopCircleIcon,
						danger: true,
					},
			...options.options.map((option, index) =>
				index === 0 ? { ...option, divided: true } : option,
			),
		],
		children: h.div.class('contents').children(
			Avatar(h, {
				key: `icon:${key}`,
				props: {
					src: server?.status?.favicon ?? world.iconUrl,
					alt: '',
					size: '56px',
					noShadow: true,
					class: '!rounded-lg',
				},
			}),
			h.div.class('flex h-full min-w-0 flex-col justify-center gap-0.5').children(
				h.div.class('flex min-w-0 items-center gap-1.5').children(
					h.div.class(nameClass).children(worldName(world)),
					options.managed === true &&
						HoverTip(h, {
							key: `managed:${key}`,
							text: t(messages.managed),
							trigger: TagItem(h)
								.class('border-blue bg-highlight-blue text-xs')
								.style({ '--_color': 'var(--color-blue)' })
								.children(LockIcon(h).class('!size-5').attr('aria-hidden', 'true')),
						}),
					link !== undefined
						? linkBadge(h, `linked:${key}`, t(messages.linkedToInstance))
						: kind._tag === 'Server' &&
								kind.source === 'userSynced' &&
								linkBadge(h, `synced:${key}`, t(messages.synced)),
					h.div
						.class(
							'flex shrink-0 items-center gap-1 whitespace-nowrap text-base font-semibold text-secondary',
						)
						.children(
							kind._tag === 'Singleplayer'
								? [small(h, UserIcon), t(commonMessages.singleplayerLabel)]
								: connection(h, intl, key, server, link?.unreachable),
						),
				),
				h.div.class(aboutClass).children(
					options.showInstance === true && [
						h.a
							.attrs({
								href: AppRoute.InstanceContent.href({ params: { id: instance.id } }),
								'data-no-card-click': '',
							})
							.class(
								'smart-clickable:allow-pointer-events flex min-w-0 items-center gap-1 text-secondary no-underline hover:underline',
							)
							.children(
								InstanceIcon(h, {
									key: `instance-icon:${key}`,
									props: {
										instanceId: instance.id,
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
					],
					world.lastPlayed === null
						? h.span.class('shrink-0').children(t(messages.notPlayedYet))
						: playedAgo(h, intl, key, world.lastPlayed.epochMilliseconds),
				),
			),
			h.div
				.class(
					'flex min-w-0 items-center justify-center gap-1 text-center font-semibold',
					kind._tag === 'Singleplayer' && kind.hardcore ? 'text-red' : 'text-secondary',
				)
				.children(
					link?.note !== undefined
						? h.span.class(noteColors[link.note.tone]).children(link.note.text)
						: kind._tag === 'Server'
							? greeting(h, intl, server)
							: kind.hardcore
								? [small(h, SkullIcon), t(messages.hardcore)]
								: [small(h, GAME_MODE_ICONS[kind.gameMode]), t(messages[kind.gameMode])],
				),
		),
		play: playButton(h, intl, { key, stop, play, disabled, waiting: starting && started, reason }),
	})
}

const noteColors = { blue: 'text-blue', orange: 'text-orange', red: 'text-red' } as const

const linkBadge = <M>(h: Html.H<M>, key: string, text: string) =>
	HoverTip(h, {
		key,
		text,
		trigger: h.span
			.class(
				'smart-clickable:allow-pointer-events inline-flex shrink-0 cursor-help items-center justify-center rounded-full border border-solid border-blue bg-highlight-blue px-2.5 py-1 text-blue',
			)
			.children(LinkIcon(h).class('size-5').attr('aria-hidden', 'true')),
	})

const small = <M>(h: Html.H<M>, icon: Icon) =>
	icon(h).class('size-4 shrink-0').attr('aria-hidden', 'true')

const loading = <M>(h: Html.H<M>, intl: VIntl) => [
	SpinnerIcon(h).class('shrink-0').attr('aria-hidden', 'true'),
	intl.formatMessage(commonMessages.loadingLabel),
]

/** How well a server answers, and how many play on it. */
const connection = <M>(
	h: Html.H<M>,
	intl: VIntl,
	key: string,
	server: JumpServerState | undefined,
	unreachable: string | undefined,
): View.Children<M, never> => {
	const t = intl.formatMessage
	if (server === undefined) return loading(h, intl)
	const { status } = server
	if (status === null)
		return [
			NoSignalIcon(h).class('shrink-0 [stroke-width:3px]').attr('aria-hidden', 'true'),
			t(messages.offline),
		]
	const issue = (text: string) =>
		HoverTip(h, {
			key: `issue:${key}`,
			text,
			trigger: IssuesIcon(h)
				.class('smart-clickable:allow-pointer-events shrink-0 cursor-help text-orange')
				.attr('aria-hidden', 'true'),
		})
	if (isIncompatible(server))
		return [issue(t(messages.incompatibleVersion, { version: status.version?.name ?? '' }))]
	const online = t(messages.playersOnline, {
		count: new Intl.NumberFormat(intl.locale).format(status.players?.online ?? 0),
	})
	const names = (status.players?.sample ?? []).map(({ name }) => name).join('\n')
	const signal = SignalIcon(h)
		.class('smart-clickable:allow-pointer-events shrink-0 [stroke-width:3px]')
		.style({ [`--_signal-${getPingLevel(status.ping ?? 0)}`]: 'var(--color-green)' })
		.attr('aria-hidden', 'true')
	return [
		unreachable !== undefined
			? issue(unreachable)
			: status.ping === null
				? signal
				: HoverTip(h, { key: `ping:${key}`, text: `${status.ping}ms`, trigger: signal }),
		names === ''
			? h.span.children(online)
			: HoverTip(h, {
					key: `players:${key}`,
					text: names,
					labelled: false,
					trigger: h.span
						.class('smart-clickable:allow-pointer-events cursor-help')
						.children(online),
				}),
	]
}

/** The server's message of the day, or why there is none. */
const greeting = <M>(
	h: Html.H<M>,
	intl: VIntl,
	server: JumpServerState | undefined,
): View.Children<M, never> => {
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
