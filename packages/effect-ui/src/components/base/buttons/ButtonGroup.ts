import './ButtonGroup.css'

import type { Html } from 'effect/ui/html'

/**
 * Joins buttons into one segmented control: `ButtonGroup(h, { label }).children(Button(h), ...)`.
 * A `label` makes it a named group.
 */
export const ButtonGroup = <M>(h: Html.H<M>, { label }: { readonly label?: string } = {}) =>
	h.div
		.attr('data-v-e18dc6ee', '')
		.attr('role', label ? 'group' : undefined)
		.attr('aria-label', label)
		.class(
			'button-group inline-flex [&>[data-button]+[data-button]]:-ms-px [&>[data-button]:active]:z-10 [&>[data-button]:focus-visible]:z-10 [&>[data-button]:not(:disabled):not([aria-disabled=true]):hover]:z-10 [&>[data-button]:not(:first-child)]:rounded-l-none [&>[data-button]:not(:last-child)]:rounded-r-none',
		)
