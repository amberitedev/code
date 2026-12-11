import './ServerStatCard.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

const scoped = 'data-v-969f1b2e'

const frame =
	'@container relative isolate min-h-[145px] w-full overflow-hidden rounded-xl border border-solid border-surface-4 bg-surface-3 p-5'

/**
 * A server stat as a card: a title and icon over a big value. `href` makes it a link. `value`
 * content replaces the value text, `children` go under it and `background` behind.
 */
export const ServerStatCard = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{
		title,
		icon,
		value,
		secondary,
		href,
		valueContent,
		children,
		background,
	}: {
		readonly title: string
		readonly icon: Icon
		readonly value?: string | undefined
		readonly secondary?: string | null | undefined
		readonly href?: string | null | undefined
		readonly valueContent?: View.Content<M> | undefined
		readonly children?: C
		readonly background?: View.Content<M> | undefined
	},
) => {
	const body = h.div
		.attr(scoped, '')
		.class('relative z-10 flex flex-col gap-2')
		.children(
			h.div
				.attr(scoped, '')
				.class('flex items-center justify-between')
				.children(
					h.span
						.attr(scoped, '')
						.class('stat-drop-shadow flex items-center gap-2 text-lg font-medium text-primary')
						.children(title),
					icon(h)
						.attr(scoped, '')
						.class('stat-drop-shadow relative z-10 size-6')
						.attr('aria-hidden', 'true'),
				),
			h.span
				.attr(scoped, '')
				.class('stat-drop-shadow text-3xl font-bold text-contrast @[13rem]:text-4xl')
				.children(
					valueContent ??
						h.span
							.attr(scoped, '')
							.class('flex flex-wrap items-baseline gap-x-1')
							.children(
								h.span.attr(scoped, '').class('whitespace-nowrap').children(value),
								secondary &&
									h.span
										.attr(scoped, '')
										.class('stat-drop-shadow whitespace-nowrap text-sm font-normal text-secondary')
										.children(secondary),
							),
				),
			children,
		)
	return href
		? h.a
				.attr(scoped, '')
				.attr('href', href)
				.class(
					frame,
					'cursor-pointer transition-transform duration-100 hover:brightness-125 active:scale-95',
				)
				.children(body, background)
		: h.div.attr(scoped, '').class(frame).children(body, background)
}
