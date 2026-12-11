import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount } from 'effect/ui'

export function findScrollableAncestor(element: HTMLElement | null): HTMLElement | Window {
	if (!element) return window

	let current: HTMLElement | null = element.parentElement
	while (current) {
		const { overflowY } = getComputedStyle(current)
		if (overflowY === 'auto' || overflowY === 'scroll') {
			return current
		}
		current = current.parentElement
	}
	return window
}

export function getScrollTop(container: HTMLElement | Window): number {
	return container instanceof Window ? window.scrollY : container.scrollTop
}

export function getViewportHeight(container: HTMLElement | Window): number {
	return container instanceof Window ? window.innerHeight : container.clientHeight
}

/** Where a list sits in the element that scrolls it, as `useScrollViewport` tracked. */
export interface ScrollViewport {
	readonly scrollTop: number
	readonly viewportHeight: number
	/** The list's top within the scrolled content. */
	readonly containerOffset: number
	/** The list's bottom edge, relative to the window. */
	readonly listBottom: number
}

export const relativeScrollTop = (viewport: ScrollViewport) =>
	Math.max(0, viewport.scrollTop - viewport.containerOffset)

const measure = (list: HTMLElement, container: HTMLElement | Window): ScrollViewport => {
	const listRect = list.getBoundingClientRect()
	return {
		scrollTop: getScrollTop(container),
		viewportHeight: getViewportHeight(container),
		containerOffset:
			container instanceof Window
				? listRect.top + window.scrollY
				: listRect.top - container.getBoundingClientRect().top + container.scrollTop,
		listBottom: listRect.bottom,
	}
}

const sameViewport = (a: ScrollViewport, b: ScrollViewport) =>
	a.scrollTop === b.scrollTop &&
	a.viewportHeight === b.viewportHeight &&
	a.containerOffset === b.containerOffset &&
	a.listBottom === b.listBottom

/**
 * `useScrollViewport`: on the list's element, reports its `ScrollViewport` when it mounts and on
 * every scroll of its nearest scrolling ancestor, window resize, or resize of that ancestor. A
 * change of `syncKey` (such as the item count, as the old watch on the items) measures again.
 *
 * ```ts
 * h.div.onMount(ScrollViewportMount({ syncKey: rows.length }).pipe(Mount.map((viewport) => Msg.Scrolled({ viewport }))))
 * ```
 */
export const ScrollViewportMount = Mount.makeStream(
	'ScrollViewport',
	{ args: { syncKey: Schema.optional(Schema.Union([Schema.String, Schema.Number])) } },
	(list: HTMLElement, _args, changes) =>
		Stream.callback<ScrollViewport>((queue) =>
			Effect.gen(function* () {
				let container = findScrollableAncestor(list)
				let last: ScrollViewport | undefined
				const report = () => {
					const next = measure(list, container)
					if (last !== undefined && sameViewport(last, next)) return
					last = next
					Queue.offerUnsafe(queue, next)
				}
				const sync = () => {
					container = findScrollableAncestor(list)
					report()
				}
				sync()
				const scrolled = container
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						const observer = new ResizeObserver(() => sync())
						if (!(scrolled instanceof Window)) observer.observe(scrolled)
						scrolled.addEventListener('scroll', report, { passive: true })
						window.addEventListener('resize', sync, { passive: true })
						return observer
					}),
					(observer) =>
						Effect.sync(() => {
							observer.disconnect()
							scrolled.removeEventListener('scroll', report)
							window.removeEventListener('resize', sync)
						}),
				)
				yield* Stream.runForEach(changes, () => Effect.sync(sync)).pipe(Effect.forkScoped)
			}),
		),
)

export interface VirtualScrollOptions {
	readonly itemHeight: number
	readonly bufferSize?: number
	readonly initialItemCount?: number
	/** False renders every item. */
	readonly enabled?: boolean
}

/**
 * `useVirtualScroll`'s window over `count` items: the rows to render (`start` to `end`), the
 * offset of the first (`top`) and the list's full height. `viewport` is null until the list's
 * `ScrollViewportMount` reported.
 */
export function virtualRange(
	count: number,
	viewport: ScrollViewport | null,
	{ itemHeight, bufferSize = 5, initialItemCount = 20, enabled = true }: VirtualScrollOptions,
) {
	const totalHeight = count * itemHeight
	if (!enabled) return { start: 0, end: count, top: 0, totalHeight }
	if (!viewport) {
		return { start: 0, end: Math.min(count, initialItemCount), top: 0, totalHeight }
	}

	const start = Math.floor(relativeScrollTop(viewport) / itemHeight)
	const visibleCount = Math.ceil(viewport.viewportHeight / itemHeight)
	const rangeSize = visibleCount + bufferSize * 2

	const rangeStart = Math.min(Math.max(0, start - bufferSize), Math.max(0, count - rangeSize))
	const rangeEnd = Math.min(count, rangeStart + rangeSize)

	return { start: rangeStart, end: rangeEnd, top: rangeStart * itemHeight, totalHeight }
}

/** Whether the list's end is within `threshold` viewports, when `onNearEnd` fired. */
export const isNearEnd = (viewport: ScrollViewport, threshold = 0.2) =>
	viewport.viewportHeight > 0 &&
	viewport.listBottom - viewport.viewportHeight < viewport.viewportHeight * threshold

/** The scroll position that centres item `index`, as `scrollToIndex` scrolled to. */
export const scrollTopForIndex = (viewport: ScrollViewport, index: number, itemHeight: number) =>
	Math.max(
		0,
		viewport.containerOffset + index * itemHeight - (viewport.viewportHeight - itemHeight) / 2,
	)
