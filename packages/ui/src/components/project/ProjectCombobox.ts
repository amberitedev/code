import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { Input } from '../base/inputs/Input.ts'
import type { InputSize } from '../base/inputs/types.ts'

export interface ProjectComboboxItem {
	readonly id: string
	readonly title: string
	readonly iconUrl: string | null | undefined
}

/**
 * A search box for projects that lists the matches in a floating dropdown. The caller owns the
 * text, whether the list is `open`, and the search: `results` is `undefined` while it loads.
 * `autofocus` takes the focus when a dialog around it opens.
 */
export const ProjectCombobox = <M>(
	h: Html.H<M>,
	{
		key,
		open,
		value,
		results,
		placeholder,
		loadingLabel,
		noResultsLabel,
		onOpenChange,
		onInput,
		onPick,
		autofocus = false,
		side = 'bottom',
		size = 'standard',
		hint,
	}: {
		readonly key: string
		readonly open: boolean
		readonly value: string
		readonly results: ReadonlyArray<ProjectComboboxItem> | undefined
		readonly placeholder: string
		readonly loadingLabel: string
		readonly noResultsLabel: string
		readonly onOpenChange: (open: boolean) => M
		readonly onInput: (text: string) => M
		readonly onPick: (id: string) => M
		readonly autofocus?: boolean
		/** Where the list opens while there is room for it. */
		readonly side?: 'top' | 'bottom'
		readonly size?: InputSize
		/** Says at the end of the highlighted row what picking it does, as the creation flow's search. */
		readonly hint?: (id: string) => View.Children<M, never>
	},
) =>
	Combobox(h, {
		key,
		props: {
			open,
			value: null,
			inputValue: value,
			items: (results ?? []).map((item) => ({ value: item.id, label: item.title })),
			filter: 'none',
			autoHighlight: true,
			side,
			align: 'start',
			sideOffset: hint === undefined ? 4 : 8,
		},
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Picked: ({ value: picked }) => (typeof picked === 'string' ? onPick(picked) : undefined),
			// Only typing and clearing change the text; a pick or a close would put a label in it.
			RequestedInputValue: ({ inputValue, reason }) =>
				reason === 'input-change' || reason === 'input-clear' || reason === 'clear-press'
					? onInput(inputValue)
					: undefined,
			Highlighted: () => undefined,
			Settled: () => undefined,
		},
		view: (combobox) =>
			h.div
				.attr('role', 'search')
				.class('flex flex-col')
				.children(
					combobox.inputGroup(h.div).children(
						Input(h, {
							key: `${key}:input`,
							value,
							onClear: onInput(''),
							icon: SearchIcon,
							type: 'text',
							placeholder,
							autocomplete: 'off',
							clearable: true,
							appearance: hint === undefined ? 'button' : 'surface',
							size,
							wrapperClass: 'w-full',
							input: (input) => combobox.input(input).attr('autofocus', autofocus ? '' : undefined),
						}),
					),
					combobox
						.positioner(h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'))
						.children(
							combobox
								.popup(
									h.div
										.class(
											'floating-menu flex flex-col overflow-y-auto',
											hint === undefined
												? 'max-h-72 gap-0.5 rounded-xl bg-surface-3 p-1 shadow-lg ring-1 ring-surface-5'
												: 'max-h-[300px] rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl',
										)
										.style({ width: 'var(--anchor-width)' }),
								)
								.children(
									combobox
										.empty(h.div.class('px-3 py-2 text-center text-sm text-secondary'))
										.children(results === undefined ? loadingLabel : noResultsLabel),
									combobox
										.list(h.div.class('flex flex-col', hint === undefined && 'gap-0.5'))
										.children(
											combobox.items.map((item) => {
												const project = results?.find((result) => result.id === item.value)
												return combobox
													.item({ element: h.div.key(item.value), value: item.value })
													.class(
														'group/option flex w-full cursor-pointer items-center gap-2 text-left text-contrast',
														hint === undefined
															? 'rounded-lg px-2 py-1.5 font-medium data-[highlighted]:bg-surface-4'
															: 'bg-surface-4 px-4 py-3 font-semibold data-[highlighted]:brightness-115',
													)
													.children(
														project?.iconUrl
															? h.img
																	.attr('src', project.iconUrl)
																	.attr('alt', '')
																	.class('size-6 shrink-0 rounded-md object-cover')
																	.key('icon')
															: PackageIcon(h).class('size-6 shrink-0 text-secondary'),
														h.span.class('min-w-0 truncate').children(item.label),
														hint !== undefined &&
															h.span
																.class(
																	'ml-auto flex shrink-0 items-center gap-1.5 text-sm font-semibold text-secondary opacity-0 transition-opacity group-data-[highlighted]/option:opacity-100 [&>svg]:size-5 [&>svg]:shrink-0',
																)
																.children(hint(item.value)),
													)
											}),
										),
								),
						),
				),
	})
