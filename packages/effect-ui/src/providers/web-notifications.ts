import { Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom, UiSchema } from 'effect/ui'

export const NotificationType = Schema.Literals(['error', 'warning', 'success', 'info', 'neutral'])

export type NotificationPanelLocation = 'left' | 'right'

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

export interface WebNotification extends NotificationInput {
	readonly id: string | number
	readonly count: number
}

export interface NotificationState {
	readonly notifications: ReadonlyArray<WebNotification>
	readonly location: NotificationPanelLocation
}

/** How the shown notifications change: what the old manager's methods did. */
export const NotificationChange = UiSchema.TaggedEnum({
	Added: { notification: NotificationInput, at: Schema.Number },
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
		Added: ({ notification, at }) => {
			const existing = state.notifications.find(
				(shown) =>
					shown.text === notification.text &&
					shown.title === notification.title &&
					shown.type === notification.type,
			)
			return {
				...state,
				notifications: existing
					? state.notifications.map((shown) =>
							shown === existing ? { ...shown, count: shown.count + 1 } : shown,
						)
					: [...state.notifications, { ...notification, id: notification.id ?? at, count: 1 }],
			}
		},
		Removed: ({ id }) => {
			const index = state.notifications.findIndex((shown) => shown.id === id)
			return index === -1
				? state
				: { ...state, notifications: state.notifications.toSpliced(index, 1) }
		},
		Cleared: () => ({ ...state, notifications: [] }),
		Moved: ({ location }) => ({ ...state, location }),
	})

const state = Atom.make<NotificationState>({ notifications: [], location: 'right' }).pipe(
	Atom.keepAlive,
)

/** The shown notifications. Writing a `NotificationChange` applies it, so writes never race. */
export const notificationsAtom = Atom.writable(
	(get) => get(state),
	(ctx, change: NotificationChange) =>
		ctx.set(state, applyNotificationChange(ctx.get(state), change)),
).pipe(Atom.keepAlive)

/** `NotificationPanel` reads this; `Notifications.set(NotificationChange.Removed({ id }))` writes it. */
export const Notifications = UiAtom.share(notificationsAtom, { name: 'Notifications' })

/**
 * Shows a notification: `injectNotificationManager().addNotification(...)`. Fire and forget, so
 * `$.run(AddNotification.make({ title, text, type: 'error' }))` from any `update`. The App root
 * provides it (`apps/app-ui/src/providers/app-notifications.ts`); a test provides a fake.
 */
export class AddNotification extends Command.Service<AddNotification>()(
	'ui/notifications/AddNotification',
	{ args: NotificationInput },
) {}

/** The old deprecated `handleError`: an error as an "An error occurred" notification. */
export const errorNotification = (error: unknown): NotificationInput => ({
	title: 'An error occurred',
	text: error instanceof Error ? error.message : String(error),
	type: 'error',
})
