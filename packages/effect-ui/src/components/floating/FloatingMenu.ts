import './FloatingMenu.css'

import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover, PopoverAlign, PopoverSide } from 'effect/ui/kit'

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	ClickedPanel: {},
})

export const FloatingMenuEvents = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })

/**
 * A dropdown panel (the `popper` slot) next to a button holding the `default` slot, styled as the
 * old dropdown theme. A press outside, Escape, or a click inside the panel unless
 * `closeOnClick: false`, closes it. `label` names the button when its content is only an icon.
 */
export const FloatingMenu = Html.component({
	name: 'FloatingMenu',
	props: Schema.Struct({
		side: Schema.optional(PopoverSide),
		align: Schema.optional(PopoverAlign),
		openOnHover: Schema.optional(Schema.Boolean),
		closeOnClick: Schema.optional(Schema.Boolean),
		disabled: Schema.optional(Schema.Boolean),
		label: Schema.optional(Schema.String),
		/** Classes for the button. */
		class: Schema.optional(Schema.String),
		panelClass: Schema.optional(Schema.String),
	}),
	model: Schema.Boolean,
	message: Message,
	events: FloatingMenuEvents,
	slots: ['default', 'popper'],
	restore: false,
}).make({
	init: () => false,
	update: {
		RequestedOpen: ($) => $.set(true).emit(FloatingMenuEvents.Opened()),
		RequestedClose: ($) => ($.model ? $.set(false).emit(FloatingMenuEvents.Closed()) : $.model),
		ClickedPanel: ($) =>
			$.props.closeOnClick !== false && $.model
				? $.set(false).emit(FloatingMenuEvents.Closed())
				: $.model,
	},
	view: (h, open) =>
		Popover(h, {
			props: {
				open,
				side: h.props.side ?? 'bottom',
				align: h.props.align ?? 'center',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.RequestedOpen(),
				RequestedClose: () => Message.RequestedClose(),
				Settled: () => undefined,
			},
			view: (popover) =>
				h.span.class('contents').children(
					popover
						.trigger({
							element: h.button
								.attrs({ type: 'button', 'aria-label': h.props.label })
								.class(h.props.class),
							openOnHover: h.props.openOnHover,
							disabled: h.props.disabled,
						})
						.children(h.slots.default),
					popover
						.portal(h.div)
						?.children(
							popover
								.positioner(h.div.key('positioner').class('v-popper--theme-dropdown'))
								.children(
									popover
										.popup(
											h.div.class(
												'floating-menu v-popper__inner text-sm font-medium text-contrast',
												h.props.panelClass,
											),
										)
										.on('click', Message.ClickedPanel())
										.children(h.slots.popper),
								),
						),
				),
		}),
})
