import './DragPreviewStack.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { HeldRows } from './GroupedRows.ts'
import { TagItem } from './TagItem.ts'

/**
 * What follows the pointer while rows are dragged, drawn in the `preview` of `GroupedRows`: the row
 * the user took hold of, on a stack with the count when there are more. The others in sight fly from
 * their places into the stack first. `draw` draws one row's picture.
 */
export const DragPreviewStack = <M, R = never>(
	h: Html.H<M>,
	{
		held,
		count,
		draw,
		rounded = 'rounded-2xl',
		sourceWidth = true,
		duration = 500,
		fadeLead = 250,
	}: {
		readonly held: HeldRows
		readonly count: number
		readonly draw: (id: string) => View.Content<M, R> | undefined
		/** The corners of the stack's lower layers, as those of what `draw` draws. */
		readonly rounded?: string
		/** Each picture is as wide as its row. Otherwise it has a width of its own. */
		readonly sourceWidth?: boolean
		/** How long the rows fly, in milliseconds. */
		readonly duration?: number
		/** How long before their end the flying rows fade out. */
		readonly fadeLead?: number
	},
) => {
	const [top, ...others] = held.rows
	if (top === undefined) return undefined
	const width = (row: typeof top) => (sourceWidth ? { width: `${row.width}px` } : {})
	return h.div
		.class('absolute left-0 top-0')
		.style({
			transform: `translate3d(calc(var(--drag-x) + ${top.left - held.x}px), calc(var(--drag-y) + ${top.top - held.y}px), 0)`,
			'--drag-gather-duration': `${duration}ms`,
			'--drag-gather-end': `${duration - fadeLead}ms`,
		})
		.children(
			others.length > 0 &&
				h.div.class('drag-gather-items').children(
					others.map((row, index) =>
						h.div
							.key(row.id)
							.class('drag-gather-item absolute left-0 top-0')
							.style({
								...width(row),
								'--from-x': `${row.left - top.left}px`,
								'--from-y': `${row.top - top.top}px`,
								'--delay': `${Math.min(index + 1, 8) * 10}ms`,
							})
							.children(draw(row.id)),
					),
				),
			h.div
				.class('relative select-none', count > 1 && 'drag-gather-top')
				.style(width(top))
				.children(
					count > 1 && [
						h.div
							.key('back')
							.class(
								'drag-gather-layer drag-gather-layer-back absolute inset-x-3 -bottom-2 top-2 border border-solid border-surface-5 bg-surface-2 opacity-60 shadow-md',
								rounded,
							),
						h.div
							.key('middle')
							.class(
								'drag-gather-layer absolute inset-x-1.5 -bottom-1 top-1 border border-solid border-surface-4 bg-surface-3 opacity-80 shadow-md',
								rounded,
							),
					],
					h.div.key('top').class('relative').children(draw(top.id)),
					count > 1 &&
						TagItem(h)
							.class(
								'drag-gather-layer !absolute -right-2 -top-2 z-10 !border-surface-5 !bg-surface-4 tabular-nums text-secondary',
							)
							.children(String(count)),
				),
		)
}
