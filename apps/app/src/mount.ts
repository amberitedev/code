import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { Platform } from './platform.ts'
import { AppRoute } from './routes.ts'
import { storedTheme } from './shell/theme.ts'

/**
 * Mounts the App on the page with `clients`, the services every feature shares. `main.ts` gives
 * it the real ones; the screen parity harness gives it fakes filled from a fixture.
 */
export const mountApp = <A, E, R>(clients: Layer.Layer<A, E, R>) =>
	Layer.suspend(() =>
		BrowserHost.mount(
			App,
			Effect.map(Effect.all([Router.props(AppRoute), storedTheme]), ([{ route }, theme]) => ({
				route,
				theme,
				windowControls: '__TAURI_INTERNALS__' in globalThis && !navigator.userAgent.includes('Mac'),
			})),
			document.getElementById('app')!,
		),
	).pipe(
		Layer.provide(clients),
		Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Platform]),
	)
