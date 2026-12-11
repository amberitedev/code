import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { TooltipMount } from '../../../../directives/tooltip.ts'

export const EventInlineText = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{
		text,
		tooltip,
		children,
	}: {
		readonly text: string | number
		readonly tooltip?: string
		readonly children?: C
	},
) =>
	h.span
		.class(
			'max-w-full min-w-0 whitespace-normal break-words @[800px]:truncate @[800px]:whitespace-nowrap',
		)
		.onMount(TooltipMount({ text: tooltip ?? String(text), truncated: true }))
		.children(children !== undefined ? children : String(text))
