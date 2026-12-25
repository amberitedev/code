import './Checkbox.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import FilterIcon from '@modrinth/assets/icons/filter.svg?view'
import FunnelPlusIcon from '@modrinth/assets/icons/funnel-plus.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Menu } from 'effect/ui/kit'

import { defineMessages } from '../../composables/i18n.ts'
import { IconSchema } from '../../icons/Icon.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { type TransitionHook, TransitionGroup } from '../../transition.ts'
import { menuPositionerClass } from '../floating/ActionMenu.ts'
import { Button } from './buttons/Button.ts'
import { ButtonFrame } from './buttons/ButtonFrame.ts'
import { Input } from './inputs/Input.ts'

const messages = defineMessages({
	add: { id: 'filter-bar.add', defaultMessage: 'Add' },
	clear: { id: 'filter-bar.clear', defaultMessage: 'Clear' },
	clearNamedFilter: { id: 'filter-bar.clear-named-filter', defaultMessage: 'Clear {name} filter' },
	noOptions: { id: 'filter-bar.no-options', defaultMessage: 'No options available.' },
	noSearchResults: { id: 'filter-bar.no-search-results', defaultMessage: 'No options found.' },
	selectAll: { id: 'filter-bar.select-all', defaultMessage: 'Select all' },
	selected: { id: 'filter-bar.selected', defaultMessage: '{count} selected' },
})

export const DropdownFilterCategory = Schema.Struct({
	key: Schema.String,
	label: Schema.String,
	options: Schema.Array(
		Schema.Struct({
			value: Schema.String,
			label: Schema.String,
			/** The key of the one of `sections` it is listed under. */
			section: Schema.optionalKey(Schema.String),
		}),
	),
	/** Headings between the options. One shows while an option under it does. */
	sections: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				key: Schema.String,
				label: Schema.String,
				icon: Schema.optional(IconSchema),
			}),
		),
	),
	/** One option, toggled straight from the add menu instead of opening a list. */
	direct: Schema.optionalKey(Schema.Boolean),
	/** A search field above the options, for a long list such as game versions. */
	searchable: Schema.optionalKey(Schema.Boolean),
	searchPlaceholder: Schema.optionalKey(Schema.String),
	/** How wide its options are, such as `22rem`. */
	width: Schema.optionalKey(Schema.String),
	/** A switch under the options that changes which are listed, such as "Show all versions". */
	toggle: Schema.optionalKey(Schema.Struct({ label: Schema.String, checked: Schema.Boolean })),
})
export type DropdownFilterCategory = typeof DropdownFilterCategory.Type

export const DropdownQuickFilter = Schema.Struct({
	key: Schema.String,
	value: Schema.String,
	label: Schema.String,
	icon: Schema.optional(IconSchema),
})
export type DropdownQuickFilter = typeof DropdownQuickFilter.Type

/** The picked values by category key. */
export const DropdownFilterValue = Schema.Record(Schema.String, Schema.Array(Schema.String))
export type DropdownFilterValue = typeof DropdownFilterValue.Type

export const DropdownFilterBarEvents = UiSchema.TaggedEnum({
	Changed: { key: Schema.String, values: Schema.Array(Schema.String) },
	ClearedAll: {},
	/** A category's `toggle` was switched. */
	Toggled: { key: Schema.String, checked: Schema.Boolean },
	/** An option was hovered or reached with the keys, for prefetching. */
	Hovered: { key: Schema.String, value: Schema.String },
})

const Message = UiSchema.TaggedEnum({
	ToggledAddMenu: { open: Schema.Boolean },
	/** The category whose options show beside the add menu. */
	ToggledCategory: { key: Schema.String, open: Schema.Boolean },
	/** The category whose own button's menu is open. */
	ToggledPill: { key: Schema.String, open: Schema.Boolean },
	Searched: { query: Schema.String },
	Picked: { key: Schema.String, item: Schema.String },
	Highlighted: { key: Schema.String, item: Schema.NullOr(Schema.String) },
	Cleared: { key: Schema.String },
	ClickedClearAll: {},
})

type Message = typeof Message.Type

