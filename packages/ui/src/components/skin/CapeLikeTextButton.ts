import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'

/** A button the size of a CapeButton, with an icon and text in place of a cape. */
export const CapeLikeTextButton = <M>(
	h: Html.H<M>,
	{
		tooltip,
		highlighted = false,
		onClick,
		icon,
		label,
	}: {
		readonly tooltip?: string | undefined
		readonly highlighted?: boolean
		readonly onClick?: M | undefined
		readonly icon?: View.Content<M> | undefined
		readonly label?: View.Content<M> | string | undefined
	},
) => {
	const button = h.button
		.attrs({ type: 'button', 'aria-pressed': highlighted ? 'true' : 'false' })
		.class('cape-like-text-button group m-0 block cursor-pointer border-0 bg-transparent p-0')
		.children(
			h.span
				.class(
					'relative block overflow-hidden rounded-lg border-0 p-[3px] shadow-[var(--shadow-button)] transition-[transform,background,color,filter] duration-200 group-active:scale-95 group-hover:brightness-(--hover-brightness) group-focus-visible:brightness-(--hover-brightness)',
					highlighted
						? 'bg-brand text-contrast'
						: 'text-primary [background:var(--color-button-bg)]',
				)
				.children(
					h.span
						.class(
							'relative z-10 block aspect-[10/16] min-h-[96px] w-[60px] overflow-hidden rounded-sm',
							highlighted
								? '[background:linear-gradient(var(--color-brand-highlight),var(--color-brand-highlight)),var(--color-button-bg)]'
								: '[background:var(--color-button-bg)]',
						)
						.children(
							h.span
								.class('absolute inset-0 flex flex-col items-center justify-center text-center')
								.children(
									h.span.class('mb-1 flex items-center justify-center leading-none').children(icon),
									h.span.class('block text-xs leading-none').children(label),
								),
						),
				),
		)
	return Tooltip(h, {
		text: tooltip,
		trigger: onClick === undefined ? button : button.on('click', onClick),
	})
}
