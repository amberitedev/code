import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../composables/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Collapsible } from './Collapsible.ts'
import {
	DropdownFilterBar,
	type DropdownFilterCategory,
	type DropdownFilterValue,
	type DropdownQuickFilter,
} from './DropdownFilterBar.ts'
import { Input } from './inputs/Input.ts'
import { Pagination } from './Pagination.ts'

export interface ListToolbarSearch<M> {
	readonly value: string
	readonly onInput: (value: string) => M
	readonly placeholder?: string | undefined
	/** Names the field for a screen reader when the placeholder doesn't. */
	readonly label?: string | undefined
	readonly maxlength?: number | undefined
}

export interface ListToolbarFilters<M> {
	readonly categories: ReadonlyArray<DropdownFilterCategory>
	readonly value: DropdownFilterValue
	readonly onChange: (key: string, values: ReadonlyArray<string>) => M
	readonly quickFilters?: ReadonlyArray<DropdownQuickFilter>
	/** A category's `toggle` was switched. */
	readonly onToggle?: ((key: string, checked: boolean) => M) | undefined
	/** An option was hovered, for prefetching. */
	readonly onHover?: ((key: string, value: string) => M) | undefined
	/** Every category has its button in the row, in place of "Add filter", and the pager joins it. */
	readonly inline?: boolean
	/** Whether the row shows, when that isn't just whether there is anything to filter by. */
	readonly shown?: boolean | undefined
}

/**
 * The rows above a list: search, then `controls` (sort, view), `actions` and the pager, with the
 * filters in a row of their own that unfolds below.
 * `ListToolbar(h, { key: 'toolbar', intl, search, controls: [SortMenu(h, ...)], filters, pager })`.
 */
export const ListToolbar = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		search,
		leading,
		controls,
		actions,
		filters,
		pager,
		class: className,
	}: {
		readonly key: string
		readonly intl: VIntlFormatters
		readonly search?: ListToolbarSearch<M> | undefined
		/** In place of the search field, such as type tabs. */
		readonly leading?: View.Content<M, R> | undefined
		readonly controls?: View.Children<M, R> | undefined
		readonly actions?: View.Children<M, R> | undefined
		readonly filters?: ListToolbarFilters<M> | undefined
		readonly pager?:
			| {
					readonly page: number
					readonly count: number
					readonly onPage: (page: number) => M
					readonly onGap?: (() => M) | undefined
			  }
			| undefined
		readonly class?: string | undefined
	},
) => {
	const filtersShown =
		filters !== undefined &&
		(filters.shown ?? (filters.categories.length > 0 || (filters.quickFilters ?? []).length > 0))
	const paged = pager !== undefined && pager.count > 1
	const pagerBelow = paged && filtersShown && filters.inline === true
	const pagination = (position?: string) =>
		pager && Pagination(h, { ...pager, intl, animateWidth: true, class: position })
	return h.div
		.key(key)
		.class('flex flex-col', className)
		.children(
			h.div.class('flex flex-wrap items-center justify-between gap-2').children(
				leading ??
					(search &&
						Input(h, {
							key: 'search',
							value: search.value,
							onInput: (value) => search.onInput(String(value ?? '')),
							icon: SearchIcon,
							autocomplete: 'off',
							size: 'medium',
							maxlength: search.maxlength,
							wrapperClass: 'min-w-[12rem] flex-1',
							clearable: true,
							clearLabel: intl.formatMessage(commonMessages.clearButton),
							placeholder: search.placeholder,
							inputAttrs: { 'aria-label': search.label ?? search.placeholder },
						})),
				((paged && !pagerBelow) || controls !== undefined || actions !== undefined) &&
					h.div
						.class('ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2')
						.children(controls, actions, paged && !pagerBelow && pagination()),
			),
			filters !== undefined &&
				Collapsible(h, {
					key: 'filters',
					props: { collapsed: !filtersShown, durationMs: 200, overflowVisible: true, fade: true },
					slots: {
						body: h.div.class('flex flex-wrap items-center gap-2 pt-4').children(
							DropdownFilterBar(h, {
								key: 'filters',
								props: {
									label: intl.formatMessage(commonMessages.filtersLabel),
									categories: filters.categories,
									value: filters.value,
									quickFilters: filters.quickFilters,
									inline: filters.inline,
									compact: true,
									showIcon: false,
									showClear: false,
									addLabel: intl.formatMessage(commonMessages.addFilterButton),
								},
								onEmit: {
									Changed: ({ key, values }) => filters.onChange(key, values),
									ClearedAll: () => undefined,
									Toggled: ({ key, checked }) => filters.onToggle?.(key, checked),
									Hovered: ({ key, value }) => filters.onHover?.(key, value),
								},
							}),
							pagerBelow && pagination('ml-auto'),
						),
					},
				}),
		)
}
