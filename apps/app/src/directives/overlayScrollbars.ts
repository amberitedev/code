import { OverlayScrollbars, type PartialOptions } from 'overlayscrollbars'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

const defaultOverlayScrollbarsOptions = Object.freeze<PartialOptions>({
	scrollbars: {
		theme: 'os-theme-dark',
		autoHide: 'move',
		autoHideDelay: 800,
	},
})

const mergeOptions = (options: PartialOptions = {}): PartialOptions => ({
	...defaultOverlayScrollbarsOptions,
	...options,
	scrollbars: {
		...defaultOverlayScrollbarsOptions.scrollbars,
		...(options.scrollbars ?? {}),
	},
})

// Options are plain data, compared by value so a render with equal options changes nothing.
const Options = Schema.declare(
	(input: unknown): input is PartialOptions => typeof input === 'object' && input !== null,
)

/**
 * The old `v-overlay-scrollbars` directive: `h.div.onMount(OverlayScrollbarsMount({ options }))`.
 * `self` keeps the element as its own scroller, for code that reads its scroll offset. `fade` marks
 * the parent with `data-fade-top` and `data-fade-bottom` while there is more to scroll that way, so
 * a `group` parent can show fade overlays (the old sidebar's `useScrollIndicator`).
 */
export const OverlayScrollbarsMount = Mount.make(
	'OverlayScrollbars',
	{
		args: {
			options: Schema.optional(Options),
			self: Schema.optional(Schema.Boolean),
			fade: Schema.optional(Schema.Boolean),
		},
	},
	(element: HTMLElement, { options, self, fade }, changes) =>
		Effect.gen(function* () {
			const instance = yield* Effect.acquireRelease(
				Effect.sync(() =>
					OverlayScrollbars(
						self ? { target: element, elements: { viewport: element } } : element,
						mergeOptions(options),
					),
				),
				(instance) => Effect.sync(() => instance.destroy()),
			)
			const parent = element.parentElement
			if (fade && parent !== null) {
				const viewport = instance.elements().viewport
				const update = () => {
					parent.toggleAttribute('data-fade-top', viewport.scrollTop > 0)
					parent.toggleAttribute(
						'data-fade-bottom',
						viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1,
					)
				}
				yield* Effect.acquireRelease(
					Effect.sync(() => instance.on('updated', update)),
					(off) => Effect.sync(off),
				)
				viewport.addEventListener('scroll', update, { passive: true })
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => viewport.removeEventListener('scroll', update)),
				)
				update()
			}
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => instance.options(mergeOptions(next.options))),
			)
			return Component.noop
		}),
)
