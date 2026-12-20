import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from './Tooltip.ts'

/**
 * A hover tooltip on something that is not a button or link, such as a tag or an icon, with the
 * plain element as the trigger. It floats in the kit's layer like `Tooltip`, so no ancestor clips it.
 * The kit types a trigger as a button or link but only needs the element to hover.
 */
export const HoverTip = <M>(
	h: Html.H<M>,
	{
		key,
		text,
		trigger,
	}: {
		readonly key: string
		readonly text: string
		readonly trigger: View.PartTarget<'span' | 'div'>
	},
) =>
	Tooltip(h, {
		key,
		text,
		// The tooltip's trigger part only wires hover and focus onto the element.
		trigger: trigger as unknown as Html.H<M>['button'],
	})
