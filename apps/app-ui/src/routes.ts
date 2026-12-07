import { Route } from 'effect/ui'

/** The App's pages, as the old `routes.js` listed them. */
export const AppRoute = Route.union({
	Servers: Route.make('/hosting/manage'),
	NotFound: Route.make('/*'),
})