const Model = Schema.Struct({
	adding: Schema.Boolean,
	category: Schema.NullOr(Schema.String),
	pill: Schema.NullOr(Schema.String),
	query: Schema.String,
})

// Menu item ids. An option's value is anything, so it never meets the others.
const OPTION = 'option:'
const SECTION = 'section:'
const CLEAR = 'clear'
const TOGGLE = 'toggle'

const toggled = (values: ReadonlyArray<string>, value: string) =>
	values.includes(value) ? values.filter((each) => each !== value) : [...values, value]

/** The values picking a section's heading gives: all of its options, or none once all are picked. */
const sectionToggled = (
	{ options }: DropdownFilterCategory,
	picked: ReadonlyArray<string>,
	section: string,
) => {
	const values = options.filter((option) => option.section === section).map(({ value }) => value)
	return values.every((value) => picked.includes(value))
		? picked.filter((value) => !values.includes(value))
		: [...new Set([...picked, ...values])]
}

/** The category with the picked values it no longer lists, such as a snapshot while those hide. */
const withPicked = (
	category: DropdownFilterCategory,
	values: ReadonlyArray<string>,
): DropdownFilterCategory => {
	const missing = values.filter((value) => !category.options.some((each) => each.value === value))
	return missing.length === 0
		? category
		: {
				...category,
				options: [...category.options, ...missing.map((value) => ({ value, label: value }))],
			}
}

const animateChip = (entering: boolean): TransitionHook => {
	return (chip, done) => {
		if (!(chip instanceof HTMLElement) || matchMedia('(prefers-reduced-motion: reduce)').matches)
			return done()
		const gap = Number.parseFloat(getComputedStyle(chip.parentElement ?? chip).columnGap) || 0
		const shown = {
			width: `${chip.getBoundingClientRect().width}px`,
			marginRight: '0px',
			opacity: 1,
			transform: 'translateX(0)',
		}
		const hidden = {
			width: '0px',
			marginRight: `${-gap}px`,
			opacity: 0,
			transform: 'translateX(0.5rem)',
		}
		Object.assign(chip.style, { overflow: 'hidden', flexShrink: '0', whiteSpace: 'nowrap' })
		const animation = chip.animate(entering ? [hidden, shown] : [shown, hidden], {
			duration: 200,
			easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
			fill: entering ? 'none' : 'forwards',
		})
		animation.onfinish = animation.oncancel = () => {
			Object.assign(chip.style, { overflow: '', flexShrink: '', whiteSpace: '' })
			done()
		}
	}
}
const animateChipIn = animateChip(true)
const animateChipOut = animateChip(false)

const chipClass = (compact: boolean) =>
	`max-w-[16rem] !rounded-xl ${compact ? '!h-8 !px-3' : '!h-9'}`

const popupClass =
	'floating-expand flex flex-col rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl outline-none'
const rowClass =
	'w-full shrink-0 cursor-pointer items-center bg-surface-4 px-4 text-left outline-none transition-all duration-150'
const smallButtonClass =
	'text-sm font-semibold text-secondary outline-none transition-colors hover:text-contrast data-[highlighted]:text-contrast'

/**
 * Modrinth's `DropdownFilterBar`, on the kit's `Menu`: quick filters, a button per applied category
 * opening its options, and "Add" opening the categories, each with its options beside it. With
 * `inline` every category has a button and there is no "Add". The owner keeps `value` and applies
 * `Changed` and `ClearedAll`.
 */
