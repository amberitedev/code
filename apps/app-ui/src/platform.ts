import { CoreSocket } from '@amberite/client-runtime/core'
import { AppEvents, AppWindow, TauriServices, TauriSocket } from '@rsfx/platform-tauri'
import { Effect, Layer, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'

/** The desktop host serves this page: in its window, or in a dev tab its dev server opened. */
const hosted = () => '__TAURI_INTERNALS__' in globalThis || globalThis.__RSFX_DEV__ !== undefined

/**
 * A plain browser tab with no desktop host behind it, for looking at the App with `vp dev` alone:
 * the window stays as it is, no deep link arrives, HTTP is the page's own `fetch`, and there is no
 * tunnel to reach a Core through.
 */
const hostless = Layer.mergeAll(
	Layer.succeed(AppWindow.AppWindow)({
		minimize: Effect.void,
		toggleMaximize: Effect.void,
		close: Effect.void,
		show: Effect.void,
		setFocus: Effect.void,
		setTitle: () => Effect.void,
		setDecorations: () => Effect.void,
		state: Effect.succeed({
			label: 'browser',
			maximized: false,
			minimized: false,
			fullscreen: false,
			focused: true,
			visible: true,
		}),
		events: Stream.never,
	}),
	Layer.succeed(AppEvents.AppEvents)({ deepLinks: Stream.empty, openedAgain: Stream.empty }),
	FetchHttpClient.layer,
	Layer.succeed(CoreSocket)(() =>
		Effect.die(new Error('A plain browser tab cannot reach a Core: run the desktop host.')),
	),
)

/** The services the desktop host gives the page, from `@rsfx/platform-tauri`. */
export const Platform = Layer.unwrap(
	Effect.sync(() =>
		hosted()
			? Layer.merge(
					TauriServices.layer.pipe(Layer.orDie),
					Layer.succeed(CoreSocket)((coreId) => TauriSocket.make(`core/${coreId}`)),
				)
			: hostless,
	),
)
