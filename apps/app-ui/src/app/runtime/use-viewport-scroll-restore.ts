import { Effect, Schema, Stream } from 'effect'
import { Component, Mount } from 'effect/ui'

const RESTORE_TIMEOUT_MS = 2000
const CANCEL_EVENTS = ['wheel', 'touchstart', 'mousedown', 'keydown'] as const

/** Where a navigation went: what the old router guards read from `to` and `from`. */
export const ScrollEntry = Schema.Struct({
	/** The navigation's sequence: 0 for the first page. */
	seq: Schema.Number,
	path: Schema.String,
	/** The path with its search and hash, which saved offsets are keyed by. */
	fullPath: Schema.String,
	/** Back or forward. */
	pop: Schema.Boolean,
	/** `meta.saveScroll`: back and forward to the page restore its offset. */
	saveScroll: Schema.Boolean,
	/** `meta.manualScroll`: the page handles its own scroll position. */
	manualScroll: Schema.Boolean,
})
export type ScrollEntry = typeof ScrollEntry.Type

/**
 * What a navigation does to `.app-viewport`'s scroll, with `top` the offset the page it left was
 * at. `undefined` when it stays on the same path: nothing happens. Otherwise any restore still
 * running stops, and `top` is where the new page goes, or `null` to leave it.
 */
export const navigationScroll = (
	from: ScrollEntry,
	to: ScrollEntry,
	saved: ReadonlyMap<string, number>,
	top: number,
): { readonly saved: ReadonlyMap<string, number>; readonly top: number | null } | undefined => {
	if (to.path === from.path) return undefined
	const next = from.saveScroll ? new Map(saved).set(from.fullPath, top) : saved
	if (to.manualScroll) return { saved: next, top: null }
	return { saved: next, top: to.pop && to.saveScroll ? (next.get(to.fullPath) ?? 0) : 0 }
}

/**
 * Manages `.app-viewport` scrolling on navigation. Pages scroll inside the viewport rather than the
 * window, so the Router's own scrolling is off (`main.ts`). Mount it on an element inside the
 * viewport, with the latest navigation.
 *
 * - Routes with `saveScroll` get their offset restored on back/forward navigation.
 * - Routes with `manualScroll` handle their own scroll position.
 * - Every other navigation scrolls to the top, on the next frame.
 *
 * The offset a page leaves at is the one its last scroll event saw: by the time a navigation
 * arrives here the next page is in, and reading the offset would give that page's.
 */
export const ViewportScrollRestore = Mount.make(
	'ViewportScrollRestore',
	{ args: ScrollEntry.fields },
	(node: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			const viewport = node.closest<HTMLElement>('.app-viewport')
			if (viewport === null) return Component.noop
			let current: ScrollEntry = first
			let saved: ReadonlyMap<string, number> = new Map()
			let top = viewport.scrollTop
			let activeScroll = 0
			const cancelScroll = () => {
				activeScroll++
			}
			const track = () => {
				top = viewport.scrollTop
			}

			/**
			 * Retries each frame until the offset lands, since content can keep loading after the page
			 * renders. Stops on timeout, user interaction, or another navigation.
			 */
			const restoreScroll = (target: number, scrollId: number) => {
				const deadline = performance.now() + RESTORE_TIMEOUT_MS
				for (const event of CANCEL_EVENTS) {
					window.addEventListener(event, cancelScroll, { capture: true, passive: true })
				}
				const finish = () => {
					for (const event of CANCEL_EVENTS) window.removeEventListener(event, cancelScroll, true)
				}
				const attempt = () => {
					if (scrollId !== activeScroll || performance.now() > deadline) return finish()
					viewport.scrollTo(0, target)
					if (viewport.scrollTop >= target - 1) return finish()
					requestAnimationFrame(attempt)
				}
				requestAnimationFrame(attempt)
			}

			yield* Effect.acquireRelease(
				Effect.sync(() => viewport.addEventListener('scroll', track, { passive: true })),
				() =>
					Effect.sync(() => {
						viewport.removeEventListener('scroll', track)
						cancelScroll()
					}),
			)
			yield* Stream.runForEach(changes, (to) =>
				Effect.sync(() => {
					const from = current
					current = to
					const next = to.seq === from.seq ? undefined : navigationScroll(from, to, saved, top)
					if (next === undefined) return
					saved = next.saved
					cancelScroll()
					top = viewport.scrollTop
					if (next.top === null) return
					const target = next.top
					const scrollId = ++activeScroll
					requestAnimationFrame(() => {
						if (scrollId === activeScroll) restoreScroll(target, scrollId)
					})
				}),
			)
			return Component.noop
		}),
)
