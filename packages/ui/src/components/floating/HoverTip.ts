import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from './Tooltip.ts'

/**
 * A hover tooltip on something that is not a button or link, such as a tag or an icon. It floats in
 * the kit's layer like `Tooltip`, so no ancestor clips it. The kit's trigger part must sit on a
 * button or link, so the element goes inside a link with no href, whose box the tip points at. Like
 * the old directive, that link takes focus so a keyboard shows the tip. With no `text` it is the trigger alone.
 */
export const HoverTip = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		text,
		trigger,
		labelled = true,
		class: className = 'shrink-0',
		delay,
	}: {
		readonly key: string
		readonly text: string | undefined
		readonly trigger: View.Content<M, R>
		/** Names the trigger by the tip, unless something inside it already has a name. */
		readonly labelled?: boolean
		/** How the link's box sits in its parent, for a trigger that may shrink. */
		readonly class?: string
		readonly delay?: number
	},
) =>
	text === undefined
		? trigger
		: Tooltip(h, {
				key,
				text,
				delay,
				trigger: h.a
					.class('inline-flex', className)
					.attr('tabindex', '0')
					.attr('aria-label', labelled ? text : undefined)
					.children(trigger),
			})
