import { Schema } from 'effect'
import { Html } from 'effect/ui/html'

/** The App's window: the shell around the page the route shows. */
export const App = Html.component({
	name: 'App',
	model: Schema.Struct({}),
	message: Schema.Never,
}).make({
	init: () => ({}),
	update: ($) => $.model,
	view: (h) => h.div.class('app-grid-layout').children('Amberite'),
})
