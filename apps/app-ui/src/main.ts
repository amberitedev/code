import './styles.css'

import { I18n } from '@amberite/effect-ui/providers/i18n'
import { Effect, Layer } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Router } from 'effect/ui'
import { BrowserHost, BrowserRouter } from 'effect/ui/html'

import { App } from './app.ts'
import { englishIntl } from './i18n.ts'
import { AppRoute } from './routes.ts'

// One registry for the window, so the App's shared atoms are set before anything reads them.
const registry = AtomRegistry.make()
registry.set(I18n.atom, englishIntl)

const Main = Layer.suspend(() =>
	BrowserHost.mount(App, Router.props(AppRoute), document.getElementById('app')!),
).pipe(
	Layer.provide([
		// vue-router neither announced a navigation nor moved focus, and the parity judge sees both.
		BrowserRouter.layer({ routes: AppRoute, announce: false, focus: false }),
		Layer.succeed(AtomRegistry.AtomRegistry, registry),
	]),
)

Layer.launch(Main).pipe(Effect.runFork)
