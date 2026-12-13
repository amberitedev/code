import './SegmentedControl.css'

import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Button } from './buttons/Button.ts'

const STAGGER_DELAY = '175ms'

const Indicator = Schema.Struct({ left: Schema.Number, right: Schema.Number })

const Message = UiSchema.TaggedEnum({
	Measured: { indicator: Schema.NullOr(Indicator), animate: Schema.Boolean },
	EnabledTransitions: {},
	Clicked: { index: Schema.Number },
})

export const SegmentedControlEvents = UiSchema.TaggedEnum({
	Selected: { index: Schema.Number },
})

// Measures the selected button whenever the selection or the items change, and on resize.
const MeasureIndicator = Mount.makeStream(
	'MeasureIndicator',
	{ args: { selected: Schema.Number, items: Schema.Array(Schema.String) } },
	(container: HTMLElement, first, changes) =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.gen(function* () {
				let args = first
				const window = container.ownerDocument.defaultView ?? globalThis.window
				const measure = (animate: boolean) => {
					const buttons = Array.from(container.querySelectorAll<HTMLElement>(':scope > button'))
					const element = buttons[args.selected]
					Queue.offerUnsafe(
						queue,
						Message.Measured({
							indicator: element
								? {
										left: element.offsetLeft,
										right: container.clientWidth - element.offsetLeft - element.offsetWidth,
									}
								: null,
							animate,
						}),
					)
					// A jump turns transitions off; they come back on the next frame.
					if (!animate) {
						window.requestAnimationFrame(() =>
							Queue.offerUnsafe(queue, Message.EnabledTransitions()),
						)
					}
				}
				measure(false)
				const observer = new ResizeObserver(() => measure(false))
				observer.observe(container)
				yield* Effect.addFinalizer(() => Effect.sync(() => observer.disconnect()))
				yield* Effect.forkScoped(
					Stream.runForEach(changes, (next) =>
						Effect.sync(() => {
							const itemsChanged = next.items.join('\u0000') !== args.items.join('\u0000')
							const selectedChanged = next.selected !== args.selected
							args = next
							if (itemsChanged) measure(false)
							else if (selectedChanged) measure(true)
						}),
					),
				)
			}),
		),
)

/**
 * A pill row picking one of `items` (labels), with a sliding highlight. The owner keeps
 * `selected` (an index) and answers `Selected`. `neutralItems` are indexes shown in grey.
 */
export const SegmentedControl = Html.component({
	name: 'SegmentedControl',
	props: Schema.Struct({
		items: Schema.Array(Schema.String),
		selected: Schema.Number,
		ariaLabel: Schema.String,
		neutralItems: Schema.optional(Schema.Array(Schema.Number)),
		disabled: Schema.optional(Schema.Boolean),
		fullWidth: Schema.optional(Schema.Boolean),
		equalWidth: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		indicator: Schema.NullOr(Indicator),
		left: Schema.String,
		right: Schema.String,
		transitions: Schema.Boolean,
	}),
	message: Message,
	events: SegmentedControlEvents,
}).make({
	init: () => ({
		indicator: null,
		left: '0ms',
		right: '0ms',
		transitions: false,
	}),
	update: ($, message) =>
		Message.match(message, {
			Measured: ({ indicator, animate }) => {
				if (!indicator) return $.evolve({ indicator: null })
				const movingLeft = $.model.indicator !== null && indicator.left < $.model.indicator.left
				const delays = {
					left: movingLeft ? '0ms' : STAGGER_DELAY,
					right: movingLeft ? STAGGER_DELAY : '0ms',
				}
				return !animate || $.model.indicator === null
					? $.evolve({
							...delays,
							indicator,
							transitions: false,
						})
					: $.evolve({ ...delays, indicator })
			},
			EnabledTransitions: () => $.evolve({ transitions: true }),
			Clicked: ({ index }) => $.emit(SegmentedControlEvents.Selected({ index })),
		}),
	view: (h, model) => {
		const {
			items,
			selected,
			ariaLabel,
			neutralItems = [],
			disabled = false,
			fullWidth = false,
			equalWidth = false,
		} = h.props
		const tone = neutralItems.includes(selected) ? 'neutral' : 'brand'
		const layout = equalWidth
			? 'inline-grid w-fit auto-cols-fr grid-flow-col'
			: fullWidth
				? 'flex w-full'
				: 'inline-flex'
		return h.div
			.attrs({ role: 'radiogroup', 'aria-label': ariaLabel })
			.class(
				'relative h-9 items-center gap-0.5 rounded-xl border border-solid border-surface-5 p-px shadow-[0_1px_3px_rgba(0,0,0,0.15)]',
				layout,
				disabled && 'opacity-50',
				h.props.class,
			)
			.style({ '--v1e54021c': model.left, '--v17bccf32': model.right })
			.onMount(MeasureIndicator({ selected, items: [...items] }))
			.children(
				model.indicator &&
					h.div
						.key('indicator')
						.class(
							'indicator pointer-events-none absolute inset-y-px rounded-md',
							model.transitions && 'indicator-transition',
						)
						.attr('data-tone', tone)
						.style({ left: `${model.indicator.left}px`, right: `${model.indicator.right}px` })
						.attr('aria-hidden', 'true'),
				items.map((label, index) =>
					Button(h, {
						type: 'quiet',
						size: 'sm',
						interaction: index === selected ? 'none' : 'surface',
						disabled,
					})
						.key(label)
						.attrs({ role: 'radio', 'aria-checked': index === selected ? 'true' : 'false' })
						.class(
							'relative z-[1] !rounded-md !px-3 !font-medium disabled:!opacity-100',
							index === selected && tone === 'brand' ? '!text-brand' : '!text-contrast',
							fullWidth && 'flex-1',
						)
						.on('click', Message.Clicked({ index }))
						.children(label),
				),
			)
	},
})
