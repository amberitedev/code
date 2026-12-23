import './SkinButton.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'

/**
 * A skin's card: its picture (`image`) with a select button over the
 * whole card, a check when `selected`, an orange dot when `active` (worn, while another is
 * previewed), and `overlayButtons` that slide up on hover or focus.
 */
export const SkinButton = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		selected,
		active = false,
		tooltip,
		disabled = false,
		isDragging = false,
		label,
		onSelect,
		image,
		overlayButtons,
	}: {
		/** The tooltip's key, unique among the cards sharing a parent. */
		readonly key: string
		readonly selected: boolean
		readonly active?: boolean
		readonly tooltip?: string | undefined
		readonly disabled?: boolean
		readonly isDragging?: boolean
		/** The select button's accessible name. */
		readonly label: string
		readonly onSelect: M
		/** The picture. Give it `skin-button__skeleton` while it loads and `skin-button__fade-in` once it has. */
		readonly image: View.Content<M, R>
		readonly overlayButtons?: View.Content<M, R> | undefined
	},
) => {
	const withActions = overlayButtons !== undefined && !disabled
	return h.div
		.class(
			'skin-button group relative flex items-end justify-center overflow-hidden border border-solid transition-[border-color,box-shadow] duration-200',
			selected && 'skin-button--selected',
			withActions && 'skin-button--with-actions',
			disabled && 'skin-button--disabled',
			isDragging && 'skin-button--dragging',
		)
		.children(
			// The button covers the whole card, so its tooltip is the card's.
			Tooltip(h, {
				key,
				text: tooltip,
				trigger: h.button
					.attrs({
						type: 'button',
						'aria-label': label,
						'aria-pressed': selected ? 'true' : 'false',
					})
					.disabled(disabled)
					.class(
						'absolute inset-0 z-10 cursor-pointer border-none bg-transparent p-0 focus-visible:outline-none',
					)
					.on('click', onSelect),
			}),
			active &&
				!selected &&
				h.span.class(
					'pointer-events-none absolute right-3 top-3 z-20 size-3 rounded-full border-2 border-solid border-surface-3 bg-brand',
				),
			selected &&
				h.span
					.class(
						'pointer-events-none absolute right-3 top-3 z-20 flex size-6 items-center justify-center rounded-full',
					)
					.children(
						h.span.class('absolute inset-0 rounded-full bg-brand'),
						CheckIcon(h).class('relative size-4 text-brand-inverted [stroke-width:3]'),
					),
			h.span
				.class(
					'skin-button__image-parent pointer-events-none relative z-0 mb-[1.5px] grid place-items-stretch',
				)
				.children(image),
			withActions &&
				h.span
					.class(
						'pointer-events-none absolute inset-x-0 bottom-3 z-30 flex translate-y-2 items-center justify-start gap-1.5 px-3 opacity-0 transition-all duration-200 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100',
					)
					.children(overlayButtons),
		)
}
