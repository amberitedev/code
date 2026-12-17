import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import * as Schema from 'effect/Schema'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PageLayout } from '../shell/page-layout.ts'

/**
 * What a route shows until its page is ported: the page's whole area, empty. A ported page takes
 * its place in `App`'s `AppRoute.match`, with the same shape: a component of its own file that
 * takes what it needs from the route as props and draws itself in a `PageLayout`.
 */
export const NotPorted = Html.component({
	name: 'NotPorted',
	props: Schema.Struct({ path: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
}).make({
	init: () => null,
	update: ($) => $.model,
	head: () => [Head.title('Not ported yet')],
	view: (h) =>
		PageLayout(h, {
			main: h.div.class('flex h-full items-center justify-center').children(
				EmptyState(h, {
					type: 'no-documents',
					heading: 'Not ported yet',
					description: h.props.path,
				}),
			),
		}),
})
