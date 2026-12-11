import './ScrollablePanel.css'

import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const scoped = 'data-v-bed94dec'

const Message = UiSchema.TaggedEnum({
	Scrolled: { atTop: Schema.Boolean, atBottom: Schema.Boolean },
})

// Where the pane's scroll sits, on every scroll and resize.
const ScrollEdges = Mount.makeStream('ScrollEdges', {}, (pane: HTMLElement) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.gen(function* () {
			const read = () =>
				Queue.offerUnsafe(
					queue,
					Message.Scrolled({
						atTop: pane.scrollTop <= 0,
						atBottom: Math.ceil(pane.scrollTop + pane.offsetHeight) >= pane.scrollHeight,
					}),
				)
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					const observer = new ResizeObserver(read)
					observer.observe(pane)
					pane.addEventListener('scroll', read)
					return observer
				}),
				(observer) =>
					Effect.sync(() => {
						observer.disconnect()
						pane.removeEventListener('scroll', read)
					}),
			)
		}),
	),
)

/** A column that scrolls past 19rem and fades its edges where more content is hidden. */
export const ScrollablePanel = Html.component({
	name: 'ScrollablePanel',
	props: Schema.Struct({
		disableScrolling: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ atTop: Schema.Boolean, atBottom: Schema.Boolean }),
	message: Message,
	slots: ['default'],
}).make({
	init: () => ({ atTop: true, atBottom: false }),
	update: ($, { atTop, atBottom }) =>
		atTop === $.model.atTop && atBottom === $.model.atBottom ? $.model : { atTop, atBottom },
	view: (h, model) => {
		const scrolling = h.props.disableScrolling !== true
		return h.div
			.attr(scoped, '')
			.class('scrollable-pane-wrapper', h.props.class)
			.children(
				h.div
					.attr(scoped, '')
					.class(
						'wrapper-wrapper',
						!model.atTop && scrolling && 'top-fade',
						!model.atBottom && scrolling && 'bottom-fade',
					)
					.children(
						h.div
							.attr(scoped, '')
							.class(scrolling && 'max-h-[19rem]', 'scrollable-pane')
							.onMount(ScrollEdges())
							.children(h.slots.default),
					),
			)
	},
})
