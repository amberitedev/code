import './styles.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { Platform } from './platform.ts'
import { AppRoute } from './routes.ts'
import { storedTheme } from './shell/theme.ts'

// Only platform Layers here: the Router and what the desktop host gives the page. Each page
// provides its own domain Layers.
const Main = Layer.suspend(() =>
	BrowserHost.mount(
		App,
		Effect.map(Effect.all([Router.props(AppRoute), storedTheme]), ([{ route }, theme]) => ({
			route,
			theme,
			// The window's native title bar is off by default (the `native_decorations` setting),
			// except on macOS, which keeps its traffic lights.
			// PORT: read the setting once the desktop host's contract has it.
			windowControls: '__TAURI_INTERNALS__' in globalThis && !navigator.userAgent.includes('Mac'),
		})),
		document.getElementById('app')!,
	),
).pipe(Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Platform]))

Layer.launch(Main).pipe(Effect.runFork)
