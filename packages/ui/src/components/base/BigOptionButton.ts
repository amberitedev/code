import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

/** A wide choice with an icon, title and description: `BigOptionButton(h, {...}).on('click', ...)`. */
export const BigOptionButton = <M>(
	h: Html.H<M>,
	{
		icon,
		title,
		description,
		selected = false,
		disabled = false,
	}: {
		readonly icon: Icon
		readonly title: string
		readonly description: string
		readonly selected?: boolean
		readonly disabled?: boolean
	},
) =>
	h.button
		.class(
			'group/option flex w-full enabled:hover:cursor-pointer items-center gap-3 rounded-[20px] p-3 text-left transition-[background-color,box-shadow,filter,opacity,transform] duration-150 ease-out enabled:hover:brightness-(--hover-brightness) enabled:active:scale-[0.98] focus-visible:outline-hidden enabled:focus-visible:brightness-(--hover-brightness) enabled:focus-visible:ring-4 enabled:focus-visible:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-50 border-none',
			selected
				? 'bg-brand-highlight shadow-[inset_0_0_0_1px_var(--color-brand),0_1px_1px_rgba(0,0,0,0.12)]'
				: 'bg-surface-4 shadow-[inset_0_0_0_1px_var(--surface-5),0_1px_1px_rgba(0,0,0,0.12)]',
		)
		.disabled(disabled)
		.children(
			h.div
				.class(
					'flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-solid',
					selected ? 'border-brand' : 'border-surface-5',
				)
				.children(
					icon(h)
						.class('size-8 text-secondary', selected && '!stroke-brand')
						.attr('stroke-width', '1.5'),
				),
			h.div
				.class('flex flex-1 flex-col gap-1')
				.children(
					h.span.class('text-base font-semibold text-contrast').children(title),
					h.span.class('text-sm font-medium text-primary').children(description),
				),
			ChevronRightIcon(h).class(
				'size-5 shrink-0 text-secondary opacity-0 transition-opacity duration-100',
				!disabled && 'group-hover/option:opacity-100',
			),
		)
