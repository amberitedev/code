import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'

/**
 * A dashed tile the size of a skin card, with an icon, text and a subtitle, such as "Add a skin".
 * With `dropzone`, files dropped on it go to `onDrop`; `dragActive` shows it as the drop target.
 * Find its element with an `Html.ref` on the result, as the old `getRootElement()` gave it.
 */
export const SkinLikeTextButton = <M>(
	h: Html.H<M>,
	{
		key,
		selected = false,
		tooltip,
		dragActive = false,
		dropzone = false,
		disabled = false,
		onClick,
		onDragEnter,
		onDragLeave,
		onDrop,
		icon,
		label,
		subtitle,
	}: {
		/** The tooltip's key, when several of these share a parent. */
		readonly key?: string
		readonly selected?: boolean
		readonly tooltip?: string | undefined
		readonly dragActive?: boolean
		readonly dropzone?: boolean
		readonly disabled?: boolean
		readonly onClick?: M | undefined
		readonly onDragEnter?: M | undefined
		readonly onDragLeave?: M | undefined
		readonly onDrop?: ((payload: Html.DropPayload) => M | undefined) | undefined
		readonly icon?: View.Content<M> | undefined
		readonly label?: View.Content<M> | string | undefined
		readonly subtitle?: View.Content<M> | string | undefined
	},
) => {
	const highlighted = selected || dragActive
	// `aria-disabled`, not `disabled`: a disabled button may get no pointer events, so its
	// tooltip would never show. With no click handler it does nothing.
	const button = h.button
		.attrs({
			type: 'button',
			'aria-label': tooltip,
			'aria-disabled': disabled ? 'true' : undefined,
		})
		.class(
			'absolute inset-0 z-0 cursor-pointer border-none bg-transparent p-0',
			disabled && 'cursor-not-allowed',
		)
	const root = h.div
		.class(
			'group relative flex flex-col items-center justify-center overflow-hidden rounded-[20px] border border-dashed transition-[background,border-color,box-shadow] duration-200 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand',
			highlighted
				? 'border-brand bg-brand-highlight'
				: disabled
					? 'border-surface-5 bg-surface-2'
					: 'border-surface-5 bg-surface-2 hover:bg-surface-3',
			disabled ? 'opacity-[0.65]' : '',
		)
		.children(
			// The button covers the whole card, so its tooltip is the card's.
			Tooltip(h, {
				...(key === undefined ? {} : { key }),
				text: tooltip,
				trigger: onClick === undefined || disabled ? button : button.on('click', onClick),
			}),
			h.div
				.class(
					'pointer-events-none relative z-10 flex h-full w-full flex-col items-center justify-center gap-4 px-3 text-center',
					dragActive ? 'text-brand' : 'text-contrast',
				)
				.children(
					icon !== undefined && h.div.class('size-8').children(icon),
					h.div
						.class('flex flex-col items-center gap-0.5 whitespace-nowrap')
						.children(
							h.span.class('text-base font-semibold leading-6').children(label),
							subtitle !== undefined &&
								h.span.class('text-sm font-medium leading-5 text-primary').children(subtitle),
						),
				),
		)
	if (!dropzone || disabled) return root
	const target = root
		.dropTarget({ accepts: ['Files'], dropEffect: 'copy' })
		.on('drop', onDrop ?? (() => undefined))
	const entered = onDragEnter === undefined ? target : target.on('dragenter', onDragEnter)
	return onDragLeave === undefined ? entered : entered.on('dragleave', onDragLeave)
}
