import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

/**
 * The old `NewModal`'s `animateResize`: when the body's height changes while it is open, it eases
 * from the old height to the new over 200ms. `data-resizing` is on the body meanwhile.
 */
export const AnimateResizeMount = Mount.make(
	'AnimateResize',
	{ args: { enabled: Schema.Boolean } },
	(element: HTMLElement, { enabled }, changes) =>
		Effect.gen(function* () {
			let allowed = enabled
			let previousHeight: number | undefined
			let running: Animation | undefined
			const reset = () => {
				running?.cancel()
				running = undefined
				previousHeight = undefined
				element.removeAttribute('data-resizing')
			}
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					const observer = new ResizeObserver(([entry]) => {
						if (entry === undefined || running !== undefined) return
						const height = entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight
						const from = previousHeight
						previousHeight = height
						if (
							!allowed ||
							from === undefined ||
							Math.abs(height - from) < 1 ||
							matchMedia('(prefers-reduced-motion: reduce)').matches
						) {
							return
						}
						const animation = element.animate(
							[{ height: `${from}px` }, { height: `${height}px` }],
							{ duration: 200, easing: 'ease-in-out' },
						)
						running = animation
						element.setAttribute('data-resizing', '')
						const finish = () => {
							if (running !== animation) return
							running = undefined
							element.removeAttribute('data-resizing')
						}
						animation.onfinish = finish
						animation.oncancel = finish
					})
					observer.observe(element)
					return observer
				}),
				(observer) =>
					Effect.sync(() => {
						observer.disconnect()
						reset()
					}),
			)
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					allowed = next.enabled
					if (!allowed) reset()
				}),
			)
			return Component.noop
		}),
)
