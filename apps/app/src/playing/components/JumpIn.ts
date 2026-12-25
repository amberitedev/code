import './JumpIn.css'

import type { Instance } from '@amberite/contracts/engine'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import type { ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { TransitionGroup } from '@amberite/ui/transition'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { playedProjectOf } from '../commands.ts'
import { isInstalling, isPlaying, loaderLabel } from '../instance.ts'
import {
	type JumpItem,
	jumpRange,
	type JumpServerState,
	jumpTarget,
	type RecentWithIcon,
} from '../jumpIn.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { messages as libraryMessages } from '../libraryText.ts'
import { worldId, worldName } from '../worlds.ts'
import { instanceMenu, type LibraryMenuState } from './LibraryCards.ts'
import { DragDivider } from './QuickInstances.ts'
import {
	aboutClass,
	card,
	type CardMenus,
	nameClass,
	playButton,
	playedAgo,
	worldCard,
} from './WorldCard.ts'

const messages = defineMessages({
	title: { id: 'app.home.jump-back-in.title', defaultMessage: 'Jump in' },
	resize: { id: 'app.home.jump-back-in.resize', defaultMessage: 'Drag to resize' },
	neverPlayed: { id: 'app.home.jump-back-in.never-played', defaultMessage: 'Never played' },
	newInstance: { id: 'button.new-instance', defaultMessage: 'New instance' },
	locked: {
		id: 'app.home.jump-back-in.instance-locked',
		defaultMessage: 'This instance has been locked',
	},
	viewInstance: { id: 'instance.worlds.view_instance', defaultMessage: 'View instance' },
	playInstance: { id: 'instance.worlds.play_instance', defaultMessage: 'Play instance' },
	copyAddress: { id: 'instance.worlds.copy_address', defaultMessage: 'Copy address' },
	createShortcut: { id: 'instance.worlds.create_shortcut', defaultMessage: 'Create shortcut' },
	dontShowOnHome: { id: 'instance.worlds.dont_show_on_home', defaultMessage: "Don't show on Home" },
})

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
												? worldRow(h, state, item.instance, item.recent)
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

const cardMenus = ({ intl, menu }: JumpInState): CardMenus<LibraryMessage> => ({
	intl,
	menu,
	onToggleMenu: (id, open) => LibraryMessage.ToggledMenu({ id, open }),
})

const instanceCard = (h: Html.H<LibraryMessage>, state: JumpInState, instance: Instance) => {
	const { intl } = state
	const t = intl.formatMessage
	const { id, name } = instance
	const key = `jump:${id}`
	const neverPlayed = instance.lastPlayed === null
	const playing = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const installing = isInstalling(instance)
	const projectId = playedProjectOf(instance.link)
	const play =
		projectId === null
			? LibraryMessage.ClickedPlay({ instanceId: id })
			: LibraryMessage.ClickedJoin({ instanceId: id, projectId })
	const menuKey = state.menu === `more:${key}` ? `more:${key}` : key
	return card(h, cardMenus(state), {
		key,
		open: t(libraryMessages.openWithName, { name }),
		href: installing ? undefined : AppRoute.InstanceContent.href({ params: { id } }),
		feel: '[--active-scale:0.99] [--hover-brightness:1.1]',
		fresh: neverPlayed,
		menuLabel: t(libraryMessages.instanceActions),
		options: instanceMenu(state, menuKey, null, instance, play),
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
							neverPlayed &&
								TagItem(h)
									.class('shrink-0 !border-green !bg-bg-green !px-2 !font-medium !text-green')
									.children(SparklesIcon(h).attr('aria-hidden', 'true'), t(messages.newInstance)),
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
		play: playButton(h, intl, {
			key,
			stop: playing ? LibraryMessage.ClickedStop({ instanceId: id }) : undefined,
			play,
			disabled: starting || instance.launchBlocked || instance.installStage !== 'installed',
			waiting: starting || installing,
			installing,
			reason: instance.launchBlocked ? t(messages.locked) : undefined,
		}),
	})
}

const worldRow = (
	h: Html.H<LibraryMessage>,
	state: JumpInState,
	instance: Instance,
	recent: RecentWithIcon,
) => {
	const t = state.intl.formatMessage
	const { id } = instance
	const { world, iconUrl } = recent
	const { kind } = world
	const running = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const options: ReadonlyArray<ActionMenuOption<LibraryMessage> | false> = [
		{
			id: 'play-instance',
			label: t(messages.playInstance),
			icon: PlayIcon,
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
			onPick: LibraryMessage.RefreshedJumpServer({ instanceId: id, address: kind.address }),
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
		!instance.launchBlocked && {
			id: 'create-shortcut',
			label: t(messages.createShortcut),
			icon: ExternalIcon,
			onPick: LibraryMessage.ClickedWorldShortcut({ recent }),
		},
	]
	return worldCard(h, cardMenus(state), {
		key: `jump:${id}:${world.key}`,
		world: { ...world, iconUrl },
		server: kind._tag === 'Server' ? state.serverOf(id, kind.address) : undefined,
		play: {
			instance,
			gameVersions: state.gameVersions,
			running,
			starting,
			started: state.startedWorlds[id]?.key === world.key,
			play: LibraryMessage.ClickedPlayWorld({ recent }),
			stop: LibraryMessage.ClickedStop({ instanceId: id }),
		},
		open: t(libraryMessages.openWithName, { name: worldName(world) }),
		href: AppRoute.InstanceWorlds.href({ params: { id }, search: { highlight: worldId(world) } }),
		showInstance: true,
		options: options.filter((option) => option !== false),
	})
}
