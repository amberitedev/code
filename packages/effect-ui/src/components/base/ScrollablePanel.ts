import './ScrollArea.css'
import './ScrollablePanel.css'

import * as Schema from 'effect/Schema'
import { Html } from 'effect/ui/html'
import { ScrollArea } from 'effect/ui/kit'

/**
 * A column that scrolls past 19rem and fades its edges where more content is hidden, on the kit's
 * `ScrollArea`.
 */
export const ScrollablePanel = Html.component({
	name: 'ScrollablePanel',
	props: Schema.Struct({
		disableScrolling: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Null,
	message: Schema.Never,
	slots: ['default'],
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		h.div.class('scrollable-pane-wrapper', h.props.class).children(
			ScrollArea(h, {
				view: (scrollArea) =>
					scrollArea.root(h.div.class('scrollable-pane-fades')).children(
						scrollArea
							.viewport(
								h.div.class(
									'scrollable-pane scroll-area-viewport',
									h.props.disableScrolling !== true && 'max-h-[19rem]',
								),
							)
							.children(
								scrollArea.content(h.div.class('flex flex-col gap-1')).children(h.slots.default),
							),
						scrollArea.scrollbar({
							element: h.div.class('scroll-area-scrollbar'),
							thumb: h.div.class('scroll-area-thumb'),
						}),
					),
			}),
		),
})
