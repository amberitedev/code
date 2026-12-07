import {
	AddNotification,
	NotificationChange,
	notificationsAtom,
} from '@amberite/effect-ui/providers/web-notifications'
import { Clock, Effect } from 'effect'
import { AtomRegistry } from 'effect/reactivity'

/** The App's notifications live in the window's atom registry, which `NotificationPanel` reads. */
export const AppNotificationsLive = AddNotification.toLayer(
	Effect.map(
		AtomRegistry.AtomRegistry,
		(registry) => (notification) =>
			Effect.map(Clock.currentTimeMillis, (at) =>
				registry.set(notificationsAtom, NotificationChange.Added({ notification, at })),
			),
	),
)
