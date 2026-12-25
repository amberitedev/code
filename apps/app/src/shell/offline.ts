import * as Stream from 'effect/Stream'

/** Whether this computer has no network, now and after each change. */
export const offlineChanges = <M>(toMessage: (offline: boolean) => M) =>
	Stream.merge(
		Stream.fromEventListener(window, 'online'),
		Stream.fromEventListener(window, 'offline'),
	).pipe(
		Stream.map(() => !navigator.onLine),
		Stream.prepend([!navigator.onLine]),
		Stream.map(toMessage),
	)
