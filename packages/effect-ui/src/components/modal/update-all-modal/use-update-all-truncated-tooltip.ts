import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

import { followTooltipEvents, Tooltips, TooltipSide } from '../../../providers/tooltip.ts'
import { truncatedTooltip } from '../../../utils/truncate.ts'

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const Args = {
	text: Schema.String,
	enabled: Schema.optional(Schema.Boolean),
	placement: Schema.optional(TooltipSide),
	/** Optional descendant selector to measure for truncation while binding the tooltip to the host element. */
	selector: Schema.optional(Schema.String),
}
type Args = Schema.Struct.Type<typeof Args>

/**
 * Mount that observes an element's size and binds a tooltip with `text` only while the element
 * (or the descendant matched by `selector`) is visually truncated.
 */
export const UpdateAllTruncatedTooltipMount = Mount.make(
	'UpdateAllTruncatedTooltip',
	{ args: Args },
	(el: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			const tooltips = yield* Tooltips
			let current = first
			let addedTabIndex = false
			let addedAriaLabel = false

			const release = () => {
				if (addedTabIndex) el.removeAttribute('tabindex')
				if (addedAriaLabel) el.removeAttribute('aria-label')
				addedTabIndex = false
				addedAriaLabel = false
			}

			const measuredTarget = () =>
				current.selector ? el.querySelector<HTMLElement>(current.selector) : el

			const measure = Effect.suspend(() => {
				const enabled = current.enabled ?? true
				const text = enabled ? truncatedTooltip(measuredTarget(), current.text) : undefined
				if (!text) {
					release()
					return tooltips.unbind(el)
				}
				if (
					!addedTabIndex &&
					!el.hasAttribute('tabindex') &&
					el.tabIndex < 0 &&
					!el.querySelector(FOCUSABLE)
				) {
					el.tabIndex = 0
					addedTabIndex = true
				}
				if (addedAriaLabel) {
					el.setAttribute('aria-label', text)
				} else if (
					!el.hasAttribute('aria-label') &&
					!el.hasAttribute('aria-labelledby') &&
					!el.querySelector('[aria-label], [aria-labelledby]')
				) {
					el.setAttribute('aria-label', text)
					addedAriaLabel = true
				}
				return tooltips.bind(el, { placement: current.placement ?? 'top', getText: () => text })
			})
			// Measures after the render that caused it, once however often it is asked.
			const runMeasure = yield* FiberHandle.makeRuntime<never>()
			const measureSoon = () => runMeasure(Effect.andThen(Effect.yieldNow, measure))

			const observer = yield* Effect.acquireRelease(
				Effect.sync(() => new ResizeObserver(measureSoon)),
				(observer) =>
					Effect.andThen(Effect.sync(() => observer.disconnect()), tooltips.unbind(el)).pipe(
						Effect.andThen(Effect.sync(release)),
					),
			)
			const observe = () => {
				observer.disconnect()
				const target = measuredTarget()
				if (target) observer.observe(target)
			}
			observe()
			measureSoon()
			yield* followTooltipEvents(el)
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					const selectorChanged = next.selector !== current.selector
					current = next
					if (selectorChanged) observe()
					measureSoon()
				}),
			)
			return Component.noop
		}),
)
