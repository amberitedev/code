import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { Input } from './inputs/Input.ts'

/**
 * A button that opens the old multi-select dropdown: a list as wide as the button (at least
 * `minWidth`) with a brand check at the right of each picked label. The caller owns `open`, the
 * picks and any search: `onToggle` asks to flip one, and `onOpenChange(false)` is the moment to
 * commit them. `trigger` is the button's content.
 */
export const MultiSelect = <M, V extends string, R = never>(
	h: Html.H<M>,
	{
		key,
		open,
		options,
		selected,
		minWidth = 0,
		maxHeight = 300,
		side = 'bottom',
		trigger,
		triggerClass = 'm-0 flex cursor-pointer items-center border-0 bg-transparent p-0',
		search,
		selection,
		bottom,
		onOpenChange,
		onToggle,
	}: {
		readonly key: string
		readonly open: boolean
		readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>
		readonly selected: ReadonlyArray<V>
		readonly minWidth?: number
		readonly maxHeight?: number
		/** Where the list opens while there is room for it. */
		readonly side?: 'top' | 'bottom'
		readonly trigger: View.Content<M, R>
		readonly triggerClass?: string
		/** A search box over the list, which hides the labels that do not contain `value`. */
		readonly search?: {
			readonly value: string
			readonly placeholder: string
			readonly noResults: string
			readonly onInput: (value: string) => M
		}
		/** The "2 selected" row with its Clear button. */
		readonly selection?: {
			readonly label: string
			readonly clearLabel: string
			readonly onClear: M
		}
		/** Under the list, such as a "show all versions" box. */
		readonly bottom?: View.Content<M, R> | undefined
		readonly onOpenChange: (open: boolean) => M
		readonly onToggle: (value: V) => M
	},
) => {
	const query = search?.value.trim().toLowerCase() ?? ''
	const shown =
		query === '' ? options : options.filter((option) => option.label.toLowerCase().includes(query))
	return Popover(h, {
		key,
		props: {
			open,
			side,
			align: 'start',
			sideOffset: 8,
			collisionPadding: 8,
			// Below or above the button, never beside it, as the old dropdown opened.
			collisionAvoidance: { fallbackAxisSide: 'none' },
		},
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Settled: () => undefined,
		},
		view: (popover) =>
			h.span.class('contents').children(
				popover
					.trigger({ element: h.button.attr('type', 'button').class(triggerClass) })
					.attrs({ 'aria-haspopup': 'listbox' })
					.children(trigger),
				popover.portal(h.div)?.children(
					popover.positioner(h.div.key('positioner').class('z-[9999]')).children(
						popover
							.popup(
								h.div
									.class(
										'floating-expand flex max-h-[var(--available-height)] w-[var(--anchor-width)] flex-col overflow-hidden rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl outline-none data-[side=top]:shadow-[0_-25px_50px_-12px_rgb(0,0,0,0.25)]',
									)
									.style({ minWidth: `${minWidth}px` }),
							)
							.children(
								search !== undefined &&
									h.div
										.key('search')
										.class('flex border-0 border-b border-solid border-b-surface-5')
										.children(
											Input(h, {
												key: 'search',
												value: search.value,
												icon: SearchIcon,
												placeholder: search.placeholder,
												wrapperClass: 'm-2 grow',
												onInput: (value) => search.onInput(String(value ?? '')),
											}),
										),
								selection !== undefined &&
									h.div
										.key('selection')
										.class(
											'flex items-center justify-between gap-3 border-0 border-b border-solid border-b-surface-5 px-4 py-2.5 text-sm',
										)
										.children(
											h.span.class('font-semibold text-secondary').children(selection.label),
											h.button
												.attr('type', 'button')
												.disabled(selected.length === 0)
												.class(
													'cursor-pointer border-0 bg-transparent p-0 text-sm font-semibold text-secondary shadow-none transition-all',
													selected.length > 0
														? 'hover:text-contrast'
														: 'cursor-not-allowed opacity-50',
												)
												.on('click', selection.onClear)
												.children(selection.clearLabel),
										),
								shown.length > 0
									? h.div
											.key('options')
											.attr('role', 'listbox')
											.attr('aria-multiselectable', 'true')
											.class(
												'flex min-h-0 shrink flex-col overflow-y-auto overscroll-contain select-none',
											)
											.style({ maxHeight: `${maxHeight}px` })
											.children(
												shown.map((option) => {
													const picked = selected.includes(option.value)
													return h.button
														.key(option.value)
														.attrs({
															type: 'button',
															role: 'option',
															'aria-selected': picked ? 'true' : 'false',
														})
														.class(
															'flex w-full cursor-pointer items-center gap-2.5 border-0 bg-surface-4 px-4 py-3 text-left outline-none transition-all duration-150 hover:brightness-[115%] focus-visible:brightness-[115%]',
															picked && 'brightness-[115%]',
														)
														.on('click', onToggle(option.value))
														.children(
															h.span
																.class(
																	'min-w-0 flex-1 truncate font-semibold leading-tight',
																	picked ? 'text-contrast' : 'text-primary',
																)
																.children(option.label),
															h.span
																.class('flex shrink-0 items-center justify-center text-brand')
																.children(
																	picked &&
																		CheckIcon(h).class('size-5').attr('aria-hidden', 'true'),
																),
														)
												}),
											)
									: search !== undefined &&
											query !== '' &&
											h.div
												.key('no-results')
												.class('mb-2 p-4 text-center text-sm text-secondary')
												.children(search.noResults),
								bottom,
							),
					),
				),
			),
	})
}
