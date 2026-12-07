import {
	AddNotification,
	errorNotification,
	NotificationChange,
	notificationsAtom,
	type NotificationInput,
} from '@amberite/effect-ui/providers/web-notifications'
import { Clock, Effect } from 'effect'
import { AtomRegistry } from 'effect/reactivity'

const addNotification = (registry: AtomRegistry.AtomRegistry, notification: NotificationInput) =>
	Effect.map(Clock.currentTimeMillis, (at) =>
		registry.set(notificationsAtom, NotificationChange.Added({ notification, at })),
	)

/** The old notification manager's `handleError`: shows `error` as an error notification. */
export const handleError = (registry: AtomRegistry.AtomRegistry, error: unknown) =>
	addNotification(registry, errorNotification(error))

/** The App's notifications live in the window's atom registry, which `NotificationPanel` reads. */
export const AppNotificationsLive = AddNotification.toLayer(
	Effect.map(
		AtomRegistry.AtomRegistry,
		(registry) => (notification) => addNotification(registry, notification),
	),
)
