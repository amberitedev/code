// Runs only while the site is built (and in `vite dev`): it turns each page into an HTML file.
import { layerHttp } from 'effect/ui/html/HtmlServerHttp'
import { document } from 'virtual:effect/ui/document'

import { App } from './app.ts'
import { variants } from './landings/index.ts'
import { AppRoute } from './routes.ts'

export default layerHttp(App, { routes: AppRoute, document })

export const prerender = [
	AppRoute.Home.href(),
	AppRoute.App.href(),
	AppRoute.Core.href(),
	AppRoute.Approve.href(),
	...variants.map(({ id }) => AppRoute.Variant.href({ params: { variant: id } })),
	'/404',
]
