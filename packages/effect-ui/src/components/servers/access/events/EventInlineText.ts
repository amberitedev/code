import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../../../floating/Tooltip.ts'

export const EventInlineText = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{
		key,
		text,
		tooltip,
		children,
	}: {
		readonly key?: string | undefined
		readonly text: string | number
		readonly tooltip?: string
		readonly children?: C
	},
) =>
	Tooltip(h, {
		key,
		text: tooltip ?? String(text),
		truncated: true,
		trigger: h.button
			.attr('type', 'button')
			.class(
				'max-w-full min-w-0 cursor-default whitespace-normal break-words text-left @[800px]:truncate @[800px]:whitespace-nowrap',
			)
			.children(children !== undefined ? children : String(text)),
	})
