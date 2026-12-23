import { Desktop } from '@amberite/client-runtime/desktop'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import type { Instance } from '@amberite/contracts/engine'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { RecentWorld } from '@amberite/contracts/playing'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { formatRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { type ActionFailed, PlayInstance, UseInstanceFolder } from '../commands.ts'
import { isInstalling, isPlaying, loaderLabel } from '../instance.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const messages = defineMessages({
	title: { id: 'app.home.jump-back-in.title', defaultMessage: 'Jump in' },
	neverPlayed: { id: 'app.home.jump-back-in.never-played', defaultMessage: 'Never played' },
	moreOptions: { id: 'app.home.jump-back-in.more-options', defaultMessage: 'More options' },
	viewInstance: { id: 'app.home.jump-back-in.view-instance', defaultMessage: 'View instance' },
	play: { id: 'app.home.jump-back-in.play', defaultMessage: 'Play' },
	playing: { id: 'app.home.jump-back-in.playing', defaultMessage: 'Playing' },
	couldNotOpenFolder: {
		id: 'app.home.jump-back-in.open-folder-failed',
		defaultMessage: 'Could not open the folder',
	},
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
})

const LIMIT = 6

const RecentWithIcon = Schema.Struct({
	...RecentWorld.fields,
	iconUrl: Schema.NullOr(Schema.String),
})

/** The worlds and servers played lately, with their icons as URLs the page can load, after each play. */
class RecentWorlds extends Query.StreamService<RecentWorlds>()('playing/RecentWorlds', {
	success: Schema.Array(RecentWithIcon),
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const urls = yield* FileUrls.FileUrls
			return () =>
				desktop.WatchRecentWorlds({ limit: LIMIT }).pipe(
					Stream.map((recent) =>
						recent.map((each) => ({
							...each,
							iconUrl:
								each.world.icon === null || /^(https?|data):/.test(each.world.icon)
									? each.world.icon
									: urls.url(each.world.icon),
						})),
					),
					Stream.tapError((error) => Effect.logWarning('Lost the recent worlds', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				)
		}),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedPlay: { recent: RecentWorld },
	ClickedPlayInstance: { instanceId: Schema.String },
	ClickedOpenFolder: { instanceId: Schema.String },
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { reason: Schema.String },
	FailedFolder: { reason: Schema.String },
	Started: {},
})

const playMatch = Command.match({
	onSuccess: () => Message.Started(),
	onFailure: (error: ActionFailed | MinecraftAccountRequired) =>
		error._tag === 'MinecraftAccountRequired'
			? Message.NeededMinecraftAccount()
			: Message.FailedPlay({ reason: error.reason }),
})

const MAX_ITEMS = 5
const MAX_NEVER_PLAYED = 3

type Item =
	| { readonly _tag: 'World'; readonly at: number; readonly recent: typeof RecentWithIcon.Type }
	| { readonly _tag: 'Instance'; readonly at: number; readonly instance: Instance }

/**
 * What Jump in offers, newest first: each instance once, as its latest world when that was played
 * after the instance itself, else as the instance. Few never-played instances make the cut.
 */
const jumpItems = (
	recent: ReadonlyArray<typeof RecentWithIcon.Type>,
	instances: ReadonlyArray<Instance>,
): ReadonlyArray<Item> => {
	const worlds = new Map<string, Item>()
	for (const each of recent) {
		if (!worlds.has(each.instanceId))
			worlds.set(each.instanceId, {
				_tag: 'World',
				at: each.world.lastPlayed?.epochMilliseconds ?? 0,
				recent: each,
			})
	}
	const items = instances.map((instance): Item => {
		const world = worlds.get(instance.id)
		const at = instance.lastPlayed?.epochMilliseconds
		return world !== undefined && (at === undefined || world.at > at)
			? world
			: { _tag: 'Instance', at: at ?? instance.created.epochMilliseconds, instance }
	})
	let fresh = 0
	return items
		.toSorted((a, b) => b.at - a.at)
		.filter((item) => {
			if (item._tag !== 'Instance' || item.instance.lastPlayed !== null) return true
			fresh += 1
			return fresh <= MAX_NEVER_PLAYED
		})
		.slice(0, MAX_ITEMS)
}

