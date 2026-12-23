import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { AutoLink } from './AutoLink.ts'

/** A back-navigation link with a leading left chevron. */
export const BackToParentLink = <M, R = never>(
	h: Html.H<M>,
	{
		to,
		onClick,
		children,
	}: {
		readonly to?: string | undefined
		readonly onClick?: M | undefined
		readonly children?: View.Children<M, R>
	},
) =>
	AutoLink(h, { to, onClick })
		.class(
			'mb-4 flex w-fit items-center gap-2 rounded-lg px-2 py-0.5 pl-0 text-link hover:underline',
		)
		.children(ChevronLeftIcon(h).attr('aria-hidden', 'true').class('shrink-0'), children)
