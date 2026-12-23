import * as Effect from 'effect/Effect'
import { Mount } from 'effect/ui'

const TIMING = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }

const glide = (element: HTMLElement, side: 'width' | 'height') =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const measure = () => (side === 'width' ? element.offsetWidth : element.offsetHeight)
			let settled = measure()
			let running: Animation | undefined
			const mutation = new MutationObserver(() => {
				const from = running === undefined ? settled : measure()
				running?.cancel()
				running = undefined
				settled = measure()
				if (from === 0 || from === settled) return
				if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
				const animation = element.animate(
					[{ [side]: `${from}px` }, { [side]: `${settled}px` }],
					TIMING,
				)
				running = animation
				animation.onfinish = () => {
					if (running === animation) running = undefined
				}
			})
			mutation.observe(element, { childList: true, characterData: true, subtree: true })
			const resize = new ResizeObserver(() => {
				if (running === undefined) settled = measure()
			})
			resize.observe(element)
			return () => {
				mutation.disconnect()
				resize.disconnect()
				running?.cancel()
			}
		}),
		() => Effect.never,
		(stop) => Effect.sync(stop),
	)

/**
 * Glides an element to its new width when its content changes, such as a menu button showing
 * another choice: `Button(h).onMount(AnimateWidth({}))`. A resize of the page doesn't glide.
 */
export const AnimateWidth = Mount.make('AnimateWidth', {}, (element: HTMLElement) =>
	glide(element, 'width'),
)

/** `AnimateWidth` for the height, such as a list that shows more of its options. */
export const AnimateHeight = Mount.make('AnimateHeight', {}, (element: HTMLElement) =>
	glide(element, 'height'),
)
