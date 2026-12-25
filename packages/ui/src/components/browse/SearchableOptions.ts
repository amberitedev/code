import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { AnimateHeight } from '../../composables/animated-size.ts'
import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { InputFrame } from '../base/inputs/InputFrame.ts'
import { ScrollFade } from '../base/ScrollFade.ts'
import { menuPositionerClass } from '../floating/ActionMenu.ts'
import {
	filterChipClass,
	filterChipHover,
	filterChipTone,
	filterTextButtonClass,
} from './FilterChip.ts'

const messages = defineMessages({
	more: { id: 'browse.filters.more', defaultMessage: 'More' },
	remove: { id: 'browse.filters.remove', defaultMessage: 'Remove {option}' },
})

/** How many options show before "More". */
const QUICK_COUNT = 7

// A chip is 1.75rem and a gap 0.375rem: whole rows and half of one, so it shows there is more.
const EXPANDED_HEIGHT =
	'max(7.25rem, round(down, min(30rem, 50vh) - 0.875rem, 2.125rem) + 0.875rem)'

export const SearchableOption = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	/** Only found by searching with "Show all versions" on, such as a snapshot. */
	hidden: Schema.optionalKey(Schema.Boolean),
})
export type SearchableOption = typeof SearchableOption.Type

export const SearchableOptionsEvents = UiSchema.TaggedEnum({
	Changed: { values: Schema.Array(Schema.String) },
})

const Message = UiSchema.TaggedEnum({
	Toggled: { value: Schema.String },
	ClickedOption: { value: Schema.String, shift: Schema.Boolean },
	ToggledExpanded: {},
	RequestedOpen: {},
	RequestedClose: {},
	Searched: { query: Schema.String },
	Found: { value: Schema.String },
	ToggledHidden: {},
})

const toggled = (selected: ReadonlyArray<string>, value: string) =>
	selected.includes(value) ? selected.filter((each) => each !== value) : [...selected, value]

const listed = (
	options: ReadonlyArray<SearchableOption>,
	selected: ReadonlyArray<string>,
	expanded: boolean,
) => {
	const regular = options.filter((option) => option.hidden !== true)
	const quick = regular.filter(
		(option, index) => index < QUICK_COUNT || selected.includes(option.value),
	)
	return { shown: expanded ? regular : quick, hasMore: regular.length > quick.length }
}

/**
 * A long list of options to filter by, such as game versions: a search field, the first few options
 * and the picked ones, and "More" for the rest. With `grid` the options sit in even columns, and a
 * shift-click picks everything since the last one. The owner keeps `selected` and applies `Changed`.
 */
