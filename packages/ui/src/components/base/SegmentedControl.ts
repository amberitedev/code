import './SegmentedControl.css'

import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tabs } from 'effect/ui/kit'

import { Button } from './buttons/Button.ts'

const Message = UiSchema.TaggedEnum({
	Picked: { index: Schema.Number },
})

export const SegmentedControlEvents = UiSchema.TaggedEnum({
	Selected: { index: Schema.Number },
})

/**
 * A pill row picking one of `items` (labels), with a sliding highlight, on the kit's `Tabs`. The
 * owner keeps `selected` (an index) and answers `Selected`. `neutralItems` are indexes shown in grey.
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
	model: Schema.Null,
	message: Message,
	events: SegmentedControlEvents,
}).make({
	init: () => null,
	update: {
		Picked: ($, { index }) => $.emit(SegmentedControlEvents.Selected({ index })),
	},
	view: (h) => {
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
		return Tabs(h, {
			props: {
				value: String(selected),
				tabs: items.map((_, index) => ({ value: String(index), disabled })),
			},
			onEmit: { Selected: ({ value }) => Message.Picked({ index: Number(value) }) },
			view: (tabs) =>
				tabs
					.list(
						tabs.root(
							h.div
								.attr('aria-label', ariaLabel)
								.class(
									'relative h-9 items-center gap-0.5 rounded-xl border border-solid border-surface-5 p-px shadow-[0_1px_3px_rgba(0,0,0,0.15)]',
									layout,
									disabled && 'opacity-50',
									h.props.class,
								),
						),
					)
					.children(
						tabs.indicator(
							h.div
								.class('segmented-indicator pointer-events-none absolute inset-y-px rounded-md')
								.attrs({ 'data-tone': tone, 'aria-hidden': 'true' }),
						),
						...items.map((label, index) =>
							tabs
								.tab({
									element: Button(h, {
										type: 'quiet',
										size: 'sm',
										interaction: index === selected ? 'none' : 'surface',
										disabled,
									})
										.key(label)
										.class(
											'relative z-[1] !rounded-md !px-3 !font-medium disabled:!opacity-100',
											index === selected && tone === 'brand' ? '!text-brand' : '!text-contrast',
											fullWidth && 'flex-1',
										),
									value: String(index),
								})
								.children(label),
						),
					),
		})
	},
})
