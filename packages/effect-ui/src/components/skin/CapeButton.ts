import './CapeButton.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { TooltipMount } from '../../directives/tooltip.ts'

const scoped = 'data-v-c440d28c'

/**
 * A cape's texture cropped to its back, as a button. `selected` overrides the equipped highlight.
 * `icon` and `label` draw over the cape.
 */
export const CapeButton = <M>(
	h: Html.H<M>,
	{
		name,
		texture,
		isEquipped = false,
		selected,
		faded = false,
		onSelect,
		icon,
		label,
	}: {
		readonly name: string | undefined
		readonly id: string
		readonly texture: string
		readonly isEquipped?: boolean
		readonly selected?: boolean | undefined
		readonly faded?: boolean
		readonly onSelect?: M | undefined
		readonly icon?: View.Content<M> | undefined
		readonly label?: View.Content<M> | string | undefined
	},
) => {
	const highlighted = selected ?? isEquipped
	const button = h.button
		.attr(scoped, '')
		.class('block border-0 m-0 p-0 bg-transparent group cursor-pointer')
		.onMount(TooltipMount({ text: name }))
		.children(
			h.span
				.attr(scoped, '')
				.class(
					highlighted
						? 'bg-brand highlighted-outer-glow'
						: 'bg-button-bg brightness-95 group-hover:brightness-100',
					'relative block p-[3px] rounded-lg border-0 group-active:scale-95 transition-all',
				)
				.children(
					h.span
						.attr(scoped, '')
						.class(
							'block magical-cape-transform rounded',
							highlighted && 'highlighted-inner-shadow',
							faded && 'brightness-[0.3] contrast-[0.8]',
						)
						.children(h.img.attr(scoped, '').attrs({ src: texture, alt: '' })),
					(icon !== undefined || label !== undefined) &&
						h.span
							.attr(scoped, '')
							.class(
								'p-4 absolute inset-0 flex items-center justify-center text-primary font-medium',
							)
							.children(
								h.span.attr(scoped, '').class('mb-1').children(icon),
								h.span.attr(scoped, '').class('text-xs').children(label),
							),
				),
		)
	return onSelect === undefined ? button : button.on('click', onSelect)
}
