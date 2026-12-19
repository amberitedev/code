import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

/** The X that clears an input: `InputClearButton(h).on('click', Msg.ClearedSearch())`. */
export const InputClearButton = <M>(
	h: Html.H<M>,
	{
		disabled = false,
		label = 'Clear input',
	}: { readonly disabled?: boolean; readonly label?: string } = {},
) =>
	h.button
		.attr('type', 'button')
		.class(
			'relative flex size-5 shrink-0 touch-manipulation cursor-pointer select-none items-center justify-center border-none bg-transparent p-0 text-secondary opacity-60 transition-colors before:absolute before:-inset-2 hover:text-contrast hover:opacity-100 focus-visible:text-contrast focus-visible:opacity-100 group-focus-within/input:text-contrast group-focus-within/input:opacity-100 disabled:pointer-events-none',
		)
		.attr('aria-label', label)
		.disabled(disabled)
		.children(XIcon(h).class('size-5').attr('aria-hidden', 'true'))
