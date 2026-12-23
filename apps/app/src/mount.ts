import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { Platform } from './platform.ts'
import { AppRoute } from './routes.ts'
import { crashOf, CrashScreen } from './shell/CrashScreen.ts'
import { storedTheme } from './shell/theme.ts'

/** Mounts the App on the page with `clients`, the services every feature shares. */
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
			{
				fallback: (failure, h) =>
					CrashScreen(h, {
						props: { ...crashOf(failure), route: location.pathname, canRetry: false },
					}),
			},
		),
	).pipe(
		Layer.provide(clients),
		Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Platform]),
	)
