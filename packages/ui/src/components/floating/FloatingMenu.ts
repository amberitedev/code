import './FloatingMenu.css'
import './Tooltip.css'

import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover, PopoverAlign, PopoverSide } from 'effect/ui/kit'

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	PickedInPanel: {},
	ChangedOpenProp: { open: Schema.Boolean },
})

export const FloatingMenuEvents = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })

/**
 * A dropdown panel (the `popper` slot) next to a button holding the `default` slot, styled as the
 * old dropdown theme. A press outside or Escape closes it, and with `closeOnClick` a click inside
 * does too. Pass `open` to open or close it from a parent. `label` names the button when its
 * content is only an icon.
 */
export const FloatingMenu = Html.component({
	name: 'FloatingMenu',
	props: Schema.Struct({
		side: Schema.optional(PopoverSide),
		align: Schema.optional(PopoverAlign),
		openOnHover: Schema.optional(Schema.Boolean),
		closeOnClick: Schema.optional(Schema.Boolean),
		open: Schema.optional(Schema.Boolean),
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
	init: ($) => $.props.open ?? false,
	update: {
		RequestedOpen: ($) => $.set(true).emit(FloatingMenuEvents.Opened()),
		RequestedClose: ($) => ($.model ? $.set(false).emit(FloatingMenuEvents.Closed()) : $.model),
		PickedInPanel: ($) =>
			$.props.closeOnClick === true && $.model
				? $.set(false).emit(FloatingMenuEvents.Closed())
				: $.model,
		ChangedOpenProp: ($, { open }) =>
			open === $.model
				? $.model
				: $.set(open).emit(open ? FloatingMenuEvents.Opened() : FloatingMenuEvents.Closed()),
	},
	subscriptions: ({ props }) => [
		props.open !== undefined &&
			Subscription.make('open', props.open, (open) =>
				Stream.make(Message.ChangedOpenProp({ open })),
			),
	],
	view: (h, open) =>
		Popover(h, {
			props: {
				open,
				side: h.props.side ?? 'bottom',
				align: h.props.align ?? 'center',
				sideOffset: 8,
				collisionPadding: 8,
				arrowPadding: 12,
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
							delay: 0,
							closeDelay: 80,
							disabled: h.props.disabled,
						})
						.children(h.slots.default),
					popover.portal(h.div)?.children(
						popover.positioner(h.div.key('positioner').class('v-popper--theme-dropdown')).children(
							popover
								.popup(
									h.div.class(
										'floating-menu v-popper__inner relative overflow-visible text-sm font-medium text-contrast',
										h.props.panelClass,
									),
								)
								// Effect UI gives a click only to the innermost handler, so an item's own click
								// never reaches the panel. The release or key that picks it still does.
								.on('pointerup', ({ button }) =>
									button === 0 ? Message.PickedInPanel() : undefined,
								)
								.on('keydown', ({ key }) => (key === 'Enter' ? Message.PickedInPanel() : undefined))
								.on('keyup', ({ key }) => (key === ' ' ? Message.PickedInPanel() : undefined))
								.children(
									h.div.class('overflow-y-auto').children(h.slots.popper),
									popover.arrow(
										h.div.class(
											'tooltip-arrow pointer-events-none z-10 size-2 border-0 border-b border-r border-solid border-(color:--_popper-arrow-border) bg-(--_popper-arrow-bg)',
										),
									),
								),
						),
					),
				),
		}),
})
