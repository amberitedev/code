import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { type ToastData, ToastProvider } from 'effect/ui/kit'

export const NotificationType = Schema.Literals(['error', 'warning', 'success', 'info', 'neutral'])
export type NotificationType = typeof NotificationType.Type

/**
 * A notification to show. `autoCloseMs: null` never closes; without it, it closes after 30
 * seconds. Its copy button copies `supportData` as JSON, or else `copyText`, or else its text.
 */
export const NotificationInput = Schema.Struct({
	id: Schema.optional(Schema.String),
	title: Schema.optional(Schema.String),
	text: Schema.optional(Schema.String),
	type: Schema.optional(NotificationType),
	errorCode: Schema.optional(Schema.String),
	autoCloseMs: Schema.optional(Schema.NullOr(Schema.Number)),
	supportData: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
	containerClass: Schema.optional(Schema.String),
	noIcon: Schema.optional(Schema.Boolean),
	dismissible: Schema.optional(Schema.Boolean),
	copyable: Schema.optional(Schema.Boolean),
	copyText: Schema.optional(Schema.String),
})
export type NotificationInput = typeof NotificationInput.Type

export const Notification = Schema.Struct({
	...NotificationInput.fields,
	id: Schema.String,
	count: Schema.Number,
})
export type Notification = typeof Notification.Type

export const NotificationState = Schema.Struct({
	notifications: Schema.Array(Notification),
	// The id of the next notification added without one.
	nextId: Schema.Number,
})
type NotificationState = typeof NotificationState.Type

export const NotificationChange = UiSchema.TaggedEnum({
	Added: { notification: NotificationInput },
	Removed: { id: Schema.String },
})
export type NotificationChange = typeof NotificationChange.Type

export const DEFAULT_AUTO_DISMISS_DELAY_MS = 30 * 1000

/**
 * The state after adding `notification`, and the notification to show. One with the same title,
 * text and type as a shown one (its id in `open`) counts that one up instead.
 */
export const addNotification = (
	state: NotificationState,
	open: ReadonlyArray<string>,
	notification: NotificationInput,
) => {
	const shown = state.notifications.filter(({ id }) => open.includes(id))
	const existing = shown.find(
		(other) =>
			other.title === notification.title &&
			other.text === notification.text &&
			other.type === notification.type,
	)
	const next: Notification = existing
		? { ...existing, count: existing.count + 1 }
		: { ...notification, id: notification.id ?? `notification-${state.nextId}`, count: 1 }
	return {
		state: {
			notifications: [...shown.filter(({ id }) => id !== next.id), next],
			nextId: existing ? state.nextId : state.nextId + 1,
		},
		next,
	}
}

const toast = (notification: Notification): ToastData => ({
	id: notification.id,
	timeout:
		notification.autoCloseMs === null
			? 0
			: (notification.autoCloseMs ?? DEFAULT_AUTO_DISMISS_DELAY_MS),
	...(notification.title === undefined ? {} : { title: notification.title }),
	...(notification.text === undefined ? {} : { description: notification.text }),
	...(notification.type === undefined ? {} : { type: notification.type }),
})

/** Anything below `ProvideNotifications` adds one with `$.send(Notifications, NotificationChange.Added({ notification }))`. */
export const Notifications = Component.sharedKey({
	name: 'Notifications',
	schema: NotificationState,
	message: NotificationChange,
	receives: ['Added', 'Removed'],
})

/**
 * The App's notifications on the kit's `ToastProvider`, which owns their timers, stacking, swipes
 * and focus. This keeps what a toast can't carry (error code, support data, the repeat count and
 * the icon and dismiss options), keyed by the toast's id. Draw it inside the provider's closure,
 * with `open` the ids of the toasts it shows, so a dismissed toast's repeat starts a new one.
 */
export const ProvideNotifications = Html.component({
	name: 'Notifications',
	props: Schema.Struct({ open: Schema.Array(Schema.String) }),
	model: NotificationState,
	message: NotificationChange,
	shares: {
		key: Notifications,
		value: ({ model }) => model,
		schema: NotificationState,
		receives: ['Added', 'Removed'],
	},
	restore: false,
}).make({
	init: () => ({ notifications: [], nextId: 0 }),
	update: {
		// Adding a counted-up toast's id again replaces it and restarts its timer.
		Added: ($, { notification }) => {
			const { state, next } = addNotification($.model, $.props.open, notification)
			return $.set(state).send(ToastProvider, { _tag: 'RequestedAdd', toast: toast(next) })
		},
		Removed: ($, { id }) => $.send(ToastProvider, { _tag: 'RequestedClose', id }),
	},
	parts: (_, model) => ({
		of: (id: string) => model.notifications.find((notification) => notification.id === id),
	}),
})
