import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount } from 'effect/ui'

import { useDebugLogger } from './debug-logger.ts'

/**
 * Observes when a sticky element becomes stuck by inserting a zero-height sentinel before it
 * and emitting `true` while the sentinel is scrolled out of view (`useStickyObserver`).
 */
export const StickyObserverMount = Mount.makeStream(
	'StickyObserver',
	{ args: { label: Schema.optional(Schema.String) } },
	(el: HTMLElement, { label }) =>
		Stream.callback<boolean>((queue) =>
			Effect.gen(function* () {
				const debug = useDebugLogger(`sticky-observer${label ? `:${label}` : ''}`)
				let isStuck = false

				yield* Effect.acquireRelease(
					Effect.sync(() => {
						const parent = el.parentElement
						if (!parent) return null

						const sentinel = el.ownerDocument.createElement('div')
						sentinel.style.height = '0'
						const parentGap = getComputedStyle(parent).gap
						sentinel.style.marginBottom = parentGap ? `-${parentGap}` : '0'
						sentinel.setAttribute('aria-hidden', 'true')
						parent.insertBefore(sentinel, el)

						const observer = new IntersectionObserver(
							(entries) => {
								const entry = entries[0]
								if (!entry) return
								const next = !entry.isIntersecting
								if (next !== isStuck) {
									isStuck = next
									debug('isStuck changed:', isStuck)
									Queue.offerUnsafe(queue, isStuck)
								}
							},
							{ threshold: 0, rootMargin: '-1px 0px 0px 0px' },
						)
						observer.observe(sentinel)
						return { sentinel, observer }
					}),
					(handle) =>
						Effect.sync(() => {
							handle?.observer.disconnect()
							handle?.sentinel.remove()
						}),
				)
			}),
		),
)
