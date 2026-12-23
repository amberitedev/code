import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import EllipsisVerticalIcon from '@modrinth/assets/icons/ellipsis-vertical.svg?view'
import type { Html } from 'effect/ui/html'

import { AnimateWidth } from '../../composables/animated-size.ts'
import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { Button } from './buttons/Button.ts'
import { IconButton } from './buttons/IconButton.ts'

const messages = defineMessages({
	goToPage: { id: 'ui.pagination.go-to-page', defaultMessage: 'Go to page' },
	previousPage: { id: 'ui.pagination.previous-page', defaultMessage: 'Previous page' },
	nextPage: { id: 'ui.pagination.next-page', defaultMessage: 'Next page' },
})

/**
 * The numbers a pager shows, `'-'` standing for a gap: `page` (1-based) and the one after it, with
 * the first and the last.
 */
export const pageItems = (page: number, count: number): ReadonlyArray<number | '-'> => {
	const items: Array<number | '-'> = []
	const start = page === count ? Math.max(1, page - 1) : page
	const end = Math.min(count, start + 1)
	if (start > 1) items.push(1)
	if (start > 2) items.push('-')
	for (let shown = start; shown <= end; shown++) items.push(shown)
	if (end < count - 1) items.push('-')
	if (end < count) items.push(count)
	return items
}

/**
 * Page buttons with previous and next arrows. It shows nothing for a single page. `onPage` sends
 * the page asked for; the gap button asks for a page number through `onGap`.
 */
export const Pagination = <M>(
	h: Html.H<M>,
	{
		intl,
		page,
		count,
		onPage,
		onGap,
		animateWidth = false,
		class: className,
	}: {
		readonly intl: VIntlFormatters
		readonly page: number
		readonly count: number
		readonly onPage: (page: number) => M
		readonly onGap?: (() => M) | undefined
		/** Glides as its width changes, so the buttons beside it don't jump. */
		readonly animateWidth?: boolean
		readonly class?: string | undefined
	},
) => {
	if (count <= 1) return h.div.class('hidden')
	const items = pageItems(page, count)
	const goTo = intl.formatMessage(messages.goToPage)
	const gapButton = h.button
		.attr('type', 'button')
		.attr('aria-label', goTo)
		.class(
			'grid place-content-center rotate-90 cursor-pointer border-0 bg-transparent text-primary',
		)
	const nav = animateWidth
		? h.nav.class('-m-1 justify-end overflow-hidden p-1').onMount(AnimateWidth({}))
		: h.nav
	return nav
		.class('flex items-center gap-1 tabular-nums', className)
		.attr('aria-label', 'Pagination')
		.children(
			page > 1 &&
				IconButton(h, { label: intl.formatMessage(messages.previousPage), type: 'quiet' })
					.key('previous')
					.on('click', onPage(page - 1))
					.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
			items.map((item, index) =>
				item === '-'
					? h.div
							.key(`gap:${index}`)
							.class('grid place-content-center')
							.children(
								(onGap === undefined ? gapButton : gapButton.on('click', onGap())).children(
									EllipsisVerticalIcon(h).attr('aria-hidden', 'true'),
								),
							)
					: Button(h, { type: 'quiet' })
							.key(`page:${item}`)
							.attr('aria-current', page === item ? 'page' : undefined)
							.class(
								'!min-w-9 !rounded-full',
								page === item &&
									'!cursor-default !bg-button-bgSelected font-semibold !text-button-textSelected',
								item > 99 && 'shrink',
							)
							.on('click', () => (page === item ? undefined : onPage(item)))
							.children(String(item)),
			),
			page < count &&
				IconButton(h, { label: intl.formatMessage(messages.nextPage), type: 'quiet' })
					.key('next')
					.on('click', onPage(page + 1))
					.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
		)
}
