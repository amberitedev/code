import './NotificationPanel.css'

import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import XCircleIcon from '@modrinth/assets/icons/x-circle.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	DEFAULT_AUTO_DISMISS_DELAY_MS,
	NotificationChange,
	Notifications,
	type WebNotification,
} from '../../providers/web-notifications.ts'
import { ModalCount } from '../../composables/modal-stack.ts'
import { TooltipMount } from '../../directives/tooltip.ts'
import { TransitionGroup } from '../../transition.ts'
import { IconButton } from '../base/buttons/IconButton.ts'

const scoped = 'data-v-fcb2210d'

const Id = Schema.Union([Schema.String, Schema.Number])

// A shown notification's close timer: a new count restarts it, as a repeated notification did.
const Timer = Schema.Tuple([Id, Schema.Number, Schema.Number])

const timersOf = (notifications: ReadonlyArray<WebNotification>) =>
	notifications.flatMap((notification): ReadonlyArray<typeof Timer.Type> =>
		notification.autoCloseMs === null
			? []
			: [
					[
						notification.id,
						notification.count,
						notification.autoCloseMs ?? DEFAULT_AUTO_DISMISS_DELAY_MS,
					],
				],
	)

const Message = UiSchema.TaggedEnum({
	Mounted: {},
	ChangedNotifications: { timers: Schema.Array(Timer) },
	EnteredNotification: { id: Id },
	LeftNotification: { id: Id },
	ClickedCopy: { key: Schema.String, text: Schema.String },
	ClearedCopied: { key: Schema.String },
	ClickedDismiss: { id: Id },
	TimedOut: { id: Id },
})

const SayMounted = Command.make('NotificationPanelMounted', {}, () =>
	Effect.succeed(Message.Mounted()),
)

// The clipboard write starts inside the click, while it still has user activation.
const Copy = Command.make(
	'CopyNotification',
	{ args: { key: Schema.String, text: Schema.String } },
	({ key, text }) =>
		Effect.sync(() => void navigator.clipboard.writeText(text)).pipe(
			Effect.andThen(Effect.sleep('2 seconds')),
			Effect.as(Message.ClearedCopied({ key })),
		),
)

const notificationText = (notification: WebNotification) =>
	[notification.title, notification.text, notification.errorCode].filter(Boolean).join('\n')

const copyKey = (notification: WebNotification) =>
	notification.supportData ? `support-${notification.id}` : notificationText(notification)

const typeClass = (
	type: WebNotification['type'],
	classes: { error: string; warning: string; success: string; info: string; neutral: string },
) => (type === undefined ? classes.info : classes[type])

