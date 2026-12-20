import './AvatarGroup.css'

import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'
import { Avatar } from './Avatar.ts'

export interface AvatarGroupItem {
	readonly key: string
	readonly name: string
	readonly src: string | null
	/** Faded into `--avatar-group-bg`, for something that is gone. */
	readonly muted?: boolean
	/** Given a soft blue glow, for something that changed. */
	readonly highlighted?: boolean
}

/**
 * Avatars fanned out like a hand of cards, the first `max` of them, then the count of the rest.
 * `--avatar-group-bg` should match the background behind the group.
 */
export const AvatarGroup = <M>(
	h: Html.H<M>,
	{
		items,
		size = 40,
		max = 8,
	}: {
		readonly items: ReadonlyArray<AvatarGroupItem>
		readonly size?: number
		readonly max?: number
	},
) => {
	const visible = items.slice(0, max)
	const rest = items.length - visible.length
	return h.div
		.class('flex min-w-0 items-center')
		.style({ '--size': `${size}px` })
		.children(
			visible.map((item, index) =>
				Tooltip(h, {
					key: `tile-${item.key}`,
					text: item.name,
					// An `a` with no `href` is plain content that still carries a hover tooltip.
					trigger: h.a
						.class(
							'avatar-group-tile',
							index % 2 === 0 && 'tilt-right',
							index > 0 && 'overlap',
							item.muted === true && 'muted',
							item.highlighted === true && 'highlighted',
						)
						.children(
							Avatar(h, {
								key: `avatar-${item.key}`,
								props: {
									src: item.src,
									tintBy: item.name,
									alt: item.name,
									size: `${size}px`,
									padTransparentCorners: true,
									noShadow: true,
								},
							}),
						),
				}),
			),
			rest > 0 &&
				h.span
					.class('ml-3 shrink-0 text-sm font-semibold tabular-nums text-secondary')
					.children(`+${rest}`),
		)
}
