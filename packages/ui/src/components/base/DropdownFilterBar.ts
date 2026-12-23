import '../floating/FloatingMenu.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import FilterIcon from '@modrinth/assets/icons/filter.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import type { View } from 'effect/ui'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { Button } from './buttons/Button.ts'
import { ButtonFrame } from './buttons/ButtonFrame.ts'

const messages = defineMessages({
	add: { id: 'filter-bar.add', defaultMessage: 'Add' },
	clear: { id: 'filter-bar.clear', defaultMessage: 'Clear' },
	clearNamedFilter: { id: 'filter-bar.clear-named-filter', defaultMessage: 'Clear {name} filter' },
	selected: { id: 'filter-bar.selected', defaultMessage: '{count} selected' },
})

export const DropdownFilterCategory = Schema.Struct({
	key: Schema.String,
	label: Schema.String,
	options: Schema.Array(Schema.Struct({ value: Schema.String, label: Schema.String })),
	/** One option, toggled straight from the add menu instead of opening a list. */
	direct: Schema.optionalKey(Schema.Boolean),
})
export type DropdownFilterCategory = typeof DropdownFilterCategory.Type

export const DropdownFilterBarEvents = UiSchema.TaggedEnum({
	Changed: { key: Schema.String, values: Schema.Array(Schema.String) },
	ClearedAll: {},
})

const Message = UiSchema.TaggedEnum({
	ToggledAddMenu: { open: Schema.Boolean },
	ToggledCategoryMenu: { key: Schema.NullOr(Schema.String) },
	PickedCategory: { key: Schema.NullOr(Schema.String) },
	Toggled: { key: Schema.String, value: Schema.String },
	Cleared: { key: Schema.String },
	ClickedClearAll: {},
})

type Message = typeof Message.Type

const Model = Schema.Struct({
	adding: Schema.Boolean,
	/** The category the add menu shows the options of. */
	category: Schema.NullOr(Schema.String),
	/** The applied category whose menu is open. */
	editing: Schema.NullOr(Schema.String),
})

const rowClass =
	'flex w-full cursor-pointer items-center justify-between gap-4 rounded-lg border-none bg-transparent px-3 py-2 text-left text-base font-semibold text-primary hover:bg-button-bg hover:text-contrast'

/** A button opening a panel below it, in the old dropdown theme. */
const popover = (
	h: Html.H<Message>,
	{
		key,
		open,
		onOpenChange,
		triggerClass,
		triggerContent,
		panel,
	}: {
		readonly key: string
		readonly open: boolean
		readonly onOpenChange: (open: boolean) => Message
		readonly triggerClass?: string | undefined
		readonly triggerContent: ReadonlyArray<View.Content<Message, never>>
		readonly panel: View.Content<Message, never>
	},
) =>
	Popover(h, {
		key,
		props: { open, side: 'bottom', align: 'start', sideOffset: 8, collisionPadding: 8 },
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Settled: () => undefined,
		},
		view: (part) =>
			h.span.class('contents').children(
				part
					.trigger({
						element: ButtonFrame(h.button, {
							type: 'outlined',
							size: 'md',
							nativeType: 'button',
						}).class(triggerClass),
					})
					.children(...triggerContent),
				part
					.portal(h.div)
					?.children(
						part
							.positioner(h.div.key('positioner').class('v-popper--theme-dropdown'))
							.children(
								part
									.popup(
										h.div.class('floating-menu v-popper__inner text-sm font-medium text-contrast'),
									)
									.children(panel),
							),
					),
			),
	})

/**
 * Modrinth's `DropdownFilterBar`: a filter icon, a button per applied category opening its options,
 * "Add" opening the categories and then one category's options, and "Clear". The owner keeps the
 * picked values, `value` by category key, and applies `Changed` and `ClearedAll`.
 */
