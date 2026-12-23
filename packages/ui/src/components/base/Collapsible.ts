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
 * stays mounted while folded, unless `unmountFolded`. `class` goes on the inner element,
 * `baseClass` on the panel.
 */
export const Collapsible = Html.component({
	name: 'Collapsible',
	props: Schema.Struct({
		collapsed: Schema.Boolean,
		baseClass: Schema.optional(Schema.String),
		overflowVisible: Schema.optional(Schema.Boolean),
		/** Fades the body in and out as it unfolds. */
		fade: Schema.optional(Schema.Boolean),
		/** How long it takes, 300 when left out. */
		durationMs: Schema.optional(Schema.Number),
		/** Takes the body out once folded, leaving the root empty. */
		unmountFolded: Schema.optional(Schema.Boolean),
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
			props: { open: !h.props.collapsed, keepMounted: h.props.unmountFolded !== true },
			onEmit: { Toggled: () => undefined, Settled: ({ open }) => Message.Settled({ open }) },
			view: (collapsible) =>
				collapsible.root(h.div).children(
					collapsible
						.panel(
							h.div.class(
								'collapsible-panel',
								h.props.fade && 'fade',
								h.props.baseClass,
								h.props.overflowVisible &&
									!h.props.collapsed &&
									model.settledOpen &&
									'overflow-visible',
							),
						)
						?.style({ '--collapsible-duration': `${h.props.durationMs ?? 300}ms` })
						.children(h.div.class(h.props.class).children(h.slots.body)),
				),
		}),
})
