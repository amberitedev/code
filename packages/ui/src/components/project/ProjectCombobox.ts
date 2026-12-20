import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { Html } from 'effect/ui/html'

import { Input } from '../base/inputs/Input.ts'

export interface ProjectComboboxItem {
	readonly id: string
	readonly title: string
	readonly iconUrl: string | null | undefined
}

/**
 * A search box for projects, with the matches listed under it while there is text. The caller owns
 * the text and runs the search: `results` is `undefined` while it loads.
 */
export const ProjectCombobox = <M>(
	h: Html.H<M>,
	{
		key,
		value,
		results,
		placeholder,
		loadingLabel,
		noResultsLabel,
		onInput,
		onClear,
		onPick,
	}: {
		readonly key: string
		readonly value: string
		readonly results: ReadonlyArray<ProjectComboboxItem> | undefined
		readonly placeholder: string
		readonly loadingLabel: string
		readonly noResultsLabel: string
		readonly onInput: (text: string) => M
		readonly onClear: M
		readonly onPick: (id: string) => M
	},
) =>
	h.div
		.key(key)
		.attr('role', 'search')
		.class('flex flex-col gap-1')
		.children(
			Input(h, {
				key: `${key}:input`,
				value,
				onInput: (text) => onInput(String(text ?? '')),
				onClear,
				icon: SearchIcon,
				type: 'text',
				placeholder,
				autocomplete: 'off',
				clearable: true,
				appearance: 'button',
			}),
			value !== '' &&
				h.div
					.key(`${key}:list`)
					.class('flex flex-col gap-0.5 rounded-xl bg-surface-3 p-1 ring-1 ring-surface-5')
					.children(
						results === undefined || results.length === 0
							? h.p
									.class('m-0 px-3 py-2 text-center text-sm text-secondary')
									.children(results === undefined ? loadingLabel : noResultsLabel)
							: results.map((item) =>
									h.button
										.key(item.id)
										.attr('type', 'button')
										.class(
											'flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left font-medium text-contrast hover:bg-surface-4',
										)
										.on('click', onPick(item.id))
										.children(
											item.iconUrl
												? h.img
														.attr('src', item.iconUrl)
														.attr('alt', '')
														.class('size-6 shrink-0 rounded-md object-cover')
												: PackageIcon(h).class('size-6 shrink-0 text-secondary'),
											h.span.class('min-w-0 truncate').children(item.title),
										),
								),
					),
		)