export const DropdownFilterBar = Html.component({
	name: 'DropdownFilterBar',
	props: Schema.Struct({
		/** Names the bar for a screen reader. */
		label: Schema.String,
		categories: Schema.Array(DropdownFilterCategory),
		value: Schema.Record(Schema.String, Schema.Array(Schema.String)),
		addLabel: Schema.optional(Schema.String),
		clearLabel: Schema.optional(Schema.String),
		/** False hides the leading filter icon, for a bar that follows other filters. */
		showIcon: Schema.optional(Schema.Boolean),
		/** Classes over the add button's own. */
		addClass: Schema.optional(Schema.String),
	}),
	model: Model,
	message: Message,
	events: DropdownFilterBarEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ adding: false, category: null, editing: null }),
	update: {
		ToggledAddMenu: ($, { open }) => $.set({ adding: open, category: null, editing: null }),
		ToggledCategoryMenu: ($, { key }) => $.set({ adding: false, category: null, editing: key }),
		PickedCategory: ($, { key }) => $.evolve({ category: key }),
		Toggled: ($, { key, value }) => {
			const picked = $.props.value[key] ?? []
			return $.emit(
				DropdownFilterBarEvents.Changed({
					key,
					values: picked.includes(value)
						? picked.filter((each) => each !== value)
						: [...picked, value],
				}),
			)
		},
		Cleared: ($, { key }) =>
			$.evolve({ editing: null }).emit(DropdownFilterBarEvents.Changed({ key, values: [] })),
		ClickedClearAll: ($) => $.emit(DropdownFilterBarEvents.ClearedAll()),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { categories, value } = h.props
		const picked = (key: string) => value[key] ?? []
		const applied = categories.filter((category) => picked(category.key).length > 0)
		const options = (category: DropdownFilterCategory) =>
			category.options.map((option) => {
				const checked = picked(category.key).includes(option.value)
				return h.button
					.key(option.value)
					.attrs({
						type: 'button',
						role: 'menuitemcheckbox',
						'aria-checked': checked ? 'true' : 'false',
					})
					.class(rowClass, checked && 'text-contrast')
					.on('click', Message.Toggled({ key: category.key, value: option.value }))
					.children(
						h.span.class('min-w-0 truncate').children(option.label),
						checked ? CheckIcon(h).class('size-5 shrink-0 text-brand') : h.span.class('size-5'),
					)
			})
		const panel = () =>
			h.div.attr('role', 'menu').class('flex max-h-80 min-w-56 flex-col overflow-y-auto p-1')
		const shown = categories.find((category) => category.key === model.category)
		// The old bar's icon and add button sat in 40px boxes, so its row is that tall.
		return h.div.class('flex min-h-10 flex-wrap items-center gap-2').children(
			h.props.showIcon !== false &&
				h.span
					.class('flex h-10 items-center')
					.children(
						FilterIcon(h)
							.class('size-5 shrink-0 text-primary')
							.attrs({ role: 'img', 'aria-label': h.props.label }),
					),
			...applied.map((category) => {
				const values = picked(category.key)
				const summary =
					values.length === 1
						? (category.options.find((option) => option.value === values[0])?.label ?? values[0])
						: intl.formatMessage(messages.selected, { count: values.length })
				return h.div
					.key(category.key)
					.class('flex h-9 max-w-[16rem] items-center rounded-xl bg-button-bg text-primary')
					.children(
						popover(h, {
							key: category.key,
							open: model.editing === category.key,
							onOpenChange: (open) =>
								Message.ToggledCategoryMenu({ key: open ? category.key : null }),
							triggerClass: 'min-w-0 !rounded-r-none !pr-1',
							triggerContent: [
								h.span
									.class('min-w-0 truncate')
									.children(
										h.span.class('font-medium').children(`${category.label}:`),
										' ',
										h.span.class('font-semibold text-contrast').children(summary),
									),
								DropdownIcon(h).class('size-5 shrink-0 text-secondary'),
							],
							panel: panel().children(options(category)),
						}),
						h.button
							.attrs({
								type: 'button',
								'aria-label': intl.formatMessage(messages.clearNamedFilter, {
									name: category.label,
								}),
							})
							.class(
								'flex h-9 cursor-pointer items-center rounded-r-xl border-none bg-transparent px-2 text-secondary hover:text-contrast',
							)
							.on('click', Message.Cleared({ key: category.key }))
							.children(XIcon(h).class('size-4')),
					)
			}),
			popover(h, {
				key: 'add',
				open: model.adding,
				onOpenChange: (open) => Message.ToggledAddMenu({ open }),
				triggerClass: h.props.addClass,
				triggerContent: [
					PlusIcon(h).attr('aria-hidden', 'true'),
					h.span.children(h.props.addLabel ?? intl.formatMessage(messages.add)),
				],
				panel:
					shown === undefined
						? panel().children(
								categories.map((category) => {
									const only = category.options[0]
									if (category.direct === true && only !== undefined) {
										const checked = picked(category.key).includes(only.value)
										return h.button
											.key(category.key)
											.attrs({
												type: 'button',
												role: 'menuitemcheckbox',
												'aria-checked': checked ? 'true' : 'false',
											})
											.class(rowClass, checked && 'text-contrast')
											.on('click', Message.Toggled({ key: category.key, value: only.value }))
											.children(
												category.label,
												checked
													? CheckIcon(h).class('size-5 shrink-0 text-brand')
													: h.span.class('size-5'),
											)
									}
									return h.button
										.key(category.key)
										.attrs({ type: 'button', role: 'menuitem' })
										.class(rowClass)
										.on('click', Message.PickedCategory({ key: category.key }))
										.children(
											category.label,
											ChevronRightIcon(h).class('size-5 shrink-0 text-secondary'),
										)
								}),
							)
						: panel().children(
								h.button
									.key('back')
									.attrs({ type: 'button' })
									.class(
										rowClass,
										'justify-start border-0 border-b border-solid border-b-surface-5',
									)
									.on('click', Message.PickedCategory({ key: null }))
									.children(
										ChevronLeftIcon(h).class('size-5 shrink-0 text-secondary'),
										shown.label,
									),
								...options(shown),
							),
			}),
			applied.length > 0 &&
				Button(h, { type: 'quiet' })
					.on('click', Message.ClickedClearAll())
					.children(h.props.clearLabel ?? intl.formatMessage(messages.clear)),
		)
	},
})
