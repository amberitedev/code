import './index.css'

import { Effect } from 'effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const ITEM = '[data-page-header-metadata-item]'
const ROW_START = 'data-page-header-metadata-row-start'

// Marks the item that starts each wrapped row, so its divider hides there.
const markRowStarts = (root: HTMLElement) => {
	const isRtl = getComputedStyle(root).direction === 'rtl'
	let previousOffset: number | null = null
	for (const item of root.querySelectorAll<HTMLElement>(ITEM)) {
		const offset = item.offsetLeft
		const startsRow =
			previousOffset === null ||
			(isRtl ? offset >= previousOffset - 1 : offset <= previousOffset + 1)
		item.toggleAttribute(ROW_START, startsRow)
		previousOffset = offset
	}
}

// Runs until the element goes, which interrupts it and disconnects the observers.
const TrackRows = Mount.make('PageHeaderMetadataRows', {}, (root: HTMLElement) =>
	Effect.suspend(() => {
		const observed = new Set<Element>()
		const resize = new ResizeObserver(() => schedule())
		const observeItems = () => {
			for (const item of root.querySelectorAll(ITEM)) {
				if (observed.has(item)) continue
				resize.observe(item)
				observed.add(item)
			}
		}
		const schedule = () =>
			queueMicrotask(() => {
				observeItems()
				markRowStarts(root)
			})
		const mutation = new MutationObserver(schedule)
		schedule()
		resize.observe(root)
		observeItems()
		mutation.observe(root, { childList: true, subtree: true })
		return Effect.never.pipe(
			Effect.as(Component.noop),
			Effect.ensuring(
				Effect.sync(() => {
					resize.disconnect()
					mutation.disconnect()
				}),
			),
		)
	}),
)

/** The metadata row under a page title. Items carry `data-page-header-metadata-item`. */
export const PageHeaderMetadata = <M>(h: Html.H<M>) =>
	h.div
		.attr('data-v-49ee96df', '')
		.class('page-header-metadata flex min-w-0 flex-wrap items-center gap-x-[1.625rem] gap-y-2')
		.onMount(TrackRows())
