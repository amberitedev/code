import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../../floating/Tooltip.ts'

/**
 * A card's stat with a tooltip, as the old App's `v-tooltip` on a stat. The kit's tooltip needs a
 * focusable trigger, so the stat is a plain button that looks like text. `key` tells this tip
 * from the other cards' ones.
 */
export const CardTip = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		text,
		class: className,
		children,
	}: {
		readonly key: string
		readonly text: string
		readonly class?: string | undefined
		readonly children: View.Children<M, R>
	},
) =>
	Tooltip(h, {
		key,
		text,
		trigger: h.button
			.attr('type', 'button')
			.class(
				'm-0 cursor-default border-none bg-transparent p-0 text-left font-[inherit] text-[length:inherit] leading-[inherit] text-inherit',
				className,
			)
			.children(children),
	})