export const SearchableOptions = Html.component({
	name: 'SearchableOptions',
	props: Schema.Struct({
		/** Names the search field for a screen reader. */
		label: Schema.String,
		options: Schema.Array(SearchableOption),
		selected: Schema.Array(Schema.String),
		grid: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		expanded: Schema.Boolean,
		/** Where a shift-click's range starts. */
		anchor: Schema.NullOr(Schema.String),
		open: Schema.Boolean,
		query: Schema.String,
		showHidden: Schema.Boolean,
	}),
	message: Message,
	events: SearchableOptionsEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ expanded: false, anchor: null, open: false, query: '', showHidden: false }),
	update: {
		Toggled: ($, { value }) =>
			$.emit(SearchableOptionsEvents.Changed({ values: toggled($.props.selected, value) })),
		ClickedOption: ($, { value, shift }) => {
			const { options, selected, grid } = $.props
			const values = listed(options, selected, $.model.expanded).shown.map((each) => each.value)
			const from = $.model.anchor === null ? -1 : values.indexOf($.model.anchor)
			if (grid !== true || !shift || from === -1) {
				return $.evolve({ anchor: value }).emit(
					SearchableOptionsEvents.Changed({ values: toggled(selected, value) }),
				)
			}
			const to = values.indexOf(value)
			const range = values.slice(Math.min(from, to), Math.max(from, to) + 1)
			const others = selected.filter((each) => !range.includes(each))
			return $.evolve({ anchor: null }).emit(
				SearchableOptionsEvents.Changed({
					values: selected.includes(value) ? others : [...others, ...range],
				}),
			)
		},
		ToggledExpanded: ($) => $.evolve({ expanded: !$.model.expanded }),
		RequestedOpen: ($) => ($.model.query.trim() === '' ? $.model : $.evolve({ open: true })),
		RequestedClose: ($) => $.evolve({ open: false }),
		Searched: ($, { query }) => $.evolve({ query, open: query.trim() !== '' }),
		Found: ($, { value }) =>
			$.evolve({ query: '', open: false }).emit(
				SearchableOptionsEvents.Changed({ values: toggled($.props.selected, value) }),
			),
		ToggledHidden: ($) => $.evolve({ showHidden: !$.model.showHidden }),
	},
	view: (h, model) => {
		const { label, options, selected, grid = false } = h.props
		const { formatMessage } = h.reads.intl
		const { shown, hasMore } = listed(options, selected, model.expanded)
		const pickedHidden = options.filter(
			(option) => option.hidden === true && selected.includes(option.value),
		)

		const search = Combobox(h, {
			key: 'search',
			props: {
				open: model.open,
				value: null,
				inputValue: model.query,
				items: options
					.filter(
						(option) =>
							!selected.includes(option.value) && (model.showHidden || option.hidden !== true),
					)
					.map((option) => ({ value: option.value, label: option.label })),
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.RequestedOpen(),
				RequestedClose: () => Message.RequestedClose(),
				Picked: ({ value }) => (typeof value === 'string' ? Message.Found({ value }) : undefined),
				// Picking also asks for the option's name in the field, which `Found` empties.
				RequestedInputValue: ({ inputValue, reason }) =>
					reason === 'item-press' ? undefined : Message.Searched({ query: inputValue }),
				Highlighted: () => undefined,
				Settled: () => undefined,
			},
			view: (combobox) =>
				h.div.children(
					combobox.inputGroup(
						InputFrame(h, {
							appearance: 'surface',
							disabled: false,
							invalid: false,
							size: 'small',
							leading: [
								SearchIcon(h).class('size-5 shrink-0 text-secondary').attr('aria-hidden', 'true'),
							],
							children: [
								combobox
									.input(h.input)
									.attrs({
										'aria-label': label,
										placeholder: formatMessage(commonMessages.searchPlaceholder),
										autocomplete: 'off',
									})
									.class(
										'!min-h-0 w-full min-w-0 flex-1 !border-0 !bg-transparent !p-0 text-sm font-medium text-primary !shadow-none !outline-hidden placeholder:text-secondary',
									),
							],
							trailing: [],
						}).class('w-full'),
					),
					combobox.mounted &&
						combobox.positioner(h.div.class(menuPositionerClass)).children(
							combobox
								.popup(
									h.div.class(
										'floating-expand data-[side=top]:[--floating-expand-origin:bottom] flex w-(--anchor-width) flex-col overflow-hidden rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl outline-none data-[side=top]:shadow-[0_-25px_50px_-12px_rgb(0,0,0,0.25)]',
									),
								)
								.children(
									combobox
										.empty(h.div)
										.children(
											h.div
												.class('p-4 text-center text-sm text-secondary')
												.children(formatMessage(commonMessages.noResultsFoundLabel)),
										),
									combobox
										.list(h.div.class('flex max-h-[300px] flex-col overflow-y-auto empty:hidden'))
										.children(
											combobox.items.map((item) =>
												combobox
													.item({ element: h.div, value: item.value })
													.class(
														'shrink-0 cursor-pointer bg-surface-4 px-4 py-3 text-left font-semibold leading-tight text-primary transition-all duration-150 hover:brightness-115 data-[highlighted]:brightness-115',
													)
													.children(item.label),
											),
										),
									options.some((option) => option.hidden === true) &&
										h.button
											.attr('type', 'button')
											.class(
												'flex w-full cursor-pointer items-center justify-center gap-1.5 border-0 border-t border-solid border-surface-5 bg-transparent py-3 text-center text-sm font-semibold text-secondary transition-colors hover:text-contrast',
											)
											// Keeps the focus in the search field, which leaving would close the list.
											.on('mousedown', () => undefined, { preventDefault: 'always' })
											.on('click', Message.ToggledHidden())
											.children(
												(model.showHidden ? EyeOffIcon : EyeIcon)(h)
													.class('size-4')
													.attr('aria-hidden', 'true'),
												formatMessage(
													model.showHidden
														? commonMessages.hideSnapshotsButton
														: commonMessages.showAllVersionsButton,
												),
											),
								),
						),
				),
		})

		const more = (text: string) =>
			h.button
				.key('more')
				.attrs({ type: 'button', 'aria-expanded': model.expanded ? 'true' : 'false' })
				.class(filterTextButtonClass)
				.on('click', Message.ToggledExpanded())
				.children(text)

		return h.div.class('flex flex-col gap-2').children(
			search,
			h.div
				.key('options')
				.class('overflow-y-clip')
				.onMount(AnimateHeight({}))
				.children(
					ScrollFade(h, {
						maxHeight: model.expanded ? EXPANDED_HEIGHT : 'none',
						// Room for the scrollbar beside the options.
						class: '-mr-1',
						content: h.div
							.class('select-none gap-1.5 pr-1', grid ? 'grid grid-cols-4' : 'flex flex-wrap')
							.children(
								shown.map((option) => {
									const on = selected.includes(option.value)
									return h.button
										.key(option.value)
										.attrs({ type: 'button', 'aria-pressed': on ? 'true' : 'false' })
										.class(
											filterChipClass,
											'min-w-0 cursor-pointer justify-center !gap-1 transition-colors duration-200',
											grid && '!px-1',
											on ? filterChipTone.included : `${filterChipTone.off} ${filterChipHover.off}`,
										)
										.on('click', ({ shift }) =>
											Message.ClickedOption({ value: option.value, shift }),
										)
										.children(
											!grid &&
												on &&
												CheckIcon(h)
													.class('size-4 shrink-0')
													.attrs({ 'aria-hidden': 'true', 'stroke-width': '3' }),
											h.span.class('truncate').children(option.label),
										)
								}),
								!model.expanded && hasMore && more(formatMessage(messages.more)),
							),
					}),
					model.expanded &&
						h.div
							.key('less')
							.class('pt-2')
							.children(more(formatMessage(commonMessages.showLessButton))),
				),
			pickedHidden.length > 0 &&
				h.ul
					.key('picked')
					.class('m-0 flex list-none flex-wrap gap-1.5 p-0')
					.children(
						pickedHidden.map((option) =>
							h.li.key(option.value).children(
								h.button
									.attrs({
										type: 'button',
										'aria-label': formatMessage(messages.remove, { option: option.label }),
									})
									.class(filterChipClass, filterChipTone.included, 'cursor-pointer !gap-1 !pr-1.5')
									.on('click', Message.Toggled({ value: option.value }))
									.children(option.label, XIcon(h).class('size-4').attr('aria-hidden', 'true')),
							),
						),
					),
		)
	},
})
