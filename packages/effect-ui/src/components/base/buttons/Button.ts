import type { Html } from 'effect/ui/html'

import { ButtonFrame } from './ButtonFrame.ts'
import type { ButtonProps } from './types.ts'

/**
 * A `<button>`: `Button(h, { type: 'colored', color: 'brand' }).on('click', ...).children(...)`.
 * A loading button is disabled and busy.
 */
export const Button = <M>(
	h: Html.H<M>,
	{
		type = 'base',
		color,
		size = 'md',
		interaction,
		nativeType = 'button',
		disabled = false,
		loading = false,
	}: ButtonProps = {},
) =>
	ButtonFrame(h.button, { type, color, size, interaction, nativeType })
		.disabled(disabled || loading)
		.attr('aria-busy', loading ? 'true' : undefined)
