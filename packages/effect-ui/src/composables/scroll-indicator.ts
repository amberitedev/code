import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount } from 'effect/ui'

import { useDebugLogger } from './debug-logger.ts'

export const ScrollIndicatorState = Schema.Struct({
	showTopFade: Schema.Boolean,
	showBottomFade: Schema.Boolean,
})
export type ScrollIndicatorState = typeof ScrollIndicatorState.Type

export const initialScrollIndicatorState: ScrollIndicatorState = {
	showTopFade: false,
	showBottomFade: false,
}

export interface ScrollMetrics {
	readonly scrollTop: number
	readonly scrollHeight: number
	readonly clientHeight: number
}

export function computeScrollIndicator(
	{ scrollTop, scrollHeight, clientHeight }: ScrollMetrics,
	tolerance = 1,
): ScrollIndicatorState {
	const isScrollable = scrollHeight > clientHeight + tolerance
	if (!isScrollable) return initialScrollIndicatorState
	return {
		showTopFade: scrollTop > tolerance,
		showBottomFade: scrollTop < scrollHeight - clientHeight - tolerance,
	}
}

const nextFrame = Effect.callback<void>((resume) => {
	const id = requestAnimationFrame(() => resume(Effect.void))
	return Effect.sync(() => cancelAnimationFrame(id))
})

const sameState = (a: ScrollIndicatorState, b: ScrollIndicatorState) =>
	a.showTopFade === b.showTopFade && a.showBottomFade === b.showBottomFade

/**
 * Tracks top/bottom scroll-fade visibility on a scrollable container (`useScrollIndicator`).
 * Change `syncKey` to force a re-check, as `forceCheck()` did.
 */
export const ScrollIndicatorMount = Mount.makeStream(
	'ScrollIndicator',
	{
		args: {
			watchContent: Schema.optional(Schema.Boolean),
			debounceMs: Schema.optional(Schema.Number),
			tolerance: Schema.optional(Schema.Number),
			debug: Schema.optional(Schema.Boolean),
			syncKey: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
		},
	},
	(container: HTMLElement, initialArgs, changes) =>
		Stream.callback<ScrollIndicatorState>((queue) =>
			Effect.gen(function* () {
				let currentArgs = initialArgs
				const log = useDebugLogger('ScrollIndicator')
				let last: ScrollIndicatorState | undefined

				const check = Effect.sync(() => {
					const tolerance = currentArgs.tolerance ?? 1
					const next = computeScrollIndicator(container, tolerance)
					if (currentArgs.debug) {
						log('Checking scroll state', {
							scrollTop: container.scrollTop,
							scrollHeight: container.scrollHeight,
							clientHeight: container.clientHeight,
							...next,
						})
					}
					if (last !== undefined && sameState(last, next)) return
					last = next
					Queue.offerUnsafe(queue, next)
				})
				const atNextFrame = Effect.andThen(nextFrame, check)

				// A new request replaces the pending wait, but not a check already waiting for its frame,
				// so a scroll that fires every frame still checks once a frame.
				const runWait = yield* FiberHandle.makeRuntime<never>()
				const runFrame = yield* FiberHandle.makeRuntime<never>()
				const requestFrame = Effect.sync(() => runFrame(atNextFrame))
				const checkScrollState = () =>
					runWait(Effect.delay(requestFrame, currentArgs.debounceMs ?? 0))
				const forceCheck = () => runWait(requestFrame)

				yield* Effect.acquireRelease(
					Effect.sync(() => {
						const resizeObserver = new ResizeObserver(() => checkScrollState())
						resizeObserver.observe(container)

						let mutationObserver: MutationObserver | null = null
						if (currentArgs.watchContent !== false) {
							mutationObserver = new MutationObserver(() => checkScrollState())
							mutationObserver.observe(container, {
								childList: true,
								subtree: true,
								characterData: true,
								attributes: false,
							})
						}
						return { resizeObserver, mutationObserver }
					}),
					({ resizeObserver, mutationObserver }) =>
						Effect.sync(() => {
							resizeObserver.disconnect()
							mutationObserver?.disconnect()
						}),
				)
				yield* Stream.merge(
					Stream.fromEventListener(container, 'scroll', { passive: true }),
					Stream.fromEventListener(window, 'resize', { passive: true }),
				).pipe(
					Stream.runForEach(() => Effect.sync(checkScrollState)),
					Effect.forkScoped({ startImmediately: true }),
				)
				forceCheck()

				yield* Stream.runForEach(changes, (nextArgs) =>
					Effect.sync(() => {
						currentArgs = nextArgs
						forceCheck()
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)
