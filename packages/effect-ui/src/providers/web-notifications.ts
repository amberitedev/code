import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

export const NotificationType = Schema.Literals(['error', 'warning', 'success', 'info', 'neutral'])

const NotificationId = Schema.Union([Schema.String, Schema.Number])

/**
 * What `addNotification` took, the old `Partial<WebNotification>`. `autoCloseMs: null` never
 * closes; without it a notification closes after 30 seconds. Buttons are not ported: no web
 * notification in the App had any.
 */
export const NotificationInput = Schema.Struct({
	id: Schema.optional(NotificationId),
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
})
export type NotificationInput = typeof NotificationInput.Type

const WebNotification = Schema.Struct({
	...NotificationInput.fields,
	id: NotificationId,
	count: Schema.Number,
})
export type WebNotification = typeof WebNotification.Type

const NotificationState = Schema.Struct({
	notifications: Schema.Array(WebNotification),
	location: Schema.Literals(['left', 'right']),
	// The id of the next notification added without one.
	nextId: Schema.Number,
})
export type NotificationState = typeof NotificationState.Type

/** How the shown notifications change: what the old manager's methods did. */
export const NotificationChange = UiSchema.TaggedEnum({
	Added: { notification: NotificationInput },
	Removed: { id: NotificationId },
	Cleared: {},
	Moved: { location: Schema.Literals(['left', 'right']) },
})
export type NotificationChange = typeof NotificationChange.Type

export const DEFAULT_AUTO_DISMISS_DELAY_MS = 30 * 1000

/**
 * The next state. A notification with the same title, text and type as a shown one counts up
 * that one instead, which restarts its close timer.
 */
export const applyNotificationChange = (
	state: NotificationState,
	change: NotificationChange,
): NotificationState =>
	NotificationChange.match(change, {
		Added: ({ notification }) => {
			const existing = state.notifications.find(
				(shown) =>
					shown.text === notification.text &&
					shown.title === notification.title &&
					shown.type === notification.type,
			)
			if (existing)
				return {
					...state,
					notifications: state.notifications.map((shown) =>
						shown === existing ? { ...shown, count: shown.count + 1 } : shown,
					),
				}
			const id = notification.id ?? state.nextId
			return {
				...state,
				notifications: [...state.notifications, { ...notification, id, count: 1 }],
				nextId: state.nextId + 1,
			}
		},
		Removed: ({ id }) => ({
			...state,
			notifications: state.notifications.filter((shown) => shown.id !== id),
		}),
		Cleared: () => ({ ...state, notifications: [] }),
		Moved: ({ location }) => ({ ...state, location }),
	})

/**
 * The shown notifications. `NotificationPanel` reads them; anything below `ProvideNotifications`
 * adds one with `$.send(Notifications, NotificationChange.Added({ notification }))`.
 */
export const Notifications = Component.sharedKey({
	name: 'Notifications',
	schema: NotificationState,
	message: NotificationChange,
	receives: ['Added', 'Removed', 'Cleared', 'Moved'],
})

/** Owns the App's notifications for everything `view` draws. It adds no element. */
export const ProvideNotifications = Html.component({
	name: 'Notifications',
	model: NotificationState,
	message: NotificationChange,
	shares: {
		key: Notifications,
		value: ({ model }) => model,
		schema: NotificationState,
		receives: ['Added', 'Removed', 'Cleared', 'Moved'],
	},
	restore: false,
}).make({
	init: () => ({ notifications: [], location: 'right', nextId: 0 }),
	update: ($, change) => applyNotificationChange($.model, change),
	parts: () => ({}),
})

/** The old deprecated `handleError`: an error as an "An error occurred" notification. */
export const errorNotification = (error: unknown): NotificationInput => ({
	title: 'An error occurred',
	text: error instanceof Error ? error.message : String(error),
	type: 'error',
})
