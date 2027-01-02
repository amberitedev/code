import { Crashes } from '@amberite/client-runtime/queries/playing/Crashes'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Clock from 'effect/Clock'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { DismissCrash, StopInstance } from '../commands.ts'
import { stopOf } from '../stop.ts'
import { latestStart, leadKey, playtime, type TrayKey, trayKeys } from '../tray.ts'

const messages = defineMessages({
	notPlaying: { id: 'app.action-bar.not-playing', defaultMessage: 'Not playing' },
	viewInstance: { id: 'app.action-bar.view-instance', defaultMessage: 'View instance' },
	viewLogs: { id: 'app.action-bar.view-logs', defaultMessage: 'View logs' },
	stopInstance: { id: 'app.action-bar.stop-instance', defaultMessage: 'Stop instance' },
	show: { id: 'app.action-bar.show-instance', defaultMessage: 'Show {name}' },
	crashed: { id: 'app.action-bar.crashed', defaultMessage: 'Crashed' },
	dismiss: { id: 'app.action-bar.dismiss-crash', defaultMessage: 'Dismiss' },
	minutes: { id: 'app.action-bar.playtime-minutes', defaultMessage: '{minutes}m' },
	hours: { id: 'app.action-bar.playtime-hours', defaultMessage: '{hours}h {minutes}m' },
})

const Chosen = Schema.Struct({ id: Schema.String, latestStart: Schema.Number })

const Message = UiSchema.TaggedEnum({
	Ticked: { now: Schema.Number },
	Chose: Chosen.fields,
	ClickedStop: { instanceId: Schema.String, force: Schema.Boolean },
	ClickedDismiss: { instanceId: Schema.String },
	ClickedLogs: { instanceId: Schema.String },
	Finished: {},
	Failed: { reason: Schema.String },
})

const finished = Command.match({
	onSuccess: () => Message.Finished(),
	onFailure: (error: { readonly reason: string }) => Message.Failed({ reason: error.reason }),
})

/**
 * The title bar's running games and crashes. The newest, or the one the user picked, leads with its
 * name, playtime, logs and stop. The others are icons that show theirs on hover, and lead on a click.
 */
