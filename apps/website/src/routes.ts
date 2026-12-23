import * as Schema from 'effect/Schema'
import { Route } from 'effect/ui'

export const AppRoute = Route.union({
	Home: Route.make('/'),
	App: Route.make('/app'),
	Core: Route.make('/core'),
	/** Where `/approve/<code>` leads (`public/_redirects`), so one built page serves every code. */
	Approve: Route.make('/approve', { search: { code: Schema.optional(Schema.String) } }),
	/** Design-time only: one landing page variant, while one is being picked. */
	Variant: Route.make('/:variant', {
		params: { variant: Schema.Literals(['1', '2', '3', '4', '5']) },
	}),
	NotFound: Route.make('/*'),
})
export type AppRoute = typeof AppRoute.Type
