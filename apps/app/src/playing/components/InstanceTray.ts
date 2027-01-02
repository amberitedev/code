import { Crashes } from '@amberite/client-runtime/queries/playing/Crashes'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import type { GameCrash, Process } from '@amberite/contracts/engine'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import OnlineIndicatorIcon from '@modrinth/assets/icons/online-indicator.svg?view'
import StarIcon from '@modrinth/assets/icons/star.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { AppRoute } from '../../routes.ts'
import { DismissCrash, StopInstance } from '../commands.ts'
import { latestStart, primaryKey, type TrayKey, trayKeys } from '../tray.ts'
import { stopOf } from '../stop.ts'

const messages = defineMessages({
	viewInstance: { id: 'app.action-bar.view-instance', defaultMessage: 'View instance' },
	showMore: {
		id: 'app.action-bar.show-more-running-instances',
		defaultMessage: 'Show more running instances',
	},
	hideMore: {
		id: 'app.action-bar.hide-more-running-instances',
		defaultMessage: 'Hide more running instances',
	},
	primary: { id: 'app.action-bar.primary-instance', defaultMessage: 'Primary instance' },
	makePrimary: {
		id: 'app.action-bar.make-primary-instance',
		defaultMessage: 'Make primary instance',
	},
	viewLogs: { id: 'app.action-bar.view-logs', defaultMessage: 'View logs' },
	noneRunning: {
		id: 'app.action-bar.no-instances-running',
		defaultMessage: 'No instances running',
	},
	crashed: { id: 'app.action-bar.crashed', defaultMessage: 'Crashed' },
	dismiss: { id: 'app.action-bar.dismiss-crash', defaultMessage: 'Dismiss' },
})

const Chosen = Schema.Struct({ id: Schema.String, latestStart: Schema.Number })

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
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

const keysOf = ({
	processes,
	crashes,
}: {
	readonly processes: AsyncResult.AsyncResult<ReadonlyArray<Process>, unknown>
	readonly crashes: AsyncResult.AsyncResult<ReadonlyArray<GameCrash>, unknown>
}) =>
	trayKeys(
		AsyncResult.isSuccess(processes) ? processes.value : [],
		AsyncResult.isSuccess(crashes) ? crashes.value : [],
	)

/**
 * The title bar's running games and crashes. The primary one shows its name, stop and logs; with
 * more than one, a menu lists them all and picks which is primary.
 */
