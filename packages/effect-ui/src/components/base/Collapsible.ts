import './Collapsible.css'

import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({
	Mounted: {},
	ChangedCollapsed: { collapsed: Schema.Boolean },
	Opened: {},
	Closed: {},
	EndedTransition: {},
})

const nextFrame = Effect.callback<void>((resume) => {
	const id = requestAnimationFrame(() => resume(Effect.void))
	return Effect.sync(() => cancelAnimationFrame(id))
})

const WaitForFrame = Command.make('CollapsibleWaitForFrame', {}, () => nextFrame)

// The root's own `transitionend`, not one bubbled from its content.
const TransitionEnds = Mount.makeStream('CollapsibleTransitionEnds', {}, (element: HTMLElement) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const listener = (event: Event) => {
					if (event.target === element) Queue.offerUnsafe(queue, Message.EndedTransition())
				}
				element.addEventListener('transitionend', listener)
				return listener
			}),
			(listener) => Effect.sync(() => element.removeEventListener('transitionend', listener)),
		),
	),
)

/**
 * Folds its body away while `collapsed`, animating its height after the first frame. A
 * collapsed body is `display: none` once folded. `class` goes on the inner element, as the old
 * attributes did.
 */
export const Collapsible = Html.component({
	name: 'Collapsible',
	props: Schema.Struct({
		collapsed: Schema.Boolean,
		baseClass: Schema.optional(Schema.String),
		overflowVisible: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		collapsed: Schema.Boolean,
		shouldAnimate: Schema.Boolean,
		isHidden: Schema.Boolean,
		isOpen: Schema.Boolean,
		isFullyOpen: Schema.Boolean,
	}),
	message: Message,
	slots: ['body'],
}).make({
	init: ($) =>
		$.set({
			collapsed: $.props.collapsed,
			shouldAnimate: false,
			isHidden: $.props.collapsed,
			isOpen: !$.props.collapsed,
			isFullyOpen: !$.props.collapsed,
		}).run(WaitForFrame.make({}).pipe(Command.map(() => Message.Mounted()))),
	update: {
		Mounted: ($) => $.evolve({ shouldAnimate: true }),
		ChangedCollapsed: ($, { collapsed }) => {
			if (collapsed === $.model.collapsed) return $.model
			const { shouldAnimate } = $.model
			if (!collapsed) {
				return shouldAnimate
					? $.evolve({ collapsed, isHidden: false, isFullyOpen: false }).run(
							WaitForFrame.make({}).pipe(Command.map(() => Message.Opened())),
						)
					: $.evolve({ collapsed, isHidden: false, isOpen: true, isFullyOpen: true })
			}
			// Overflow goes back to hidden before the height starts to close, so content is clipped.
			return shouldAnimate
				? $.evolve({ collapsed, isFullyOpen: false }).run(
						WaitForFrame.make({}).pipe(Command.map(() => Message.Closed())),
					)
				: $.evolve({ collapsed, isFullyOpen: false, isOpen: false, isHidden: true })
		},
		Opened: ($) => $.evolve({ isOpen: true }),
		Closed: ($) => $.evolve({ isOpen: false }),
		EndedTransition: ($) =>
			$.props.collapsed ? $.evolve({ isHidden: true }) : $.evolve({ isFullyOpen: true }),
	},
	subscriptions: ({ props }) => [
		Subscription.make('collapsed', props.collapsed, (collapsed) =>
			Stream.make(Message.ChangedCollapsed({ collapsed })),
		),
	],
	view: (h, model) =>
		h.div
			.class(
				'accordion-content',
				h.props.baseClass ?? '',
				model.isOpen && 'open',
				!model.shouldAnimate && 'no-transition',
				h.props.overflowVisible && model.isFullyOpen && 'overflow-visible',
			)
			.style({ display: model.isHidden ? 'none' : undefined })
			.onMount(TransitionEnds())
			.children(
				h.div
					.class(h.props.class)
					.attr('inert', h.props.collapsed ? '' : undefined)
					.children(h.slots.body),
			),
})
