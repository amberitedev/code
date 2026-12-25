import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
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
	ClickedFooter: {},
})

const Events = UiSchema.TaggedEnum({ Selected: { value: Schema.String }, FooterClicked: {} })

/** The link-like button under a list, such as "Show all versions", its eye struck out while `on`. */
export const ComboboxFooter = <M>(
	h: Html.H<M>,
	{ label, on, onClick }: { readonly label: string; readonly on: boolean; readonly onClick: M },
) =>
	h.button
		.key('footer')
		.attr('type', 'button')
		.class(
			'flex w-full cursor-pointer items-center justify-center gap-1.5 border-0 border-t border-solid border-surface-5 bg-transparent py-3 text-center text-sm font-semibold text-secondary transition-colors hover:text-contrast',
		)
		// Pressing it leaves the focus where it is, so the list stays open.
		.on('mousedown', () => undefined, { preventDefault: 'always' })
		.on('click', onClick)
		.children(on ? EyeOffIcon(h).class('size-4') : EyeIcon(h).class('size-4'), label)

/** Drawn before an option's label as it is, such as a version's channel. */
type Badge = <M>(h: Html.H<M>) => View.Content<M>
const BadgeSchema = Schema.declare((u: unknown): u is Badge => typeof u === 'function')

// The kit's Select keeping its own `open`, so a caller adds a select without a Model field for it.
export const OwnedSelect = Html.component({
	name: 'Combobox',
	props: Schema.Struct({
		options: Schema.Array(
			Schema.Struct({
				value: Schema.String,
				label: Schema.String,
				subLabel: Schema.optional(Schema.String),
				icon: Schema.optional(IconSchema),
				badge: Schema.optional(BadgeSchema),
			}),
		),
		value: Schema.String,
		label: Schema.optional(Schema.String),
		size: Schema.optional(Schema.Literals(['sm', 'md', 'lg'])),
		class: Schema.optional(Schema.String),
		triggerClass: Schema.optional(Schema.String),
		menuClass: Schema.optional(Schema.String),
		maxHeight: Schema.optional(Schema.Number),
		/** Shown while `value` is none of the options. */
		placeholder: Schema.optional(Schema.String),
		disabled: Schema.optional(Schema.Boolean),
		footer: Schema.optional(Schema.Struct({ label: Schema.String, on: Schema.Boolean })),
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
		ClickedFooter: ($) => $.emit(Events.FooterClicked()),
	},
	view: (h, open) => {
		const { options, value, footer } = h.props
		const picked = options.find((option) => option.value === value)
		return Select(h, {
			props: {
				open,
				items: options.map((option) => ({ value: option.value, label: option.label })),
				value: picked === undefined ? null : value,
				disabled: h.props.disabled === true,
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
						.class(
							'w-full min-w-full !justify-between overflow-hidden text-left',
							h.props.triggerClass,
						)
						.children(
							h.div
								.class('flex min-w-0 items-center gap-2')
								.children(
									h.slots.prefix,
									h.span
										.class(
											'min-w-0 truncate leading-tight',
											h.props.triggerClass === undefined && 'font-medium',
											picked === undefined ? 'text-secondary opacity-70' : 'text-inherit',
										)
										.children(picked?.label ?? h.props.placeholder),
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
											'floating-expand data-[side=top]:[--floating-expand-origin:bottom] flex w-(--anchor-width) flex-col overflow-hidden rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl outline-none',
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
																	option.badge?.(h),
																	h.div
																		.class('flex flex-col gap-1.5')
																		.children(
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
																			option.subLabel !== undefined &&
																				h.span
																					.class('text-sm text-secondary')
																					.children(option.subLabel),
																		),
																),
															selected &&
																CheckIcon(h)
																	.attr('aria-hidden', 'true')
																	.class('size-4 shrink-0 text-(--color-selected-icon)'),
														)
												}),
											),
										footer !== undefined &&
											ComboboxFooter(h, { ...footer, onClick: Message.ClickedFooter() }),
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
		triggerClass,
		menuClass,
		maxHeight,
		placeholder,
		disabled,
		footer,
	}: {
		readonly key: string
		readonly options: ReadonlyArray<{
			readonly value: V
			readonly label: string
			/** A second line under the label, which only the list shows. */
			readonly subLabel?: string | undefined
			readonly icon?: Icon | undefined
			readonly badge?: Badge | undefined
		}>
		readonly value: V
		readonly onSelect: (value: V) => M
		/** Drawn before the picked option's label, such as an icon or "Sort by:". */
		readonly prefix?: View.Content<M> | undefined
		/** Names the button for a screen reader when the prefix is only an icon. */
		readonly label?: string | undefined
		readonly size?: 'sm' | 'md' | 'lg' | undefined
		/** Classes for the wrapper, such as its width. */
		readonly class?: string | undefined
		/** Classes for the button itself, such as a pill's shape. */
		readonly triggerClass?: string | undefined
		/** Classes for the list, such as a `min-w-*` past the button's width. */
		readonly menuClass?: string | undefined
		/** The list's height before it scrolls, in pixels. 300 when left out. */
		readonly maxHeight?: number | undefined
		/** Shown while `value` is none of the options. */
		readonly placeholder?: string | undefined
		readonly disabled?: boolean | undefined
		/** A button under the list that changes what it offers, such as "Show all versions". */
		readonly footer?:
			| { readonly label: string; readonly on: boolean; readonly onClick: M }
			| undefined
	},
) =>
	OwnedSelect(h, {
		key,
		props: {
			options: options.map(({ value, label, subLabel, icon, badge }) => ({
				value: String(value),
				label,
				subLabel,
				icon,
				badge,
			})),
			value: String(value),
			label,
			size,
			class: className,
			triggerClass,
			menuClass,
			maxHeight,
			placeholder,
			disabled,
			footer: footer && { label: footer.label, on: footer.on },
		},
		onEmit: {
			Selected: ({ value: picked }) => {
				const option = options.find((each) => String(each.value) === picked)
				return option === undefined ? undefined : onSelect(option.value)
			},
			FooterClicked: () => footer?.onClick,
		},
		slots: { prefix },
	})
