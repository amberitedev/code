import './UserAvatar.css'

import type { Html } from 'effect/ui/html'

import { Avatar } from '../base/Avatar.ts'

/**
 * A person's round avatar, with a green online dot cut into its corner when `badge` is set and
 * grayed out when `grayscale` is. Each one under the same parent needs its own `key`.
 */
export const UserAvatar = <M>(
	h: Html.H<M>,
	{
		key,
		src,
		size = '2rem',
		badge = false,
		grayscale = false,
	}: {
		readonly key: string
		readonly src: string | null
		readonly size?: string
		readonly badge?: boolean
		readonly grayscale?: boolean
	},
) =>
	h.div
		.class('user-avatar relative inline-flex shrink-0')
		.style({ '--_size': size })
		.children(
			h.div.class('flex', badge && 'user-avatar-cutout').children(
				Avatar(h, {
					key,
					props: { src, size, circle: true, noShadow: true, class: grayscale ? 'grayscale' : '' },
				}),
			),
			badge &&
				h.span
					.class('user-avatar-badge')
					.attr('aria-hidden', 'true')
					.children(h.span.class('block size-full rounded-full bg-green')),
		)
