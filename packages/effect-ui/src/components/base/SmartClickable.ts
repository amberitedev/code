import './SmartClickable.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const scoped = 'data-v-d9d196a0'

/**
 * A card with a link or button laid over it: `clickable` fills the card, and the contents show its
 * hover, focus and press through `smart-clickable:*` classes on their children. `class` goes on
 * the contents, where the old one put its attributes.
 */
export const SmartClickable = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{
		clickable,
		disabled = false,
		class: contentsClass,
		children,
	}: {
		readonly clickable?: View.Content<M> | undefined
		readonly disabled?: boolean
		readonly class?: string | undefined
		readonly children?: C
	},
) =>
	h.div
		.attr(scoped, '')
		.class('smart-clickable', clickable !== undefined && 'smart-clickable--has-clickable')
		.children(
			clickable,
			h.div
				.attr(scoped, '')
				.class(
					contentsClass,
					'smart-clickable__contents',
					disabled && 'smart-clickable__contents--disabled',
					clickable !== undefined && !disabled && 'pointer-events-none',
				)
				.children(children),
		)
