import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from './Tooltip.ts'

/**
 * A hover tooltip on something that is not a button or link, such as a tag or an icon, with the
 * plain element as the trigger. It floats in the kit's layer like `Tooltip`, so no ancestor clips it.
 * The kit types a trigger as a button or link but only needs the element to hover and focus.
 */
export const HoverTip = <M>(
	h: Html.H<M>,
	{
		key,
		text,
		trigger,
		labelled = true,
	}: {
		readonly key: string
		readonly text: string
		readonly trigger: View.PartTarget<'span' | 'div'>
		/** Names the trigger by the tip, unless something inside it already has a name. */
		readonly labelled?: boolean
	},
) =>
	Tooltip(h, {
		key,
		text,
		// The tooltip's trigger part only wires hover and focus onto the element.
		// Like the old directive: a trigger nothing can focus takes focus, so a keyboard shows its tip.
		trigger: trigger
			.attr('tabindex', '0')
			.attr('aria-label', labelled ? text : undefined) as unknown as Html.H<M>['button'],
	})
