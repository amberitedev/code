import './Collapsible.css'

import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Collapsible as KitCollapsible } from 'effect/ui/kit'

const Message = UiSchema.TaggedEnum({
	Settled: { open: Schema.Boolean },
})

/**
 * Folds its body away while `collapsed`, animating its height on the kit's `Collapsible`. The body
 * stays mounted while folded. `class` goes on the inner element, `baseClass` on the panel.
 */
export const Collapsible = Html.component({
	name: 'Collapsible',
	props: Schema.Struct({
		collapsed: Schema.Boolean,
		baseClass: Schema.optional(Schema.String),
		overflowVisible: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ settledOpen: Schema.Boolean }),
	message: Message,
	slots: ['body'],
}).make({
	init: ($) => ({ settledOpen: !$.props.collapsed }),
	update: {
		Settled: ($, { open }) => $.evolve({ settledOpen: open }),
	},
	view: (h, model) =>
		KitCollapsible(h, {
			props: { open: !h.props.collapsed, keepMounted: true },
			onEmit: { Toggled: () => undefined, Settled: ({ open }) => Message.Settled({ open }) },
			view: (collapsible) =>
				collapsible
					.root(h.div)
					.children(
						collapsible
							.panel(
								h.div.class(
									'collapsible-panel',
									h.props.baseClass,
									h.props.overflowVisible &&
										!h.props.collapsed &&
										model.settledOpen &&
										'overflow-visible',
								),
							)
							?.children(h.div.class(h.props.class).children(h.slots.body)),
					),
		}),
})