export const InstanceTrayNoDeps = Html.component({
	name: 'InstanceTray',
	model: Schema.Struct({ now: Schema.Number, chosen: Schema.NullOr(Chosen) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		processes: { query: Processes, args: () => ({}) },
		crashes: { query: Crashes, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
	},
}).make({
	init: () => ({ now: 0, chosen: null }),
	update: {
		Ticked: ($, { now }) => $.evolve({ now }),
		Chose: ($, { id, latestStart }) => $.evolve({ chosen: { id, latestStart } }),
		ClickedStop: ($, { instanceId, force }) =>
			$.run(StopInstance.make({ instanceId, force }).pipe(finished)),
		ClickedDismiss: ($, { instanceId }) => $.run(DismissCrash.make({ instanceId }).pipe(finished)),
		ClickedLogs: ($, { instanceId }) =>
			$.run(
				Router.push(AppRoute, {
					_tag: 'InstanceLogs',
					params: { id: instanceId },
					search: {},
				}).pipe(Command.asNoop),
			),
		Finished: ($) => $.model,
		Failed: ($, { reason }) =>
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
	},
	// Playtime shows whole minutes, so a minute tick is enough.
	subscriptions: ({ queries }) => [
		AsyncResult.getOrElse(queries.processes, () => []).length > 0 &&
			Subscription.make('clock', null, () =>
				Stream.tick('1 minute').pipe(
					Stream.mapEffect(() => Clock.currentTimeMillis),
					Stream.map((now) => Message.Ticked({ now })),
				),
			),
	],
	view: (h, { now, chosen }) => {
		const { formatMessage } = h.reads.intl
		const processes = AsyncResult.getOrElse(h.queries.processes, () => [])
		const crashes = AsyncResult.getOrElse(h.queries.crashes, () => [])
		const instances = new Map(
			AsyncResult.getOrElse(h.queries.instances, () => []).map((each) => [each.id, each]),
		)
		const keys = trayKeys(processes, crashes)
			// The engine keeps the crash of an instance that was deleted.
			.filter(
				({ crashed, instanceId }) =>
					!crashed || instances.has(instanceId) || !AsyncResult.isSuccess(h.queries.instances),
			)
			// A process and a crash keep the name from when the game started.
			.map((key) => ({ ...key, name: instances.get(key.instanceId)?.name ?? key.name }))
		const lead = leadKey(keys, chosen)
		const timeOf = (key: TrayKey) => {
			if (key.crashed) return null
			const time = playtime(key.at, now)
			return formatMessage(time.hours > 0 ? messages.hours : messages.minutes, time)
		}
		// The lead of a crash says so in words, so only the small ones get a red dot.
		const icon = (key: TrayKey, ring: string, dot = true) =>
			h.span.class('relative flex').children(
				InstanceIcon(h, {
					key: `icon:${key.id}`,
					props: {
						instanceId: key.instanceId,
						name: '',
						iconPath: instances.get(key.instanceId)?.iconPath ?? null,
						size: '24px',
						noShadow: true,
					},
				}),
				dot &&
					h.span.class(
						'absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2',
						ring,
						key.crashed ? 'bg-red' : 'bg-green',
					),
			)
		const crashed = h.span
			.class('flex items-center gap-1 font-semibold text-red')
			.children(TriangleAlertIcon(h).class('size-4'), formatMessage(messages.crashed))
		const endButton = ({ id, instanceId, crashed }: TrayKey) => {
			const stop = crashed
				? undefined
				: stopOf(
						h.reads.intl,
						processes,
						instanceId,
						(force) => Message.ClickedStop({ instanceId, force }),
						messages.stopInstance,
					)
			const label = stop?.label ?? formatMessage(messages.dismiss)
			return Tooltip(h, {
				key: `end:${id}`,
				text: label,
				trigger:
					stop === undefined
						? IconButton(h, { label, type: 'quiet', size: 'xs' })
								.on('click', Message.ClickedDismiss({ instanceId }))
								.children(XIcon(h))
						: IconButton(h, {
								label,
								type: 'quiet',
								color: 'red',
								interaction: 'filled',
								size: 'xs',
								disabled: stop.disabled,
							})
								.class('text-primary!')
								.on('click', stop.onPick)
								.children(StopCircleIcon(h)),
			})
		}

		return h.div
			.class(
				'flex items-center gap-0.5 rounded-xl border border-solid border-divider bg-surface-2 p-0.5 text-sm',
			)
			.children(
				lead === undefined
					? h.div
							.key('idle')
							.class('flex h-8 items-center gap-2 px-2.5 font-medium text-secondary')
							.children(
								h.span.class('size-2 rounded-full bg-secondary'),
								formatMessage(messages.notPlaying),
							)
					: [
							// The others sit left of the lead, the next newest closest to it.
							...keys
								.filter((key) => key !== lead)
								.toReversed()
								.map((key) => {
									const time = timeOf(key)
									return h.div
										.key(key.id)
										.class('group flex h-8 items-center rounded-lg hover:bg-surface-3')
										.children(
											Button(h, { type: 'quiet', size: 'sm', interaction: 'none' })
												.class('h-8! gap-2 px-1!')
												.attr('aria-label', formatMessage(messages.show, { name: key.name }))
												.on('click', Message.Chose({ id: key.id, latestStart: latestStart(keys) }))
												.children(
													icon(key, 'ring-surface-2 group-hover:ring-surface-3'),
													h.span
														.class(
															'hidden max-w-48 truncate font-semibold text-contrast group-hover:inline',
														)
														.children(key.name),
													time === null
														? h.span.class('hidden group-hover:flex').children(crashed)
														: h.span
																.class('hidden font-medium text-secondary group-hover:inline')
																.children(time),
												),
											h.div.class('hidden pr-0.5 group-hover:flex').children(endButton(key)),
										)
								}),
							h.div
								.key(`lead:${lead.id}`)
								.class('flex h-8 items-center gap-2 rounded-lg bg-surface-3 pl-1 pr-0.5')
								.children(
									icon(lead, 'ring-surface-3', !lead.crashed),
									Tooltip(h, {
										key: 'view',
										text: formatMessage(messages.viewInstance),
										trigger: h.a
											.attr(
												'href',
												AppRoute.InstanceContent.href({ params: { id: lead.instanceId } }),
											)
											.class('max-w-48 truncate font-semibold text-contrast hover:underline')
											.children(lead.name),
									}),
									lead.crashed
										? crashed
										: h.span
												.class('font-medium tabular-nums text-secondary')
												.children(timeOf(lead)),
									h.div.class('flex items-center').children(
										Tooltip(h, {
											key: 'logs',
											text: formatMessage(messages.viewLogs),
											trigger: IconButton(h, {
												label: formatMessage(messages.viewLogs),
												type: 'quiet',
												size: 'xs',
											})
												.on('click', Message.ClickedLogs({ instanceId: lead.instanceId }))
												.children(TerminalSquareIcon(h)),
										}),
										endButton(lead),
									),
								),
						],
			)
	},
})

export const InstanceTray = InstanceTrayNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			Processes.layer,
			Crashes.layer,
			LocalInstances.layer,
			StopInstance.layer,
			DismissCrash.layer,
		),
	),
)
