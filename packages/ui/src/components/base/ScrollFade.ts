import './ScrollArea.css'
import './ScrollablePanel.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { ScrollArea } from 'effect/ui/kit'

/**
 * Scrolls `content` past `maxHeight` and fades the edges where more of it is hidden, on the kit's
 * `ScrollArea`. `class` goes on the outer element.
 */
export const ScrollFade = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		content,
		maxHeight,
		size = '1.5rem',
		class: className,
	}: {
		readonly key?: string | undefined
		readonly content: View.Content<M, R>
		/** A CSS length, such as `242px`. */
		readonly maxHeight: string
		/** How far each fade reaches in. */
		readonly size?: string
		readonly class?: string | undefined
	},
) =>
	ScrollArea(h, {
		...(key === undefined ? {} : { key }),
		view: (area) =>
			area
				.root(h.div.class('scrollable-pane-fades scroll-fade relative', className))
				.style({ '--_fade-height': size })
				.children(
					area
						.viewport(
							h.div.class(
								'scroll-area-viewport w-full overflow-y-auto transition-[max-height] duration-200 ease-out motion-reduce:transition-none',
							),
						)
						.style({ maxHeight })
						.children(area.content(h.div).children(content)),
					area.scrollbar({
						element: h.div.class('scroll-area-scrollbar'),
						thumb: h.div.class('scroll-area-thumb'),
					}),
				),
	})
