import { AppEvents, AppWindow, TauriServices } from '@rsfx/platform-tauri'
import { Effect, Layer, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'

/** The desktop host serves this page: in its window, or in a dev tab its dev server opened. */
const hosted = () => '__TAURI_INTERNALS__' in globalThis || globalThis.__RSFX_DEV__ !== undefined

/**
 * A plain browser tab with no desktop host behind it, for looking at the App with `vp dev` alone:
 * the window stays as it is, no deep link arrives, and HTTP is the page's own `fetch`.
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
)

/** The services the desktop host gives the page, from `@rsfx/platform-tauri`. */
export const Platform = Layer.unwrap(
	Effect.sync(() => (hosted() ? TauriServices.layer.pipe(Layer.orDie) : hostless)),
)
