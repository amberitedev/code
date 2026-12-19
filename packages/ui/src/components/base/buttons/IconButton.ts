import type { Html } from 'effect/ui/html'

import { ButtonFrame } from './ButtonFrame.ts'
import type { ButtonProps } from './types.ts'

export interface IconButtonProps extends ButtonProps {
	/** The button's accessible name, as it shows no text. */
	readonly label: string
	readonly circular?: boolean
}

/** A square icon-only `<button>`: `IconButton(h, { label: 'Dismiss' }).on('click', ...).children(XIcon(h))`. */
export const IconButton = <M>(
	h: Html.H<M>,
	{
		label,
		type = 'base',
		color,
		size = 'md',
		interaction,
		nativeType = 'button',
		circular = true,
		disabled = false,
		loading = false,
	}: IconButtonProps,
) =>
	ButtonFrame(h.button, { type, color, size, interaction, iconOnly: true, circular, nativeType })
		.disabled(disabled || loading)
		.attr('aria-label', label)
		.attr('aria-busy', loading ? 'true' : undefined)
