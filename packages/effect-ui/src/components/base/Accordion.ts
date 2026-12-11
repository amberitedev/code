import './Accordion.css'

import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const scoped = 'data-v-f55f5905'

const Message = UiSchema.TaggedEnum({
	ClickedToggle: {},
	ChangedOpenByDefault: { open: Schema.Boolean },
	EndedTransition: {},
})

export const AccordionEvents = UiSchema.TaggedEnum({
	/** The user opened it. */
	OnOpen: {},
	/** The user closed it. */
	OnClose: {},
})

// Every `transitionend` inside the content, as Vue's `@transitionend` heard bubbled ones too.
const TransitionEnds = Mount.makeStream('AccordionTransitionEnds', {}, (element: HTMLElement) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const listener = () => Queue.offerUnsafe(queue, Message.EndedTransition())
				element.addEventListener('transitionend', listener)
				return listener
			}),
			(listener) => Effect.sync(() => element.removeEventListener('transitionend', listener)),
		),
	),
)

/**
 * A titled section that folds its body away. It keeps whether it is open, starting from
 * `openByDefault` and following it when it changes, so a parent that tracks `OnOpen` and
 * `OnClose` opens and closes it through that prop (the old `open()` and `close()`).
 *
 * The header shows when the `title` or `button` slot is filled, which `hasTitle` and `hasButton`
 * say. The old `button` slot's `open` is the parent's own copy of that state.
 *
 * ```ts
 * Accordion(h, {
 *   props: { openByDefault: model.open, hasTitle: true, class: 'w-full' },
 *   onEmit: { OnOpen: () => Msg.Opened(), OnClose: () => Msg.Closed() },
 *   slots: { title: 'Worlds', body: h.div.children(...) },
 * })
 * ```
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
	model: Schema.Struct({ toggledOpen: Schema.Boolean, showOverflow: Schema.Boolean }),
	message: Message,
	events: AccordionEvents,
	slots: ['title', 'button', 'summary', 'body'],
}).make({
	init: ($) => ({
		toggledOpen: $.props.openByDefault ?? false,
		showOverflow: $.props.openByDefault ?? false,
	}),
	update: {
		ClickedToggle: ($) =>
			$.props.forceOpen
				? $.model
				: $.model.toggledOpen
					? $.evolve({ showOverflow: false, toggledOpen: false }).emit(AccordionEvents.OnClose())
					: $.evolve({ toggledOpen: true }).emit(AccordionEvents.OnOpen()),
		ChangedOpenByDefault: ($, { open }) =>
			$.evolve({
				showOverflow: (showOverflow) => open && showOverflow,
				toggledOpen: open,
			}),
		EndedTransition: ($) =>
			$.model.toggledOpen || $.props.forceOpen ? $.evolve({ showOverflow: true }) : $.model,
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
		const isOpen = model.toggledOpen || forceOpen
		const dropdown = (classes: string) =>
			!forceOpen &&
			DropdownIcon(h)
				.attr(scoped, '')
				.class(classes, isOpen && 'rotate-180')
		const header = (classes: string, icon: string) =>
			hasButton
				? h.slots.button
				: h.div.attr(scoped, '').class(classes).children(h.slots.title, dropdown(icon))
		const toggle = (classes: string) =>
			h.button
				.attr(scoped, '')
				.class(buttonClass ?? classes)
				.on('click', Message.ClickedToggle())
		return h.div
			.attr(scoped, '')
			.class(h.props.class)
			.children(
				(hasTitle || hasButton) &&
					(divider
						? h.div
								.attr(scoped, '')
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
									h.hr
										.attr(scoped, '')
										.class('h-px w-full border-none bg-divider')
										.attr('aria-hidden', 'true'),
								)
						: toggle('flex flex-col gap-2 bg-transparent m-0 p-0 border-none').children(
								header(
									'flex items-center gap-1 w-full text-contrast',
									'ml-auto size-5 transition-transform duration-300 shrink-0 text-contrast',
								),
								h.slots.summary,
							)),
				h.div
					.attr(scoped, '')
					.class(
						'accordion-content',
						isOpen && 'open',
						overflowVisible && model.showOverflow && 'overflow-visible',
					)
					.onMount(TransitionEnds())
					.children(
						h.div.attr(scoped, '').children(
							h.div
								.attr(scoped, '')
								.class(contentClass)
								.attr('inert', isOpen ? undefined : '')
								.children(h.slots.body),
						),
					),
			)
	},
})
