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
 * `self` keeps the element as its own scroller, for code that reads its scroll offset.
 */
export const OverlayScrollbarsMount = Mount.make(
	'OverlayScrollbars',
	{ args: { options: Schema.optional(Options), self: Schema.optional(Schema.Boolean) } },
	(element: HTMLElement, { options, self }, changes) =>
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
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => instance.options(mergeOptions(next.options))),
			)
			return Component.noop
		}),
)