export const DropdownFilterBar = Html.component({
	name: 'DropdownFilterBar',
	props: Schema.Struct({
		/** Names the bar for a screen reader. */
		label: Schema.String,
		categories: Schema.Array(DropdownFilterCategory),
		value: DropdownFilterValue,
		/** Values picked with one click, before the categories. */
		quickFilters: Schema.optional(Schema.Array(DropdownQuickFilter)),
		inline: Schema.optional(Schema.Boolean),
		/** Smaller, for the row under a toolbar. */
		compact: Schema.optional(Schema.Boolean),
		addLabel: Schema.optional(Schema.String),
		clearLabel: Schema.optional(Schema.String),
		/** Shown for a category with nothing to pick yet. */
		emptyOptionsLabel: Schema.optional(Schema.String),
		/** Shown when a search finds nothing. */
		emptySearchLabel: Schema.optional(Schema.String),
		/** False hides the button that clears every filter. */
		showClear: Schema.optional(Schema.Boolean),
		/** False hides the leading filter icon, for a bar that follows other filters. */
		showIcon: Schema.optional(Schema.Boolean),
		/** Classes over the add button's own. */
		addClass: Schema.optional(Schema.String),
	}),
	model: Model,
	message: Message,
	events: DropdownFilterBarEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: () => ({ adding: false, category: null, pill: null, query: '' }),
	update: {
		ToggledAddMenu: ($, { open }) => $.set({ adding: open, category: null, pill: null, query: '' }),
		ToggledCategory: ($, { key, open }) =>
			open
				? $.evolve({ category: key, query: '' })
				: $.model.category === key
					? $.evolve({ category: null })
					: $.model,
		ToggledPill: ($, { key, open }) =>
			open
				? $.set({ adding: false, category: null, pill: key, query: '' })
				: $.model.pill === key
					? $.evolve({ pill: null })
					: $.model,
		Searched: ($, { query }) => $.evolve({ query }),
		Picked: ($, { key, item }) => {
			const picked = $.props.value[key] ?? []
			if (item === CLEAR) return $.emit(DropdownFilterBarEvents.Changed({ key, values: [] }))
			if (item === TOGGLE) {
				const toggle = $.props.categories.find((category) => category.key === key)?.toggle
				return toggle === undefined
					? $.model
					: $.emit(DropdownFilterBarEvents.Toggled({ key, checked: !toggle.checked }))
			}
			if (item.startsWith(SECTION)) {
				const category = $.props.categories.find((category) => category.key === key)
				return category === undefined
					? $.model
					: $.emit(
							DropdownFilterBarEvents.Changed({
								key,
								values: sectionToggled(category, picked, item.slice(SECTION.length)),
							}),
						)
			}
			return $.emit(
				DropdownFilterBarEvents.Changed({
					key,
					values: toggled(picked, item.slice(OPTION.length)),
				}),
			)
		},
		Highlighted: ($, { key, item }) =>
			item?.startsWith(OPTION) === true
				? $.emit(DropdownFilterBarEvents.Hovered({ key, value: item.slice(OPTION.length) }))
				: $.model,
		Cleared: ($, { key }) =>
			$.evolve({ pill: null }).emit(DropdownFilterBarEvents.Changed({ key, values: [] })),
		ClickedClearAll: ($) => $.emit(DropdownFilterBarEvents.ClearedAll()),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { value, quickFilters = [], inline = false, compact = false, showClear = true } = h.props
		const picked = (key: string) => value[key] ?? []
		const categories = h.props.categories.map((category) =>
			withPicked(category, picked(category.key)),
		)
		const chipSize = compact ? 'sm' : 'lg'

		// A quick filter's own button shows its value, so the pills leave it out.
		const covered = (key: string, values: ReadonlyArray<string>) =>
			quickFilters.some((quick) => quick.key === key) &&
			values.every((each) =>
				quickFilters.some((quick) => quick.key === key && quick.value === each),
			)
		const applied = Object.keys(value)
		const shown = (
			inline
				? categories.filter(({ direct }) => direct !== true)
				: categories.toSorted((a, b) => applied.indexOf(a.key) - applied.indexOf(b.key))
		).filter(
			({ key }) =>
				// An open menu keeps its button after its last option is let go.
				model.pill === key || ((inline || picked(key).length > 0) && !covered(key, picked(key))),
		)
		const addable = categories.filter(
			({ key, options }) =>
				!covered(
					key,
					options.map((option) => option.value),
				),
		)
		const clearable = showClear && shown.some(({ key }) => picked(key).length > 0)

		const optionsMenu = (
			category: DropdownFilterCategory,
			{
				key,
				open,
				onOpenChange,
				parentItem,
				opener,
			}: {
				readonly key: string
				readonly open: boolean
				readonly onOpenChange: (open: boolean) => Message
				/** The add menu's item this menu opens beside. */
				readonly parentItem?: string
				readonly opener: (parts: {
					readonly button: <B extends View.PartTarget<'button'>>(
						element: B,
					) => ReturnType<B['attr']>
					readonly item: <B extends View.PartTarget<'div'>>(element: B) => ReturnType<B['attr']>
					readonly opensUp: boolean
				}) => View.Content<Message>
			},
		) => {
			const values = picked(category.key)
			const query = open && category.searchable === true ? model.query.trim().toLowerCase() : ''
			const options = category.options.filter(
				(option) =>
					option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query),
			)
			// A category's own button opens a `MultiSelect`, with a look a little off the add menu's.
			const own = parentItem === undefined
			const sectionsOf = (option: (typeof options)[number] | undefined) =>
				category.sections?.find(({ key }) => key === option?.section)
			const headings = [...new Set(options.map(sectionsOf))].flatMap((section) => {
				const size = category.options.filter((each) => each.section === section?.key).length
				return section !== undefined && size > 1 ? [section] : []
			})
			const allPicked = (section: string) =>
				category.options.every((each) => each.section !== section || values.includes(each.value))
			return Menu(h, {
				key,
				props: {
					open,
					items: [
						{
							value: CLEAR,
							label: intl.formatMessage(messages.clear),
							disabled: values.length === 0,
						},
						...options.flatMap((option, index) => {
							const section = sectionsOf(option)
							return [
								...(section !== undefined &&
								section !== sectionsOf(options[index - 1]) &&
								headings.includes(section)
									? [
											{
												value: SECTION + section.key,
												label: intl.formatMessage(
													allPicked(section.key) ? messages.clear : messages.selectAll,
												),
											},
										]
									: []),
								{
									value: OPTION + option.value,
									label: option.label,
									checked: values.includes(option.value),
								},
							]
						}),
						...(category.toggle === undefined
							? []
							: [
									{
										value: TOGGLE,
										label: category.toggle.label,
										checked: category.toggle.checked,
									},
								]),
					],
					...(parentItem === undefined
						? { side: 'bottom' as const, align: 'start' as const, sideOffset: 8 }
						: { parentItem, sideOffset: 8, delay: 0 }),
					collisionPadding: 8,
					// The options above are already the ones that match. A query, even an empty one, turns off
					// the menu's own typeahead, so only a searchable menu has one.
					...(category.searchable === true ? { filter: null, query: open ? model.query : '' } : {}),
				},
				onEmit: {
					RequestedOpen: () => onOpenChange(true),
					RequestedClose: () => onOpenChange(false),
					Picked: ({ value }) => Message.Picked({ key: category.key, item: value }),
					Highlighted: ({ value }) => Message.Highlighted({ key: category.key, item: value }),
					RequestedQuery: ({ query }) => Message.Searched({ query }),
					Settled: () => undefined,
				},
				view: (menu) => {
					const list = category.searchable === true ? menu.list(h.div) : h.div
					return h.span.class('contents').children(
						opener({
							button: (element) => menu.trigger({ element }),
							item: (element) => menu.submenuTrigger(element),
							opensUp: menu.side === 'top',
						}),
						menu.mounted &&
							menu.positioner(h.div.class(menuPositionerClass)).children(
								menu
									.popup(
										h.div.class(
											popupClass,
											'overflow-hidden',
											own
												? 'max-h-(--available-height) w-(--anchor-width) min-w-[18rem] max-w-[calc(100vw-1rem)] data-[side=top]:shadow-[0_-25px_50px_-12px_rgb(0,0,0,0.25)]'
												: 'max-h-[min(70vh,32rem,var(--available-height))] w-72 max-w-[calc(100vw-1rem)]',
										),
									)
									.style({ width: category.width })
									.attr('aria-label', category.label)
									.children(
										category.searchable === true &&
											h.div
												.class(
													'flex shrink-0 border-0 border-b border-solid border-b-surface-5',
													!own && 'py-1.5',
												)
												.children(
													Input(h, {
														key: 'search',
														value: open ? model.query : '',
														icon: SearchIcon,
														placeholder:
															category.searchPlaceholder ??
															intl.formatMessage(commonMessages.searchPlaceholder),
														wrapperClass: own ? 'm-2 grow' : 'mx-1 grow bg-surface-4',
														inputClass: own ? undefined : 'mx-1.5',
														input: menu.input,
													}),
												),
										list.class('flex min-h-0 flex-col').children(
											h.div
												.key('selection')
												.class(
													'flex shrink-0 items-center justify-between gap-3 border-0 border-b border-solid border-b-surface-5 px-4 py-2.5 text-sm',
												)
												.children(
													h.span
														.class('font-semibold text-secondary')
														.children(
															intl.formatMessage(messages.selected, { count: values.length }),
														),
													menu
														.item({
															element: h.div.key(CLEAR),
															value: CLEAR,
															closeOnClick: false,
														})
														.class(
															values.length === 0
																? 'cursor-not-allowed text-sm font-semibold text-secondary opacity-50 outline-none'
																: `cursor-pointer ${smallButtonClass}`,
														)
														.children(intl.formatMessage(messages.clear)),
												),
											options.length === 0
												? h.div
														.key('empty')
														.class(
															own
																? 'mb-2 p-4 text-center text-sm text-secondary'
																: 'px-4 py-3.5 text-base font-medium text-secondary',
														)
														.children(
															query === ''
																? (h.props.emptyOptionsLabel ??
																		intl.formatMessage(messages.noOptions))
																: (h.props.emptySearchLabel ??
																		intl.formatMessage(messages.noSearchResults)),
														)
												: h.div
														.key('options')
														.class(
															'flex min-h-0 flex-col overflow-y-auto',
															own && 'max-h-[500px] overscroll-contain',
														)
														.children(
															options.flatMap((option, index) => {
																const checked = values.includes(option.value)
																const section = sectionsOf(option)
																const item = menu
																	.checkboxItem({
																		element: h.div.key(option.value),
																		value: OPTION + option.value,
																	})
																	.class(
																		rowClass,
																		'flex gap-2.5 text-contrast hover:brightness-115 data-[highlighted]:brightness-115',
																		own ? 'py-3' : 'py-3.5',
																		checked && 'brightness-115',
																	)
																	.children(
																		h.span
																			.class(
																				'min-w-0 flex-1 truncate font-semibold leading-tight',
																				checked ? 'text-contrast' : 'text-primary',
																			)
																			.children(option.label),
																		checked && checkMark(h),
																	)
																if (
																	section === undefined ||
																	section === sectionsOf(options[index - 1])
																)
																	return [item]
																return [
																	h.div
																		.key(SECTION + section.key)
																		.class(
																			'flex shrink-0 items-center justify-between gap-3 border-0 border-solid border-surface-5 px-4 text-sm font-semibold text-secondary',
																			own ? 'h-10 pt-2 pb-1' : 'py-2.5',
																			index > 0 && 'border-t',
																		)
																		.children(
																			h.span
																				.class('flex min-w-0 items-center gap-2')
																				.children(
																					!own &&
																						section
																							.icon?.(h)
																							.class('size-4 shrink-0')
																							.attr('aria-hidden', 'true'),
																					h.span.class('min-w-0 truncate').children(section.label),
																				),
																			headings.includes(section) &&
																				menu
																					.item({
																						element: h.div.key(SECTION),
																						value: SECTION + section.key,
																						closeOnClick: false,
																					})
																					.class('shrink-0 cursor-pointer', smallButtonClass)
																					.children(
																						intl.formatMessage(
																							allPicked(section.key)
																								? messages.clear
																								: messages.selectAll,
																						),
																					),
																		),
																	item,
																]
															}),
														),
											category.toggle !== undefined &&
												h.div
													.key('toggle')
													.class(
														'shrink-0 border-0 border-t border-solid border-t-surface-5 px-3 py-3',
													)
													.children(
														menu
															.checkboxItem({ element: h.div.key(TOGGLE), value: TOGGLE })
															.class(
																'group flex w-fit cursor-pointer items-center gap-3 text-contrast outline-none hover:brightness-(--hover-brightness) data-[highlighted]:brightness-(--hover-brightness)',
															)
															.children(
																h.span
																	.attr('aria-hidden', 'true')
																	.class(
																		'checkbox-shadow flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-[1px] border-solid group-active:scale-95',
																		category.toggle.checked
																			? 'border-transparent bg-brand text-brand-inverted'
																			: 'border-surface-5 bg-checkbox-bg text-primary',
																	)
																	.children(
																		category.toggle.checked &&
																			CheckIcon(h).attr('stroke-width', '3'),
																	),
																category.toggle.label,
															),
													),
										),
									),
							),
					)
				},
			})
		}

		const clearButton = (key: string, name: string) =>
			h.button
				.key('clear')
				.attrs({
					type: 'button',
					'aria-label': intl.formatMessage(messages.clearNamedFilter, { name }),
				})
				.class(
					'flex cursor-pointer items-center justify-center rounded border-none bg-transparent p-0.5 text-secondary transition-colors hover:text-contrast',
				)
				.on('click', Message.Cleared({ key }))
				.children(XIcon(h).class('size-4 text-primary').attr('aria-hidden', 'true'))

		const chipContent = h.div.class(
			'flex min-w-0 max-w-full items-center gap-2 sm:max-w-80',
			compact ? 'min-h-6' : 'min-h-8',
		)

		const chip = (category: DropdownFilterCategory) => {
			const values = picked(category.key)
			if (category.direct === true)
				return h.div
					.key(category.key)
					.class('flex min-w-0 max-w-full')
					.children(
						ButtonFrame(h.div, { size: chipSize })
							.class(chipClass(compact), '!cursor-default overflow-hidden text-left')
							.children(
								chipContent.children(
									h.span
										.class('min-w-0 flex-1 truncate font-semibold text-contrast')
										.children(category.label),
									clearButton(category.key, category.label),
								),
							),
					)
			const open = model.pill === category.key
			const some = values.length > 0
			return h.div
				.key(category.key)
				.class('relative flex min-w-0 max-w-full')
				.children(
					optionsMenu(category, {
						key: `pill:${category.key}`,
						open,
						onOpenChange: (open) => Message.ToggledPill({ key: category.key, open }),
						opener: ({ button, opensUp }) =>
							button(
								Button(h, { type: some ? 'base' : 'outlined', size: chipSize }).class(
									chipClass(compact),
									'overflow-hidden text-left',
									!some && '!font-medium !text-primary',
								),
							).children(
								chipContent.children(
									h.span.class('min-w-0 flex-1 truncate').children(
										some
											? [
													h.span.class('font-medium').children(`${category.label}:`),
													h.span.class('ml-1 font-semibold text-contrast').children(
														values.length === 1
															? category.options.find(({ value }) => value === values[0])?.label
															: intl.formatMessage(messages.selected, {
																	count: values.length,
																}),
													),
												]
											: category.label,
									),
									h.span.class('flex shrink-0 items-center gap-1.5').children(
										// The clear button lies here, as a button can't hold another.
										some && h.span.class('size-5'),
										some && h.span.class('h-5 w-px shrink-0 bg-surface-5'),
										ChevronLeftIcon(h)
											.class(
												'size-5 shrink-0 text-secondary transition-transform duration-150',
												open && !opensUp
													? '[transform:rotate(90deg)]'
													: '[transform:rotate(-90deg)]',
											)
											.attr('aria-hidden', 'true'),
									),
								),
							),
					}),
					some &&
						h.div
							.key('clear')
							.class(
								'absolute inset-y-0 flex items-center',
								compact ? 'right-[45px]' : 'right-[49px]',
							)
							.children(clearButton(category.key, category.label)),
				)
		}

		const addMenu = () =>
			Menu(h, {
				key: 'add',
				props: {
					open: model.adding,
					items: addable.map((category) => ({
						value: category.key,
						label: category.label,
						checked: category.direct === true && picked(category.key).length > 0,
					})),
					side: 'bottom',
					align: 'start',
					sideOffset: 8,
					collisionPadding: 8,
				},
				onEmit: {
					RequestedOpen: () => Message.ToggledAddMenu({ open: true }),
					RequestedClose: () => Message.ToggledAddMenu({ open: false }),
					Picked: ({ value: key }) => {
						const only = addable.find((category) => category.key === key)?.options[0]
						return only && Message.Picked({ key, item: OPTION + only.value })
					},
					Highlighted: () => undefined,
					RequestedQuery: () => undefined,
					Settled: () => undefined,
				},
				view: (menu) =>
					h.span.class('contents').children(
						menu
							.trigger({
								element: Button(h, { type: 'outlined', size: compact ? 'sm' : 'md' }).class(
									compact &&
										'!h-8 !gap-1.5 !rounded-xl !px-3 !font-medium !text-primary [&>svg]:!size-4 [&>svg]:!text-primary',
									h.props.addClass,
								),
							})
							.children(
								(compact ? FunnelPlusIcon : PlusIcon)(h).attr('aria-hidden', 'true'),
								h.span.children(h.props.addLabel ?? intl.formatMessage(messages.add)),
							),
						menu.mounted &&
							menu.positioner(h.div.class(menuPositionerClass)).children(
								menu
									.popup(
										h.div.class(
											popupClass,
											'max-h-(--available-height) w-[max(250px,var(--anchor-width))] overflow-x-hidden overflow-y-auto',
										),
									)
									.children(
										addable.map((category) => {
											if (category.direct === true) {
												const checked = picked(category.key).length > 0
												return menu
													.checkboxItem({ element: h.div.key(category.key), value: category.key })
													.class(addRowClass, checked && 'brightness-110')
													.children(h.span.children(category.label), checked && checkMark(h))
											}
											return optionsMenu(category, {
												key: `category:${category.key}`,
												open: model.category === category.key,
												onOpenChange: (open) =>
													Message.ToggledCategory({ key: category.key, open }),
												parentItem: category.key,
												opener: ({ item }) =>
													menu
														.item({ element: item(h.div), value: category.key })
														.class(addRowClass, 'data-[popup-open]:brightness-110')
														.children(
															h.span.children(category.label),
															ChevronRightIcon(h)
																.class('size-5 shrink-0 text-secondary')
																.attr('aria-hidden', 'true'),
														),
											})
										}),
									),
							),
					),
			})

		return TransitionGroup(h, {
			key: 'chips',
			props: { css: false, onEnter: animateChipIn, onLeave: animateChipOut },
			view: (chips) =>
				h.div
					.attrs({ role: 'group', 'aria-label': h.props.label })
					.class('flex min-w-0 flex-wrap items-center gap-2', compact ? 'min-h-8' : 'min-h-10')
					.children(
						h.props.showIcon !== false &&
							FilterIcon(h)
								.key('icon')
								.class('size-5 shrink-0 text-primary')
								.attr('aria-hidden', 'true'),
						quickFilters.map((quick) => {
							const active = picked(quick.key).includes(quick.value)
							return chips
								.el(
									Button(h, { type: active ? 'base' : 'outlined', size: chipSize })
										.key(`quick:${quick.key}:${quick.value}`)
										.attr('aria-pressed', active ? 'true' : 'false')
										.class(
											chipClass(compact),
											'shrink-0 !gap-1.5 !font-medium',
											active ? '!bg-button-bgSelected !text-button-textSelected' : '!text-primary',
										),
								)
								.on('click', Message.Picked({ key: quick.key, item: OPTION + quick.value }))
								.children(quick.icon?.(h).attr('aria-hidden', 'true'), quick.label)
						}),
						shown.map((category) => chips.el(chip(category))),
						((!inline && addable.length > 0) || clearable) &&
							h.div
								.key('add')
								.class('flex min-w-0 max-w-full items-center gap-2', compact ? 'h-8' : 'h-10')
								.children(
									!inline && addable.length > 0 && addMenu(),
									clearable &&
										Button(h, { type: 'quiet', size: compact ? 'sm' : 'md' })
											.on('click', Message.ClickedClearAll())
											.children(h.props.clearLabel ?? intl.formatMessage(messages.clear)),
								),
					),
		})
	},
})

const addRowClass = `${rowClass} flex h-12 justify-between gap-1 text-base font-semibold text-primary hover:brightness-110 data-[highlighted]:brightness-110`

const checkMark = (h: Html.H<Message>) =>
	h.span
		.class('flex shrink-0 items-center justify-center text-brand')
		.children(CheckIcon(h).class('size-5').attr('aria-hidden', 'true'))
