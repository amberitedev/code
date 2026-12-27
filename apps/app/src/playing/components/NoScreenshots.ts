import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import CameraIcon from '@modrinth/assets/icons/camera.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActionFailed, PlayInstance } from '../commands.ts'
import { isPlaying } from '../instance.ts'
import { LaunchErrorModal } from './LaunchErrorModal.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'
import { recentInstances } from './QuickInstances.ts'

const messages = defineMessages({
	heading: { id: 'app.screenshots.empty-heading', defaultMessage: 'No screenshots yet' },
	howTo: {
		id: 'app.screenshots.empty-how-to',
		defaultMessage: 'Press <key>F2</key> in the game to take one.',
	},
	play: { id: 'app.screenshots.empty-play', defaultMessage: 'Play {instance}' },
})

const Message = UiSchema.TaggedEnum({
	ClickedPlay: { instanceId: Schema.String },
	Started: {},
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
})

/**
 * A screenshots page with nothing on it: how to take one, and with `everyInstance` a button that
 * plays the last instance. An instance's own page has its Play button above.
 */
export const NoScreenshots = Html.component({
	name: 'NoScreenshots',
	props: Schema.Struct({ everyInstance: Schema.Boolean }),
	model: Schema.Struct({
		minecraftRequired: Schema.Boolean,
		launchFailure: Schema.NullOr(ActionFailed),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: {
			query: LocalInstances,
			args: ({ props }) => (props.everyInstance ? {} : undefined),
		},
		hidden: { query: HiddenInstances, args: ({ props }) => (props.everyInstance ? {} : undefined) },
		processes: { query: Processes, args: ({ props }) => (props.everyInstance ? {} : undefined) },
	},
})
	.make({
		init: () => ({ minecraftRequired: false, launchFailure: null }),
		update: {
			ClickedPlay: ($, { instanceId }) =>
				$.run(
					PlayInstance.make({ instanceId, quickPlay: { _tag: 'None' } }).pipe(
						Command.match({
							onSuccess: () => Message.Started(),
							onFailure: (error) =>
								error._tag === 'MinecraftAccountRequired'
									? Message.NeededMinecraftAccount()
									: Message.FailedPlay({ failure: error }),
						}),
					),
				),
			Started: ($) => $.model,
			NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
			ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
			FailedPlay: ($, { failure }) => $.evolve({ launchFailure: () => failure }),
			ClosedLaunchError: ($) => $.evolve({ launchFailure: () => null }),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const { hidden, processes } = h.queries
			// Until the hidden ones are known, no name shows.
			const last =
				AsyncResult.isSuccess(hidden) && AsyncResult.isSuccess(processes)
					? recentInstances(h.queries).find(
							({ installStage, launchBlocked }) => installStage === 'installed' && !launchBlocked,
						)
					: undefined
			const playing =
				last !== undefined &&
				AsyncResult.isSuccess(processes) &&
				isPlaying(processes.value, last.id)
			const frame =
				'absolute aspect-video w-40 rounded-xl border border-solid border-surface-5 bg-surface-3'
			return h.div.class('flex items-center justify-center').children(
				EmptyState(h, {
					illustration: h.div
						.attr('aria-hidden', 'true')
						.class('relative mb-6 h-28 w-72')
						.children(
							h.div.class(frame, 'top-3 left-2 -rotate-8 opacity-50'),
							h.div.class(frame, 'top-3 right-2 rotate-8 opacity-50'),
							h.div
								.class(
									frame,
									'top-1 left-1/2 flex -translate-x-1/2 items-center justify-center shadow-card',
								)
								.children(CameraIcon(h).class('size-9 stroke-[1.5px] text-secondary')),
						),
					heading: intl.formatMessage(messages.heading),
					description: IntlFormatted(h, {
						intl,
						messageId: messages.howTo,
						tags: {
							key: (children) =>
								h.kbd
									.class(
										'mx-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-solid border-surface-5 bg-surface-4 px-1.5 text-sm font-semibold leading-4 text-contrast',
									)
									.children(children),
						},
					}),
					actions:
						last === undefined || playing
							? undefined
							: [
									Button(h, {
										type: 'colored',
										color: 'brand',
										size: 'lg',
										loading: h.isRunning(PlayInstance),
									})
										.class('max-w-full')
										.on('click', Message.ClickedPlay({ instanceId: last.id }))
										.children(
											PlayIcon(h).attr('aria-hidden', 'true'),
											h.span
												.class('min-w-0 truncate')
												.children(intl.formatMessage(messages.play, { instance: last.name })),
										),
								],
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
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LocalInstances.layer,
				HiddenInstances.layer,
				Processes.layer,
				PlayInstance.layer,
			),
		),
	)
