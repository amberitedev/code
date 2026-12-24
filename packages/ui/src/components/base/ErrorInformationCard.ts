import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

/** A page's own error in the middle of it: an icon, what went wrong, and what to do about it. */
export const ErrorInformationCard = <M, R = never>(
	h: Html.H<M>,
	{
		icon,
		title,
		description,
		action,
	}: {
		readonly icon: Icon
		readonly title: string
		readonly description: string
		/** An `xl` button, which fills the card's width. */
		readonly action?: View.Content<M, R> | undefined
	},
) =>
	h.div
		.class('flex max-w-lg flex-col items-center rounded-3xl bg-bg-raised p-8 shadow-xl')
		.children(
			h.div
				.class('flex flex-col items-center text-center')
				.children(
					h.div
						.class('flex flex-col items-center gap-4')
						.children(
							h.div
								.class('grid place-content-center rounded-full bg-bg-orange p-4')
								.children(icon(h).class('size-12 text-orange').attr('aria-hidden', 'true')),
							h.h1.class('m-0 mb-2 w-fit text-4xl font-bold').children(title),
						),
					h.p.class('text-lg text-secondary').children(description),
				),
			action !== undefined &&
				h.div.class('mt-4 flex !w-full flex-row gap-4 [&>*]:flex-1').children(action),
		)
