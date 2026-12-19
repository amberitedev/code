import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

/** A name with an optional icon before it, in bold secondary text. */
export const SimpleBadge = <M>(
	h: Html.H<M>,
	{
		icon,
		formattedName,
	}: {
		readonly icon?: Icon | undefined
		readonly formattedName: string
		readonly color?: 'brand' | 'green' | 'blue' | 'purple' | 'orange' | 'red' | undefined
	},
) =>
	h.span
		.class('inline-flex items-center gap-1 align-middle font-semibold text-secondary')
		.children(icon?.(h).attr('aria-hidden', 'true').class('shrink-0'), ` ${formattedName}`)
