import '../floating/ActionMenu.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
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
import { menuItemClass, menuPopupClass, menuPositionerClass } from '../floating/ActionMenu.ts'
import { Button } from './buttons/Button.ts'

const messages = defineMessages({
	add: { id: 'filter-bar.add', defaultMessage: 'Add' },
	clear: { id: 'filter-bar.clear', defaultMessage: 'Clear' },
	clearNamedFilter: { id: 'filter-bar.clear-named-filter', defaultMessage: 'Clear {name} filter' },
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
	/** Classes for its list, such as a width. */
	menuClass: Schema.optionalKey(Schema.String),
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

// Menu item ids. An option's value is anything, so it never meets the other two.
const OPTION = 'option:'
const CLEAR = 'clear'
const TOGGLE = 'toggle'

const toggled = (values: ReadonlyArray<string>, value: string) =>
	values.includes(value) ? values.filter((each) => each !== value) : [...values, value]

/** A category's button in the bar: joined to its clear button once something is picked. */
const pillClass = (compact: boolean) =>
	`max-w-[16rem] !rounded-xl ${compact ? '!h-8 !px-3 !text-sm' : '!h-9'}`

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
		const {
			categories,
			value,
			quickFilters = [],
			inline = false,
			compact = false,
			showClear = true,
		} = h.props
		const picked = (key: string) => value[key] ?? []

		// A quick filter's own button shows its value, so the pills leave it out.
		const covered = (key: string, values: ReadonlyArray<string>) =>
			values.length > 0 &&
			values.every((each) =>
				quickFilters.some((quick) => quick.key === key && quick.value === each),
			)
		const shown = categories.filter(({ key, direct, options }) =>
			inline
				? direct !== true &&
					!covered(
						key,
						options.map((option) => option.value),
					)
				: // An open menu keeps its button after its last option is let go.
					model.pill === key || (picked(key).length > 0 && !covered(key, picked(key))),
		)
		const addable = categories.filter(
			({ key, options }) =>
				!covered(
					key,
					options.map((option) => option.value),
				),
		)
		const anyPicked = Object.values(value).some((values) => values.length > 0)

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
				}) => View.Content<Message>
			},
		) => {
			const values = picked(category.key)
			const query = open && category.searchable === true ? model.query.trim().toLowerCase() : ''
			const options = category.options.filter((option) =>
				option.label.toLowerCase().includes(query),
			)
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
						...options.map((option) => ({
							value: OPTION + option.value,
							label: option.label,
							checked: values.includes(option.value),
						})),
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
						: { parentItem, sideOffset: 10, alignOffset: -8 }),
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
						}),
						menu.mounted &&
							menu.positioner(h.div.class(menuPositionerClass)).children(
								menu
									.popup(h.div.class(menuPopupClass, category.menuClass ?? 'min-w-60'))
									.attr('aria-label', category.label)
									.children(
										category.searchable === true &&
											h.label
												.class(
													'mb-1 flex h-10 items-center gap-2 rounded-md bg-(--color-input-bg) px-3 text-secondary',
												)
												.children(
													SearchIcon(h).class('size-5 shrink-0').attr('aria-hidden', 'true'),
													menu
														.input(
															h.input.class(
																'!min-h-0 w-full min-w-0 !border-0 !bg-transparent !p-0 text-base font-medium text-primary !shadow-none !outline-hidden placeholder:text-secondary',
															),
														)
														.attr(
															'placeholder',
															category.searchPlaceholder ??
																intl.formatMessage(commonMessages.searchPlaceholder),
														),
												),
										list.class('flex min-h-0 flex-col').children(
											h.div
												.key('selection')
												.class(
													'flex items-center justify-between gap-3 px-3 py-1.5 text-sm font-semibold',
												)
												.children(
													h.span
														.class('text-secondary')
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
															'text-secondary outline-none',
															values.length === 0
																? 'cursor-not-allowed opacity-50'
																: 'cursor-pointer hover:text-contrast data-[highlighted]:text-contrast',
														)
														.children(intl.formatMessage(messages.clear)),
												),
											h.div
												.key('options')
												.class('flex max-h-80 flex-col overflow-y-auto')
												.children(
													options.length === 0 &&
														h.div
															.class('px-3 py-2 text-base font-medium text-secondary')
															.children(
																(category.options.length === 0
																	? h.props.emptyOptionsLabel
																	: h.props.emptySearchLabel) ??
																	intl.formatMessage(commonMessages.noResultsFoundLabel),
															),
													options.flatMap((option, index) => {
														const checked = values.includes(option.value)
														const section =
															option.section !== options[index - 1]?.section &&
															category.sections?.find(({ key }) => key === option.section)
														const item = menu
															.checkboxItem({
																element: h.div.key(option.value),
																value: OPTION + option.value,
															})
															.class(menuItemClass, 'shrink-0', checkTone(checked))
															.children(
																h.span.class('min-w-0 truncate').children(option.label),
																checkMark(h, checked),
															)
														return section
															? [
																	h.div
																		.key(`section:${section.key}`)
																		.class(
																			'flex shrink-0 items-center gap-2 px-3 py-2.5 text-sm font-semibold text-secondary',
																			index > 0 &&
																				'mt-1 border-0 border-t border-solid border-surface-5',
																		)
																		.children(
																			section
																				.icon?.(h)
																				.class('size-4 shrink-0')
																				.attr('aria-hidden', 'true'),
																			h.span.class('min-w-0 truncate').children(section.label),
																		),
																	item,
																]
															: [item]
													}),
												),
											category.toggle !== undefined && [
												menu.separator(h.div.key('separator').class('my-1 h-px bg-surface-5')),
												menu
													.checkboxItem({ element: h.div.key(TOGGLE), value: TOGGLE })
													.class(menuItemClass, checkTone(category.toggle.checked))
													.children(category.toggle.label, checkMark(h, category.toggle.checked)),
											],
										),
									),
							),
					)
				},
			})
		}

		const clearButton = (category: DropdownFilterCategory, name: string) =>
			h.button
				.attrs({
					type: 'button',
					'aria-label': intl.formatMessage(messages.clearNamedFilter, { name }),
				})
				.class(
					'flex h-full shrink-0 cursor-pointer items-center rounded-r-xl border-none bg-transparent pr-2.5 pl-1 text-secondary hover:text-contrast',
				)
				.on('click', Message.Cleared({ key: category.key }))
				.children(XIcon(h).class('size-4').attr('aria-hidden', 'true'))

		const appliedFrame = h.div.class(
			'flex max-w-[16rem] items-center rounded-xl bg-button-bg text-primary',
			compact ? 'h-8 text-sm' : 'h-9 text-base',
		)

		const pill = (category: DropdownFilterCategory) => {
			const values = picked(category.key)
			const first =
				category.options.find((option) => option.value === values[0])?.label ?? values[0]
			if (category.direct === true) {
				return appliedFrame
					.key(category.key)
					.children(
						h.span
							.class('min-w-0 truncate pl-3 font-semibold text-contrast')
							.children(first ?? category.label),
						clearButton(category, first ?? category.label),
					)
			}
			const menu = (trigger: ReturnType<typeof Button<Message>>) =>
				optionsMenu(category, {
					key: `pill:${category.key}`,
					open: model.pill === category.key,
					onOpenChange: (open) => Message.ToggledPill({ key: category.key, open }),
					opener: ({ button }) =>
						button(trigger).children(
							h.span
								.class('min-w-0 truncate')
								.children(
									values.length === 0
										? category.label
										: [
												h.span.class('font-medium').children(`${category.label}: `),
												h.span
													.class('font-semibold text-contrast')
													.children(
														values.length === 1
															? first
															: intl.formatMessage(messages.selected, { count: values.length }),
													),
											],
								),
							DropdownIcon(h).class('size-5 shrink-0 text-secondary').attr('aria-hidden', 'true'),
						),
				})
			return values.length === 0
				? h.div
						.key(category.key)
						.class('contents')
						.children(
							menu(
								Button(h, { type: 'outlined' }).class(
									pillClass(compact),
									'!font-medium !text-primary',
								),
							),
						)
				: appliedFrame
						.key(category.key)
						.children(
							menu(
								Button(h, { type: 'quiet', interaction: 'none' }).class(
									pillClass(compact),
									'!shrink !pr-1 !font-medium',
								),
							),
							h.span.class('h-5 w-px shrink-0 bg-surface-5'),
							clearButton(category, category.label),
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
										'!gap-1.5 !rounded-xl !px-3 !font-medium !text-primary [&>svg]:!text-primary',
									h.props.addClass,
								),
							})
							.children(
								(compact ? FunnelPlusIcon : PlusIcon)(h).attr('aria-hidden', 'true'),
								h.span.children(h.props.addLabel ?? intl.formatMessage(messages.add)),
							),
						menu.mounted &&
							menu.positioner(h.div.class(menuPositionerClass)).children(
								menu.popup(h.div.class(menuPopupClass, 'min-w-56')).children(
									addable.map((category) => {
										if (category.direct === true) {
											const checked = picked(category.key).length > 0
											return menu
												.checkboxItem({ element: h.div.key(category.key), value: category.key })
												.class(menuItemClass, checkTone(checked))
												.children(category.label, checkMark(h, checked))
										}
										return optionsMenu(category, {
											key: `category:${category.key}`,
											open: model.category === category.key,
											onOpenChange: (open) => Message.ToggledCategory({ key: category.key, open }),
											parentItem: category.key,
											opener: ({ item }) =>
												menu
													.item({ element: item(h.div), value: category.key })
													.class(menuItemClass, 'text-contrast data-[popup-open]:bg-surface-4')
													.children(
														category.label,
														ChevronRightIcon(h)
															.class('ml-auto text-secondary')
															.attr('aria-hidden', 'true'),
													),
										})
									}),
								),
							),
					),
			})

		return h.div
			.attrs({ role: 'group', 'aria-label': h.props.label })
			.class('flex flex-wrap items-center gap-2', compact ? 'min-h-8' : 'min-h-10')
			.children(
				h.props.showIcon !== false &&
					FilterIcon(h).class('size-5 shrink-0 text-primary').attr('aria-hidden', 'true'),
				quickFilters.map((quick) => {
					const active = picked(quick.key).includes(quick.value)
					return Button(h, { type: active ? 'base' : 'outlined' })
						.key(`quick:${quick.key}:${quick.value}`)
						.attr('aria-pressed', active ? 'true' : 'false')
						.class(
							pillClass(compact),
							'!gap-1.5 !font-medium',
							active ? '!bg-button-bgSelected !text-button-textSelected' : '!text-primary',
						)
						.on('click', Message.Picked({ key: quick.key, item: OPTION + quick.value }))
						.children(quick.icon?.(h).attr('aria-hidden', 'true'), quick.label)
				}),
				shown.map(pill),
				!inline && addable.length > 0 && addMenu(),
				showClear &&
					anyPicked &&
					Button(h, { type: 'quiet', size: compact ? 'sm' : 'md' })
						.on('click', Message.ClickedClearAll())
						.children(h.props.clearLabel ?? intl.formatMessage(messages.clear)),
			)
	},
})

const checkTone = (checked: boolean) =>
	checked ? 'text-contrast' : 'text-primary hover:text-contrast data-[highlighted]:text-contrast'

const checkMark = (h: Html.H<Message>, checked: boolean) =>
	h.span
		.class('ml-auto box-content flex size-5 shrink-0 pl-2 text-brand')
		.children(checked && CheckIcon(h).class('size-5').attr('aria-hidden', 'true'))
