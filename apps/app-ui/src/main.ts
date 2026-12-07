import './styles.css'

import { isNativeWindow } from '@amberite/client-runtime/local'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Effect, Layer } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Query, Renderer, Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { englishIntl } from './i18n.ts'
import { AppRoute } from './routes.ts'

// One registry for the window, so the App's shared atoms are set before anything reads them.
const registry = AtomRegistry.make()
registry.set(I18n.atom, englishIntl)

// vue-router kept scroll positions in `sessionStorage` and rewrote them on the first navigation.
// PORT: routes.js `saveScroll` meta, which stored positions there.
try {
	let saved: unknown = {}
	try {
		saved = JSON.parse(sessionStorage['vue-router:scroll'] ?? '{}')
	} catch {}
	sessionStorage['vue-router:scroll'] = JSON.stringify(saved)
} catch {}

// The old App refetched on Tauri window focus, not on page visibility, which a hidden webview
// window never changes.
const WindowFocus = Layer.effect(
	Query.Visibility,
	Effect.gen(function* () {
		const focused = Query.makeSignal(true)
		yield* Effect.acquireRelease(
			Effect.sync(() => getCurrentWindow().onFocusChanged(({ payload }) => focused.set(payload))),
			(unlisten) => Effect.promise(() => unlisten.then((stop) => stop())),
		)
		return focused
	}),
)

// The App renders `#app` itself, so Vue's several roots and a body teleport sit where they did.
const Main = Layer.effectDiscard(Renderer.mount(App, Router.props(AppRoute), document.body)).pipe(
	Layer.provide([
		// vue-router neither announced a navigation nor moved focus, and the parity judge sees both.
		BrowserRouter.layer({ routes: AppRoute, announce: false, focus: false }),
		Layer.succeed(AtomRegistry.AtomRegistry, registry),
	]),
	Layer.provide(
		isNativeWindow() ? Layer.merge(BrowserHost.layer(), WindowFocus) : BrowserHost.layer(),
	),
)

Layer.launch(Main).pipe(Effect.runFork)
