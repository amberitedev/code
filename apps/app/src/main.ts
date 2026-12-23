import './styles.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { Platform } from './platform.ts'
import { AppRoute } from './routes.ts'
import { storedTheme } from './shell/theme.ts'

// Only platform Layers here: the Router and what the desktop host gives the page. `App` provides
// the shared clients.
const Main = Layer.suspend(() =>
	BrowserHost.mount(
		App,
		Effect.map(Effect.all([Router.props(AppRoute), storedTheme]), ([{ route }, theme]) => ({
			route,
			theme,
			windowControls: '__TAURI_INTERNALS__' in globalThis && !navigator.userAgent.includes('Mac'),
		})),
		document.getElementById('app')!,
	),
).pipe(Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Platform]))

Layer.launch(Main).pipe(Effect.runFork)

// A dev tab reloads when its App starts again (`dev-tabs.ts`). The App's own window started with it.
import.meta.hot?.on('amberite:app-restarted', (hostname: string) => {
	if (hostname === location.hostname && !('__TAURI_INTERNALS__' in globalThis)) location.reload()
})
