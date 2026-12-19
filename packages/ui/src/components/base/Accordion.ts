import './Collapsible.css'

import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Collapsible } from 'effect/ui/kit'

const Message = UiSchema.TaggedEnum({
	Toggled: { open: Schema.Boolean },
	Settled: { open: Schema.Boolean },
	ChangedOpenByDefault: { open: Schema.Boolean },
})

export const AccordionEvents = UiSchema.TaggedEnum({
	/** The user opened it. */
	OnOpen: {},
	/** The user closed it. */
	OnClose: {},
})

/**
 * A titled section that folds its body away, on the kit's `Collapsible`. It keeps whether it is
 * open, starting from `openByDefault` and following it when it changes, so a parent that tracks
 * `OnOpen` and `OnClose` opens and closes it through that prop. The header
 * shows when `hasTitle` or `hasButton` says the `title` or `button` slot is filled.
 */
export const Accordion = Html.component({
	name: 'Accordion',
	props: Schema.Struct({
		openByDefault: Schema.optional(Schema.Boolean),
		buttonClass: Schema.optional(Schema.String),
		contentClass: Schema.optional(Schema.String),
		forceOpen: Schema.optional(Schema.Boolean),
		overflowVisible: Schema.optional(Schema.Boolean),
		divider: Schema.optional(Schema.Boolean),
		/** The root's classes, as the old `class` fell through to it. */
		class: Schema.optional(Schema.String),
		hasTitle: Schema.optional(Schema.Boolean),
		hasButton: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ open: Schema.Boolean, settledOpen: Schema.Boolean }),
	message: Message,
	events: AccordionEvents,
	slots: ['title', 'button', 'summary', 'body'],
}).make({
	init: ($) => ({
		open: $.props.openByDefault ?? false,
		settledOpen: $.props.openByDefault ?? false,
	}),
	update: {
		Toggled: ($, { open }) =>
			$.props.forceOpen
				? $.model
				: $.evolve({ open }).emit(open ? AccordionEvents.OnOpen() : AccordionEvents.OnClose()),
		Settled: ($, { open }) => $.evolve({ settledOpen: open }),
		ChangedOpenByDefault: ($, { open }) => $.evolve({ open }),
	},
	subscriptions: ({ props }) => [
		Subscription.make('openByDefault', props.openByDefault ?? false, (open) =>
			Stream.make(Message.ChangedOpenByDefault({ open })),
		),
	],
	view: (h, model) => {
		const {
			buttonClass,
			contentClass,
			forceOpen = false,
			overflowVisible = false,
			divider = false,
			hasTitle = false,
			hasButton = false,
		} = h.props
		const isOpen = model.open || forceOpen
		const dropdown = (classes: string) =>
			!forceOpen && DropdownIcon(h).class(classes, isOpen && 'rotate-180')
		const header = (classes: string, icon: string) =>
			hasButton ? h.slots.button : h.div.class(classes).children(h.slots.title, dropdown(icon))
		return Collapsible(h, {
			props: { open: isOpen, keepMounted: true },
			onEmit: {
				Toggled: ({ open }) => Message.Toggled({ open }),
				Settled: ({ open }) => Message.Settled({ open }),
			},
			view: (collapsible) => {
				const toggle = (classes: string) =>
					collapsible.trigger(h.button.class(buttonClass ?? classes))
				return collapsible
					.root(h.div.class(h.props.class))
					.children(
						(hasTitle || hasButton) &&
							(divider
								? h.div
										.class('flex items-center gap-4 mb-4')
										.children(
											toggle(
												'group flex items-center gap-1 bg-transparent m-0 p-0 border-none cursor-pointer',
											).children(
												header(
													'flex items-center gap-1 whitespace-nowrap transition-colors text-primary group-hover:text-contrast',
													'size-5 transition-transform duration-300 shrink-0 text-secondary group-hover:text-primary',
												),
											),
											h.hr.class('h-px w-full border-none bg-divider').attr('aria-hidden', 'true'),
										)
								: toggle('flex flex-col gap-2 bg-transparent m-0 p-0 border-none').children(
										header(
											'flex items-center gap-1 w-full text-contrast',
											'ml-auto size-5 transition-transform duration-300 shrink-0 text-contrast',
										),
										h.slots.summary,
									)),
						collapsible
							.panel(
								h.div.class(
									'collapsible-panel',
									overflowVisible && isOpen && model.settledOpen && 'overflow-visible',
								),
							)
							?.children(h.div.class(contentClass).children(h.slots.body)),
					)
			},
		})
	},
})
