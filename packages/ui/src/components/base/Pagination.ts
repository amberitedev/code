import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import EllipsisVerticalIcon from '@modrinth/assets/icons/ellipsis-vertical.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AnimateWidth } from '../../composables/animated-size.ts'
import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { Button } from './buttons/Button.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { IconButton } from './buttons/IconButton.ts'
import { Input } from './inputs/Input.ts'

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

export const FocusPageInput = Mount.make('FocusPageInput', {}, (input: HTMLElement) =>
	Effect.as(
		Effect.sync(() => input.focus()),
		Component.noop,
	),
)

export const PageGapEvents = UiSchema.TaggedEnum({ Picked: { page: Schema.Number } })

const GapMessage = UiSchema.TaggedEnum({
	Opened: {},
	Closed: {},
	Typed: { page: Schema.NullOr(Schema.Number) },
	Submitted: {},
})

/** The "..." between page numbers. Pressing it asks for a page number, and Enter goes there. */
export const PageGap = Html.component({
	name: 'PageGap',
	props: Schema.Struct({ count: Schema.Number, label: Schema.String }),
	model: Schema.Struct({ open: Schema.Boolean, page: Schema.NullOr(Schema.Number) }),
	message: GapMessage,
	events: PageGapEvents,
}).make({
	init: () => ({ open: false, page: null }),
	update: {
		Opened: ($) => $.evolve({ open: true, page: null }),
		Closed: ($) => $.evolve({ open: false }),
		Typed: ($, { page }) => $.evolve({ page }),
		Submitted: ($) => {
			const { page } = $.model
			const closed = $.evolve({ open: false })
			return page !== null && Number.isInteger(page) && page >= 1 && page <= $.props.count
				? closed.emit(PageGapEvents.Picked({ page }))
				: closed
		},
	},
	view: (h, model) => {
		const { count, label } = h.props
		return h.div.class('grid place-content-center').children(
			model.open
				? Input(h, {
						key: 'page',
						type: 'number',
						value: model.page ?? undefined,
						min: 1,
						max: count,
						clamp: true,
						placeholder: '...',
						wrapperClass: 'w-14',
						inputAttrs: { 'aria-label': label },
						onInput: (value) =>
							GapMessage.Typed({ page: typeof value === 'number' ? value : null }),
						input: (input) =>
							input
								.onMount(FocusPageInput({}))
								.on('keydown', ({ key }) =>
									key === 'Enter'
										? GapMessage.Submitted()
										: key === 'Escape'
											? GapMessage.Closed()
											: undefined,
								)
								.on('focusout', GapMessage.Closed()),
					})
				: Tooltip(h, {
						key: 'gap',
						text: label,
						trigger: h.button
							.attr('type', 'button')
							.attr('aria-label', label)
							.class(
								'grid place-content-center rotate-90 cursor-pointer border-0 bg-transparent text-primary',
							)
							.on('click', GapMessage.Opened())
							.children(EllipsisVerticalIcon(h).attr('aria-hidden', 'true')),
					}),
		)
	},
})

/**
 * Page buttons with previous and next arrows. It shows nothing for a single page. `onPage` sends
 * the page asked for, by a button or typed in a gap.
 */
export const Pagination = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		page,
		count,
		onPage,
		animateWidth = false,
		class: className,
	}: {
		/** Tells the pagers of one page apart, such as `top` and `bottom`. */
		readonly key: string
		readonly intl: VIntlFormatters
		readonly page: number
		readonly count: number
		readonly onPage: (page: number) => M
		/** Glides as its width changes, so the buttons beside it don't jump. */
		readonly animateWidth?: boolean
		readonly class?: string | undefined
	},
) => {
	if (count <= 1) return h.div.class('hidden')
	const items = pageItems(page, count)
	const nav = animateWidth
		? h.nav.class('-m-1 justify-end overflow-hidden p-1').onMount(AnimateWidth({}))
		: h.nav
	return nav
		.class('flex items-center gap-1 tabular-nums', className)
		.attr('aria-label', 'Pagination')
		.children(
			page > 1 &&
				Tooltip(h, {
					key: `${key}:previous`,
					text: intl.formatMessage(messages.previousPage),
					trigger: IconButton(h, {
						label: intl.formatMessage(messages.previousPage),
						type: 'quiet',
					})
						.on('click', onPage(page - 1))
						.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
				}),
			items.map((item, index) =>
				item === '-'
					? PageGap(h, {
							key: `${key}:gap:${index}`,
							props: { count, label: intl.formatMessage(messages.goToPage) },
							onEmit: {
								Picked: (picked) => (picked.page === page ? undefined : onPage(picked.page)),
							},
						})
					: Button(h, { type: 'quiet', interaction: page === item ? 'none' : undefined })
							.key(`page:${item}`)
							.attr('aria-current', page === item ? 'page' : undefined)
							.class(
								'!min-w-9 !rounded-full',
								page === item && '!cursor-default !bg-button-bgSelected !text-button-textSelected',
							)
							.on('click', () => (page === item ? undefined : onPage(item)))
							.children(String(item)),
			),
			page < count &&
				Tooltip(h, {
					key: `${key}:next`,
					text: intl.formatMessage(messages.nextPage),
					trigger: IconButton(h, { label: intl.formatMessage(messages.nextPage), type: 'quiet' })
						.on('click', onPage(page + 1))
						.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
				}),
		)
}
