import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/**
 * One round button of the rail: a link when `href` is given, else a button sending `onClick`.
 * `primary` is the page itself, `subpage` one under it. `key` tells apart buttons that share a label.
 */
export const NavButton = <M, R = never>(
	h: Html.H<M>,
	{
		label,
		key = label,
		href,
		onClick,
		primary = false,
		subpage = false,
		disabled = false,
	}: {
		readonly label: string
		readonly key?: string
		readonly href?: string
		readonly onClick?: M
		readonly primary?: boolean
		readonly subpage?: boolean
		readonly disabled?: boolean
	},
	...icon: View.Children<M, R>
) =>
	Tooltip(h, {
		key,
		text: label,
		side: 'right',
		trigger: (href !== undefined
			? h.a.attr('href', href)
			: onClick !== undefined
				? h.button.attr('type', 'button').disabled(disabled).on('click', onClick)
				: h.button.attr('type', 'button').disabled(disabled)
		)
			.class(
				'nav-button flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full border-none bg-transparent text-2xl text-secondary transition-all hover:bg-button-bg hover:text-contrast active:scale-95 disabled:active:scale-100',
				primary && 'nav-button--active',
				subpage && 'nav-button--subpage',
				disabled && 'disabled',
			)
			.attrs({ draggable: 'false', 'aria-label': label })
			.children(...icon),
	})
