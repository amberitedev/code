import { AppWindow } from '@rsfx/platform-tauri'
import { listen } from '@tauri-apps/api/event'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

/** macOS draws its window buttons over the title bar, which makes room, except in fullscreen. */
const trafficLights = Stream.unwrap(
	Effect.map(AppWindow.AppWindow, (window) =>
		Stream.concat(
			Stream.make(null),
			Stream.filter(window.events, (event) => event._tag === 'Resized'),
		).pipe(
			Stream.mapEffect(() => window.state),
			Stream.tap(({ fullscreen }) =>
				Effect.sync(() =>
					document.documentElement.classList.toggle('mac-traffic-lights', !fullscreen),
				),
			),
		),
	),
)

/**
 * The Edit menu's Undo and Redo, which macOS does not pass to the page. An editor with a history of
 * its own takes `edit-menu:undo` or `edit-menu:redo` by cancelling it.
 */
const editMenu = Stream.callback<'undo' | 'redo'>((queue) =>
	Effect.forEach(['undo', 'redo'] as const, (action) =>
		Effect.acquireRelease(
			Effect.promise(() =>
				listen(`edit-menu://${action}`, () => {
					Queue.offerUnsafe(queue, action)
				}),
			),
			(unlisten) => Effect.sync(unlisten),
		),
	),
).pipe(
	Stream.tap((action) =>
		Effect.sync(() => {
			const event = new CustomEvent(`edit-menu:${action}`, { cancelable: true })
			if (document.dispatchEvent(event)) document.execCommand(action)
		}),
	),
)

/** What the page does for macOS in the App's own window. It sends nothing. */
export const followMacWindow = Stream.drain(Stream.merge(trafficLights, editMenu))
