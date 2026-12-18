import { Desktop } from '@amberite/client-runtime/desktop'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { RecentWorld } from '@amberite/contracts/playing'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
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

import { AppRoute } from '../../routes.ts'
import { PlayInstance } from '../commands.ts'
import { isPlaying } from '../instance.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const messages = defineMessages({
	title: { id: 'app.home.jump-back-in', defaultMessage: 'Jump back in' },
	play: { id: 'app.home.jump-back-in.play', defaultMessage: 'Play' },
	playing: { id: 'app.home.jump-back-in.playing', defaultMessage: 'Playing' },
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
})

const LIMIT = 6

/** The worlds and servers played lately, with their icons as URLs the page can load, after each play. */
class RecentWorlds extends Query.StreamService<RecentWorlds>()('playing/RecentWorlds', {
	success: Schema.Array(
		Schema.Struct({ ...RecentWorld.fields, iconUrl: Schema.NullOr(Schema.String) }),
	),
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
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { reason: Schema.String },
	Started: {},
})

/** Home's row of recent worlds and servers, each one click from playing. Hidden when there are none. */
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
				}).pipe(
					Command.match({
						onSuccess: () => Message.Started(),
						onFailure: (error) =>
							error._tag === 'MinecraftAccountRequired'
								? Message.NeededMinecraftAccount()
								: Message.FailedPlay({ reason: error.reason }),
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
		const names = new Map(
			instances.value
				.filter((instance) => !instance.launchBlocked && !hiddenIds.has(instance.id))
				.map((instance) => [instance.id, instance.name]),
		)
		const shown = recent.value.filter(({ instanceId }) => names.has(instanceId))
		if (shown.length === 0) return h.div.class('contents')
		const running = AsyncResult.isSuccess(processes) ? processes.value : []
		const starting = AsyncResult.isSuccess(launching) ? launching.value : []
		return h.section.class('flex flex-col gap-3 px-6 pt-6').children(
			h.h2
				.class('m-0 text-2xl font-semibold text-contrast')
				.children(intl.formatMessage(messages.title)),
			h.div.class('grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3').children(
				shown.map((each) => {
					const key = `${each.instanceId}:${each.world.key}`
					const playing = isPlaying(running, each.instanceId)
					return h.div
						.key(key)
						.class(
							'flex items-center gap-3 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-3',
						)
						.children(
							Avatar(h, {
								key: `icon:${key}`,
								props: { src: each.iconUrl, alt: each.world.name, size: '48px', tintBy: key },
							}),
							h.div.class('flex min-w-0 flex-1 flex-col').children(
								h.div.class('truncate font-semibold text-contrast').children(each.world.name),
								h.a
									.attrs({
										href: AppRoute.InstanceWorlds.href({ params: { id: each.instanceId } }),
									})
									.class('truncate text-sm text-secondary hover:underline')
									.children(names.get(each.instanceId) ?? ''),
							),
							Button(h, {
								type: 'colored',
								color: 'brand',
								disabled: playing || starting.includes(each.instanceId),
							})
								.on('click', Message.ClickedPlay({ recent: each }))
								.children(
									PlayIcon(h),
									intl.formatMessage(playing ? messages.playing : messages.play),
								),
						)
				}),
			),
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
		),
	),
)
