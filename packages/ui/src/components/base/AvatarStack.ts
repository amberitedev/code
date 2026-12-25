import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'
import { Avatar } from './Avatar.ts'

const ITEM_SIZE = 32
const ITEM_OFFSET = 24
const TILE =
	'absolute top-0 flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg border-[1.5px] border-solid border-surface-3 bg-surface-4'

/** The icons of a few things, each half under the one before it, with `+2` for those left out. */
export const AvatarStack = <M>(
	h: Html.H<M>,
	{
		items,
		max = 3,
	}: {
		readonly items: ReadonlyArray<{
			readonly id: string
			readonly name: string
			readonly iconUrl: string | null
		}>
		readonly max?: number
	},
) => {
	if (items.length === 0) return undefined
	const shown = items.slice(0, max)
	const over = items.length - shown.length
	const tiles = shown.length + (over > 0 ? 1 : 0)
	return h.div
		.attr('aria-hidden', 'true')
		.class('relative h-8 shrink-0')
		.style({ width: `${ITEM_SIZE + (tiles - 1) * ITEM_OFFSET}px` })
		.children(
			shown.map(({ id, name, iconUrl }, index) =>
				Tooltip(h, {
					key: `tile:${id}`,
					text: name,
					trigger: h.a
						.class(TILE, 'no-click-animation')
						.style({ left: `${index * ITEM_OFFSET}px`, zIndex: String(shown.length - index) })
						.children(
							Avatar(h, {
								key: `icon:${id}`,
								props: { src: iconUrl, alt: name, tintBy: id, size: '100%', noShadow: true },
							}),
						),
				}),
			),
			over > 0 &&
				h.div
					.class(TILE, 'text-xs font-bold text-contrast')
					.style({ left: `${shown.length * ITEM_OFFSET}px`, zIndex: '0' })
					.children(`+${over}`),
		)
}