const cardClass =
	'card-shadow flex min-h-20 items-center rounded-xl border border-solid border-divider bg-surface-3 p-3'

/** Home's row of what to play next: worlds and servers played lately, and instances. Hidden when there are none. */
export const JumpBackInNoDeps = Html.component({
	name: 'JumpBackIn',
	model: Schema.Struct({ minecraftRequired: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		recent: { query: RecentWorlds, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
	},
}).make({
	init: () => ({ minecraftRequired: false }),
	update: {
		ClickedPlay: ($, { recent }) =>
			$.run(
				PlayInstance.make({
					instanceId: recent.instanceId,
					quickPlay:
						recent.world.kind._tag === 'Singleplayer'
							? { _tag: 'World', world: recent.world.kind.path }
							: { _tag: 'Server', address: recent.world.kind.address },
				}).pipe(playMatch),
			),
		ClickedPlayInstance: ($, { instanceId }) =>
			$.run(PlayInstance.make({ instanceId, quickPlay: { _tag: 'None' } }).pipe(playMatch)),
		ClickedOpenFolder: ($, { instanceId }) =>
			$.run(
				UseInstanceFolder.make({ instanceId, use: 'open' }).pipe(
					Command.match({
						onSuccess: () => Message.Started(),
						onFailure: (error) => Message.FailedFolder({ reason: error.reason }),
					}),
				),
			),
		Started: ($) => $.model,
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
		FailedFolder: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotOpenFolder),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { recent, instances, hidden, processes, launching } = h.queries
		if (
			!AsyncResult.isSuccess(recent) ||
			!AsyncResult.isSuccess(instances) ||
			!AsyncResult.isSuccess(hidden)
		)
			return h.div.class('contents')
		const hiddenIds = new Set(hidden.value)
		const shownInstances = instances.value.filter(
			(instance) => !instance.launchBlocked && !hiddenIds.has(instance.id),
		)
		const names = new Map(shownInstances.map((instance) => [instance.id, instance.name]))
		const items = jumpItems(
			recent.value.filter(({ instanceId }) => names.has(instanceId)),
			shownInstances,
		)
		if (items.length === 0) return h.div.class('contents')
		const running = AsyncResult.isSuccess(processes) ? processes.value : []
		const starting = AsyncResult.isSuccess(launching) ? launching.value : []
		const playButton = (instanceId: string, onClick: typeof Message.Type, installing = false) => {
			const playing = isPlaying(running, instanceId)
			return Button(h, {
				type: 'colored',
				color: 'brand',
				disabled: playing || installing || starting.includes(instanceId),
			})
				.on('click', onClick)
				.children(
					PlayIcon(h),
					intl.formatMessage(
						playing
							? messages.playing
							: installing
								? commonMessages.installingLabel
								: messages.play,
					),
				)
		}
		const moreMenu = (instance: Instance) =>
			FloatingMenu(h, {
				key: `more:${instance.id}`,
				props: {
					label: intl.formatMessage(messages.moreOptions),
					align: 'end',
					closeOnClick: true,
					class:
						'flex size-9 cursor-pointer items-center justify-center rounded-full border-none bg-transparent text-primary hover:bg-button-bg hover:text-contrast',
				},
				slots: {
					default: MoreVerticalIcon(h).class('size-5'),
					popper: h.div
						.attr('role', 'menu')
						.class('flex min-w-44 flex-col p-1')
						.children(
							h.a
								.attrs({
									role: 'menuitem',
									href: AppRoute.InstanceContent.href({ params: { id: instance.id } }),
								})
								.class(
									'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-primary no-underline hover:bg-surface-5 hover:text-contrast',
								)
								.children(EyeIcon(h).class('size-5'), intl.formatMessage(messages.viewInstance)),
							h.button
								.attrs({ type: 'button', role: 'menuitem' })
								.class(
									'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-surface-5 hover:text-contrast',
								)
								.on('click', Message.ClickedOpenFolder({ instanceId: instance.id }))
								.children(
									FolderOpenIcon(h).class('size-5'),
									intl.formatMessage(commonMessages.openFolderButton),
								),
						),
				},
			})
		const row = (item: Item) => {
			if (item._tag === 'Instance') {
				const { instance } = item
				const installing = isInstalling(instance)
				return h.div
					.key(`instance:${instance.id}`)
					.class('gap-2', cardClass)
					.children(
						InstanceIcon(h, {
							key: `icon:${instance.id}`,
							props: {
								instanceId: instance.id,
								name: instance.name,
								iconPath: instance.iconPath,
								size: '48px',
								class: '!rounded-lg',
							},
						}),
						h.div.class('flex min-w-0 flex-1 flex-col justify-center gap-1').children(
							h.a
								.attrs({ href: AppRoute.InstanceContent.href({ params: { id: instance.id } }) })
								.class('truncate text-base font-semibold text-contrast no-underline')
								.children(instance.name),
							h.div
								.class('flex items-center gap-1.5 text-sm text-secondary')
								.children(
									h.span.class('truncate').children(loaderLabel(instance)),
									BulletDivider(h).class('shrink-0'),
									h.span
										.class('shrink-0')
										.children(
											instance.lastPlayed === null
												? intl.formatMessage(messages.neverPlayed)
												: formatRelativeTime(
														item.at,
														new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' }),
													),
										),
								),
						),
						h.div
							.class('flex gap-1')
							.children(
								playButton(
									instance.id,
									Message.ClickedPlayInstance({ instanceId: instance.id }),
									installing,
								),
								moreMenu(instance),
							),
					)
			}
			const { recent: each } = item
			const key = `${each.instanceId}:${each.world.key}`
			return h.div
				.key(key)
				.class('gap-3', cardClass)
				.children(
					Avatar(h, {
						key: `icon:${key}`,
						props: { src: each.iconUrl, alt: each.world.name, size: '48px', tintBy: key },
					}),
					h.div.class('flex min-w-0 flex-1 flex-col').children(
						h.div.class('truncate font-semibold text-contrast').children(each.world.name),
						h.a
							.attrs({ href: AppRoute.InstanceWorlds.href({ params: { id: each.instanceId } }) })
							.class('truncate text-sm text-secondary hover:underline')
							.children(names.get(each.instanceId) ?? ''),
					),
					playButton(each.instanceId, Message.ClickedPlay({ recent: each })),
				)
		}
		// The negative margin leaves the 12px gap the old page had before the library.
		return h.section.class('-mb-3 px-6 pt-6').children(
			Accordion(h, {
				props: {
					openByDefault: true,
					hasTitle: true,
					buttonClass:
						'group mt-1 mb-3 flex w-fit cursor-pointer items-center border-0 bg-transparent p-0 text-left',
				},
				slots: {
					title: h.span
						.class('mr-1 flex items-center gap-1 text-2xl font-semibold leading-none text-contrast')
						.children(intl.formatMessage(messages.title)),
					body: h.div
						.class('grid grid-cols-[repeat(auto-fill,minmax(670px,1fr))] gap-3')
						.children(items.map(row)),
				},
			}),
			MinecraftRequiredModal(h, {
				key: 'minecraft-required',
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
		)
	},
})

export const JumpBackIn = JumpBackInNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			RecentWorlds.layer,
			LocalInstances.layer,
			HiddenInstances.layer,
			Processes.layer,
			Launching.layer,
			PlayInstance.layer,
			UseInstanceFolder.layer,
		),
	),
)