export const InstanceTrayNoDeps = Html.component({
	name: 'InstanceTray',
	model: Schema.Struct({ open: Schema.Boolean, chosen: Schema.NullOr(Chosen) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		processes: { query: Processes, args: () => ({}) },
		crashes: { query: Crashes, args: () => ({}) },
	},
}).make({
	init: () => ({ open: false, chosen: null }),
	update: {
		RequestedOpen: ($) => $.evolve({ open: true }),
		RequestedClose: ($) => $.evolve({ open: false }),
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
	// The menu goes once it would list one, and must not come back open.
	subscriptions: ({ model, queries }) => [
		model.open &&
			keysOf(queries).length < 2 &&
			Subscription.make('alone', Stream.make(Message.RequestedClose())),
	],
	view: (h, { open, chosen }) => {
		const { formatMessage } = h.reads.intl
		const processes = AsyncResult.getOrElse(h.queries.processes, () => [])
		const keys = keysOf(h.queries)
		const primary = primaryKey(keys, chosen)

		const indicator = (key: TrayKey) =>
			key.crashed ? TriangleAlertIcon(h).class('size-[18px] text-red') : OnlineIndicatorIcon(h)
		const crashed = (key: TrayKey) =>
			key.crashed && h.span.class('text-red').children(formatMessage(messages.crashed))
		const actions = (key: TrayKey) => {
			const { instanceId } = key
			const stop = key.crashed
				? undefined
				: stopOf(h.reads.intl, processes, instanceId, (force) =>
						Message.ClickedStop({ instanceId, force }),
					)
			const end = stop?.label ?? formatMessage(messages.dismiss)
			const logs = formatMessage(messages.viewLogs)
			return [
				Tooltip(h, {
					key: `end:${key.id}`,
					text: end,
					trigger: h.button
						.attrs({ type: 'button', 'aria-label': end, disabled: stop?.disabled ? '' : undefined })
						.class('active:scale-95 disabled:opacity-50 flex')
						.on('click', stop?.onPick ?? Message.ClickedDismiss({ instanceId }))
						.children(
							stop
								? StopCircleIcon(h).class('text-red size-5')
								: XIcon(h).class('text-secondary size-5'),
						),
				}),
				Tooltip(h, {
					key: `logs:${key.id}`,
					text: logs,
					trigger: h.button
						.attrs({ type: 'button', 'aria-label': logs })
						.class('active:scale-95 flex')
						.on('click', Message.ClickedLogs({ instanceId }))
						.children(TerminalSquareIcon(h).class('text-secondary size-5')),
				}),
			]
		}
		const row = (key: TrayKey) => {
			const isPrimary = key.id === primary?.id
			// Not `disabled`: a disabled button gets no pointer events, so its tooltip would not show.
			const pick = h.button
				.attrs({ type: 'button', 'aria-disabled': isPrimary ? 'true' : undefined })
				.class(
					'flex flex-grow items-center gap-2',
					isPrimary ? 'cursor-default' : 'active:scale-95 transition-transform',
				)
				.children(
					indicator(key),
					h.span
						.class('mr-auto text-contrast flex items-center gap-2')
						.children(key.name, crashed(key), isPrimary && StarIcon(h).class('text-orange')),
				)
			return h.div
				.key(key.id)
				.class('flex w-full items-center gap-2 rounded-lg bg-surface-4 p-2 text-sm')
				.children(
					Tooltip(h, {
						key: `pick:${key.id}`,
						text: formatMessage(isPrimary ? messages.primary : messages.makePrimary),
						side: 'left',
						trigger: isPrimary
							? pick
							: pick.on('click', Message.Chose({ id: key.id, latestStart: latestStart(keys) })),
					}),
					...actions(key),
				)
		}
		const more = () => {
			const label = formatMessage(open ? messages.hideMore : messages.showMore)
			return Popover(h, {
				key: 'more',
				props: { open, side: 'bottom', align: 'center', sideOffset: 8, collisionPadding: 8 },
				onEmit: {
					RequestedOpen: () => Message.RequestedOpen(),
					RequestedClose: () => Message.RequestedClose(),
					Settled: () => undefined,
				},
				view: (popover) =>
					h.span.class('contents').children(
						Tooltip(h, {
							key: 'toggle',
							text: label,
							trigger: popover
								.trigger({ element: IconButton(h, { label, type: 'quiet', size: 'xs' }) })
								.class('!size-6')
								.children(DropdownIcon(h).class(open && 'rotate-180')),
						}),
						popover.portal(h.div)?.children(
							popover
								.positioner(h.div.key('positioner').class('v-popper--theme-dropdown'))
								.children(
									popover
										.popup(
											h.div.class(
												'floating-menu v-popper__inner text-sm font-medium text-contrast outline-none',
											),
										)
										.attr('aria-label', formatMessage(messages.showMore))
										.children(
											h.div
												.class('flex w-[20rem] max-h-[24rem] flex-col gap-2 overflow-auto')
												.children(keys.map(row)),
											popover.arrow(
												h.div.class(
													'tooltip-arrow pointer-events-none size-2 border-0 border-b border-r border-solid border-surface-5 bg-surface-3',
												),
											),
										),
								),
						),
					),
			})
		}

		return h.div
			.class(
				'flex items-center gap-2 rounded-lg border border-solid border-surface-5 px-3 py-1.5 text-sm font-medium',
			)
			.children(
				primary === undefined
					? [
							h.span.key('dot').class('size-2 rounded-full bg-secondary'),
							h.span
								.key('idle')
								.class('text-secondary')
								.children(formatMessage(messages.noneRunning)),
						]
					: [
							indicator(primary).key(`indicator:${primary.id}`),
							h.div
								.key('name')
								.class('flex items-center gap-2 text-contrast')
								.children(
									Tooltip(h, {
										key: 'view',
										text: formatMessage(messages.viewInstance),
										trigger: h.a
											.attr(
												'href',
												AppRoute.InstanceContent.href({ params: { id: primary.instanceId } }),
											)
											.class('hover:underline')
											.children(primary.name),
									}),
									crashed(primary),
									keys.length > 1 && more(),
								),
							...actions(primary),
						],
			)
	},
})

export const InstanceTray = InstanceTrayNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(Processes.layer, Crashes.layer, StopInstance.layer, DismissCrash.layer),
	),
)
