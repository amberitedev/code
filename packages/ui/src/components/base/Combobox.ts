import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Select } from 'effect/ui/kit'

import { type Icon, IconSchema } from '../../icons/Icon.ts'
import { ButtonFrame } from './buttons/ButtonFrame.ts'

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	Picked: { value: Schema.String },
})

const Events = UiSchema.TaggedEnum({ Selected: { value: Schema.String } })

// The kit's Select keeping its own `open`, so a caller adds a select without a Model field for it.
export const OwnedSelect = Html.component({
	name: 'Combobox',
	props: Schema.Struct({
		options: Schema.Array(
			Schema.Struct({
				value: Schema.String,
				label: Schema.String,
				icon: Schema.optional(IconSchema),
			}),
		),
		value: Schema.String,
		label: Schema.optional(Schema.String),
		size: Schema.optional(Schema.Literals(['md', 'lg'])),
		class: Schema.optional(Schema.String),
		menuClass: Schema.optional(Schema.String),
		maxHeight: Schema.optional(Schema.Number),
	}),
	model: Schema.Boolean,
	message: Message,
	events: Events,
	slots: ['prefix'],
	restore: false,
}).make({
	init: () => false,
	update: {
		RequestedOpen: ($) => $.set(true),
		RequestedClose: ($) => $.set(false),
		Picked: ($, { value }) => $.set(false).emit(Events.Selected({ value })),
	},
	view: (h, open) => {
		const { options, value } = h.props
		return Select(h, {
			props: {
				open,
				items: options.map((option) => ({ value: option.value, label: option.label })),
				value,
				modal: false,
				alignItemWithTrigger: false,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.RequestedOpen(),
				RequestedClose: () => Message.RequestedClose(),
				Picked: ({ value }) => (typeof value === 'string' ? Message.Picked({ value }) : undefined),
				Settled: () => undefined,
			},
			view: (select) =>
				h.div.class('relative inline-block', h.props.class ?? 'w-full').children(
					ButtonFrame(select.trigger(h.button), { size: h.props.size ?? 'md' })
						.attr('aria-label', h.props.label)
						.class('w-full min-w-full !justify-between overflow-hidden text-left')
						.children(
							h.div
								.class('flex min-w-0 items-center gap-2')
								.children(
									h.slots.prefix,
									h.span
										.class('min-w-0 truncate font-medium leading-tight text-inherit')
										.children(options.find((option) => option.value === value)?.label),
								),
							// A `transform`, not `rotate`, as the old chevron turned.
							ChevronLeftIcon(h).class(
								'size-5 shrink-0 transition-transform duration-150',
								open && select.side !== 'top'
									? '[transform:rotate(90deg)]'
									: '[transform:rotate(-90deg)]',
							),
						),
					select.mounted &&
						// The browser gives a popover a box of its own; the popup draws the list instead.
						select
							.positioner(
								h.div.class('z-[100005] m-0 overflow-visible border-0 bg-transparent p-0'),
							)
							.children(
								select
									.popup(
										h.div.class(
											'floating-expand data-[side=top]:[--floating-expand-origin:bottom] flex w-(--anchor-width) flex-col overflow-hidden rounded-lg border border-solid border-(--color-divider-dark) bg-surface-4 shadow-(--shadow-floating) outline-none',
											h.props.menuClass,
										),
									)
									.children(
										h.div
											.class('flex flex-col overflow-y-auto')
											.style({ maxHeight: `${h.props.maxHeight ?? 300}px` })
											.children(
												options.map((option) => {
													const selected = option.value === value
													return select
														.item({ element: h.div.key(option.value), value: option.value })
														.class(
															'flex cursor-pointer items-center justify-between gap-2.5 px-4 py-3 text-left transition-all duration-150 outline-none',
															selected
																? 'bg-button-bgSelected text-button-textSelected'
																: 'bg-surface-4 text-contrast hover:brightness-115 data-[highlighted]:brightness-115',
														)
														.children(
															h.div
																.class('flex min-w-0 items-center gap-2')
																.children(
																	option.icon !== undefined &&
																		option
																			.icon(h)
																			.attr('aria-hidden', 'true')
																			.class('size-5 shrink-0 text-primary'),
																	select
																		.itemText(
																			h.div.class(
																				'leading-tight',
																				selected
																					? 'font-semibold text-contrast'
																					: 'font-medium text-primary',
																			),
																		)
																		.children(option.label),
																),
															selected &&
																CheckIcon(h)
																	.attr('aria-hidden', 'true')
																	.class('size-4 shrink-0 text-(--color-selected-icon)'),
														)
												}),
											),
									),
							),
				),
		})
	},
})

/**
 * A button showing the picked option that opens a list of all of them, the old `Combobox`:
 * `Combobox(h, { key: 'sort', options, value, onSelect, prefix: SortIcon(h) })`. It fills its
 * parent unless `class` gives it a width, such as `w-max`, and the list is as wide as the button.
 */
export const Combobox = <M, V extends string | number>(
	h: Html.H<M>,
	{
		key,
		options,
		value,
		onSelect,
		prefix,
		label,
		size,
		class: className,
		menuClass,
		maxHeight,
	}: {
		readonly key: string
		readonly options: ReadonlyArray<{
			readonly value: V
			readonly label: string
			readonly icon?: Icon | undefined
		}>
		readonly value: V
		readonly onSelect: (value: V) => M
		/** Drawn before the picked option's label, such as an icon or "Sort by:". */
		readonly prefix?: View.Content<M> | undefined
		/** Names the button for a screen reader when the prefix is only an icon. */
		readonly label?: string | undefined
		readonly size?: 'md' | 'lg' | undefined
		/** Classes for the wrapper, such as its width. */
		readonly class?: string | undefined
		/** Classes for the list, such as a `min-w-*` past the button's width. */
		readonly menuClass?: string | undefined
		/** The list's height before it scrolls, in pixels. 300 when left out. */
		readonly maxHeight?: number | undefined
	},
) =>
	OwnedSelect(h, {
		key,
		props: {
			options: options.map(({ value, label, icon }) => ({ value: String(value), label, icon })),
			value: String(value),
			label,
			size,
			class: className,
			menuClass,
			maxHeight,
		},
		onEmit: {
			Selected: ({ value: picked }) => {
				const option = options.find((each) => String(each.value) === picked)
				return option === undefined ? undefined : onSelect(option.value)
			},
		},
		slots: { prefix },
	})
