import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

/**
 * Vue's `v-html`, for HTML a trusted renderer already sanitized (`renderHighlightedString`):
 * `h.div.onMount(InnerHtml({ html }))`. The element must have no children of its own.
 */
export const InnerHtml = Mount.make(
	'InnerHtml',
	{ args: { html: Schema.String }, beforeCommit: true },
	(element: Element, { html }, changes) =>
		Effect.suspend(() => {
			element.innerHTML = html
			return Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					element.innerHTML = next.html
				}),
			).pipe(Effect.as(Component.noop))
		}),
)
