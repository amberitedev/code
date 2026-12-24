import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import '@fontsource/ibm-plex-mono/700.css'
import './styles/base.css'
import './styles/components.css'
import './styles/page.css'
import './styles/landings/receipt.css'
import './styles/landings/terminal.css'
import './styles/landings/switches.css'
import './styles/landings/poster.css'
import './styles/landings/evening.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Router } from 'effect/ui'
import { BrowserRouter, HtmlHydrate } from 'effect/ui/html'

import { App } from './app.ts'
import { AppRoute } from './routes.ts'

HtmlHydrate.hydrate(
	App,
	Router.props(AppRoute),
	document.getElementById('app')!,
	JSON.parse(document.getElementById('state')!.textContent),
).pipe(Layer.provide(BrowserRouter.layer({ routes: AppRoute })), Layer.launch, Effect.runFork)