/** The App's notifications, bottom corner. `AddNotification` adds one; each closes on its own timer. */
export const NotificationPanel = Html.component({
	name: 'NotificationPanel',
	props: Schema.Struct({
		hasSidebar: Schema.optional(Schema.Boolean),
		exitAnimation: Schema.optional(Schema.Literals(['slide', 'fade'])),
	}),
	model: Schema.Struct({
		// The notification under the pointer, whose close timer is stopped.
		hovered: Schema.NullOr(Id),
		copied: Schema.Array(Schema.String),
		// Subscriptions see the Model, not reads, so the timers are kept here.
		timers: Schema.Array(Timer),
	}),
	message: Message,
	reads: {
		modals: ModalCount,
		notifications: {
			owner: Notifications,
			onChange: ({ notifications }) =>
				Message.ChangedNotifications({ timers: timersOf(notifications) }),
		},
	},
}).make({
	init: ($) => $.set({ hovered: null, copied: [], timers: [] }).run(SayMounted.make({})),
	update: {
		// `init` can't see reads, and `onChange` only sees later changes.
		Mounted: ($) => $.evolve({ timers: timersOf($.reads.notifications.notifications) }),
		ChangedNotifications: ($, { timers }) => $.evolve({ timers }),
		EnteredNotification: ($, { id }) => $.evolve({ hovered: id }),
		LeftNotification: ($, { id }) =>
			$.evolve({ hovered: (hovered) => (hovered === id ? null : hovered) }),
		ClickedCopy: ($, { key, text }) =>
			$.evolve({ copied: (copied) => [...copied, key] }).run(Copy.make({ key, text })),
		ClearedCopied: ($, { key }) =>
			$.evolve({ copied: (copied) => copied.filter((copiedKey) => copiedKey !== key) }),
		ClickedDismiss: ($, { id }) => $.run(Notifications.set(NotificationChange.Removed({ id }))),
		TimedOut: ($, { id }) => $.run(Notifications.set(NotificationChange.Removed({ id }))),
	},
	// Hovering stops a timer; leaving starts it again from the full delay.
	subscriptions: ({ model }) =>
		model.timers.map(
			(timer) =>
				timer[0] !== model.hovered &&
				Subscription.make('close', timer, ([id, , delay]) =>
					Stream.fromEffect(Effect.sleep(delay).pipe(Effect.as(Message.TimedOut({ id })))),
				),
		),
	view: (h, model) => {
		const { notifications, location } = h.reads.notifications
		const { hasSidebar = false, exitAnimation = 'slide' } = h.props
		const hasModalActive = h.reads.modals > 0
		return TransitionGroup(h, {
			props: { name: 'notifs' },
			view: (group) =>
				h.div
					.attr(scoped, '')
					// Intercom never loads in the App, so `intercom-present` is left out.
					.class(
						'vue-notification-group',
						location === 'left' && 'location-left',
						location === 'right' && 'location-right',
						hasSidebar && !hasModalActive && 'has-sidebar',
						exitAnimation === 'fade' && 'exit-fade',
					)
					.children(
						notifications.map((item) => {
							const key = copyKey(item)
							const copyLabel = item.supportData
								? 'Copy error details for support'
								: 'Copy to clipboard'
							return group
								.el(h.div.key(String(item.id)))
								.attr(scoped, '')
								.class('vue-notification-wrapper')
								.on('pointerenter', Message.EnteredNotification({ id: item.id }))
								.on('pointerleave', Message.LeftNotification({ id: item.id }))
								.children(
									h.div
										.attr(scoped, '')
										.class(
											'flex w-full gap-2 overflow-hidden rounded-lg bg-bg-raised border border-solid border-surface-5',
											item.containerClass,
										)
										.children(
											h.div.attr(scoped, '').class(
												'w-2',
												typeClass(item.type, {
													error: 'bg-red',
													warning: 'bg-orange',
													success: 'bg-brand',
													info: 'bg-blue',
													neutral: 'bg-transparent',
												}),
											),
											h.div
												.attr(scoped, '')
												.class(
													'grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 py-2 pl-1 pr-3',
												)
												.children(
													!item.noIcon &&
														h.div
															.attr(scoped, '')
															.class(
																'flex items-center',
																typeClass(item.type, {
																	error: 'text-red',
																	warning: 'text-orange',
																	success: 'text-brand',
																	info: 'text-blue',
																	neutral: 'text-contrast',
																}),
															)
															.children(
																(item.type === 'warning'
																	? IssuesIcon(h)
																	: item.type === 'success'
																		? CheckCircleIcon(h)
																		: item.type === 'error'
																			? XCircleIcon(h)
																			: InfoIcon(h)
																)
																	.attr(scoped, '')
																	.class('h-6 w-6'),
															),
													h.div
														.attr(scoped, '')
														.class(
															'm-0 text-wrap font-bold text-contrast',
															item.noIcon && 'col-span-2',
														)
														.children(item.title ?? ''),
													h.div
														.attr(scoped, '')
														.class('flex items-center gap-1')
														.children(
															item.count > 1 &&
																h.div
																	.attr(scoped, '')
																	.class('text-xs font-bold text-contrast')
																	.children(`x${item.count}`),
															item.copyable !== false &&
																IconButton(h, { label: copyLabel, size: 'xs' })
																	.attr(scoped, '')
																	.onMount(TooltipMount({ text: copyLabel }))
																	.on(
																		'click',
																		Message.ClickedCopy({
																			key,
																			text: item.supportData
																				? JSON.stringify(item.supportData, null, 2)
																				: notificationText(item),
																		}),
																	)
																	.children(
																		(model.copied.includes(key) ? CheckIcon(h) : CopyIcon(h)).attr(
																			scoped,
																			'',
																		),
																	),
															item.dismissible !== false &&
																IconButton(h, { label: 'Dismiss', size: 'xs' })
																	.attr(scoped, '')
																	.onMount(TooltipMount({ text: 'Dismiss' }))
																	.on('click', Message.ClickedDismiss({ id: item.id }))
																	.children(XIcon(h).attr(scoped, '')),
														),
													item.type !== 'neutral' && h.div.attr(scoped, ''),
													h.div
														.attr(scoped, '')
														.class(
															'col-span-2 whitespace-pre-wrap text-sm text-primary max-h-[80vh] overflow-y-auto',
														)
														.children(item.text ?? ''),
													item.errorCode && [
														h.div.attr(scoped, ''),
														h.div
															.attr(scoped, '')
															.class('m-0 text-wrap text-xs font-medium text-secondary')
															.children(item.errorCode),
													],
												),
										),
								)
						}),
					),
		})
	},
})
