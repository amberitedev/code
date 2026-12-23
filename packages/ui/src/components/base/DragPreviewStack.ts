import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { TagItem } from './TagItem.ts'

/** What follows the pointer while `count` items are dragged: `content` on a stack, with the count. */
export const DragPreviewStack = <M, R = never>(
	h: Html.H<M>,
	{ count, content }: { readonly count: number; readonly content: View.Content<M, R> },
) =>
	h.div
		.attr('aria-hidden', 'true')
		.class('relative select-none')
		.children(
			count > 1 && [
				h.div
					.key('back')
					.class(
						'absolute inset-x-3 -bottom-2 top-2 rounded-2xl border border-solid border-surface-5 bg-surface-2 opacity-60 shadow-md',
					),
				h.div
					.key('middle')
					.class(
						'absolute inset-x-1.5 -bottom-1 top-1 rounded-2xl border border-solid border-surface-4 bg-surface-3 opacity-80 shadow-md',
					),
			],
			content,
			count > 1 &&
				TagItem(h)
					.class(
						'!absolute -right-2 -top-2 z-10 !border-surface-5 !bg-surface-4 tabular-nums text-secondary',
					)
					.children(String(count)),
		)
