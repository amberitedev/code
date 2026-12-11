import './FilterPills.css'

import FilterIcon from '@modrinth/assets/icons/filter.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const scoped = 'data-v-77a9441c'

export interface FilterPillOption {
	readonly id: string
	readonly label: string
}

const pillClass = (active: boolean) => [
	'cursor-pointer rounded-full border border-solid px-3 py-1.5 text-sm font-medium leading-5 transition-all duration-100 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
	active
		? 'border-transparent bg-button-bgSelected text-button-textSelected'
		: 'border-surface-5 bg-transparent text-primary hover:bg-surface-3',
]

/**
 * An "All" pill and one pill per option. `value` holds the picked ids, none meaning all; the owner
 * keeps it and takes the next list from `onInput`. `all` replaces the "All" label.
 */
export const FilterPills = <M, R = never>(
	h: Html.H<M>,
	{
		value,
		options,
		onInput,
		all,
	}: {
		readonly value: ReadonlyArray<string>
		readonly options: ReadonlyArray<FilterPillOption>
		readonly onInput?: ((value: ReadonlyArray<string>) => M) | undefined
		readonly all?: View.Content<M, R> | string
	},
) => {
	const pill = (active: boolean, next: ReadonlyArray<string>) => {
		const button = h.button
			.attr(scoped, '')
			.attr('type', 'button')
			.class(...pillClass(active))
			.attr('aria-pressed', active ? 'true' : 'false')
		return onInput ? button.on('click', onInput(next)) : button
	}
	return h.div
		.attr(scoped, '')
		.class('flex items-center gap-2')
		.children(
			FilterIcon(h).attr(scoped, '').class('size-5 shrink-0 text-secondary'),
			h.div
				.attr(scoped, '')
				.class('filter-pills__chips flex flex-wrap items-center gap-1.5')
				.children(
					pill(value.length === 0, []).children(all ?? ' All '),
					...options.map((option) =>
						pill(
							value.includes(option.id),
							value.includes(option.id)
								? value.filter((id) => id !== option.id)
								: [...value, option.id],
						)
							.key(option.id)
							.children(option.label),
					),
				),
		)
}
