import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

import {
	bindTooltipSource,
	TooltipSide,
	tooltipEnter,
	tooltipFocusIn,
	tooltipFocusOut,
	tooltipLeave,
	unbindTooltipSource,
} from '../../../providers/tooltip.ts'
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

			const measure = () => {
				const enabled = current.enabled ?? true
				const text = enabled ? truncatedTooltip(measuredTarget(), current.text) : undefined
				if (!text) {
					release()
					unbindTooltipSource(el)
					return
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
				bindTooltipSource(el, {
					placement: current.placement ?? 'top',
					getText: () => text,
				})
			}

			yield* Effect.acquireRelease(
				Effect.sync(() => {
					const ac = new AbortController()
					const { signal } = ac
					el.addEventListener('mouseenter', () => tooltipEnter(el), { signal })
					el.addEventListener('mouseleave', () => tooltipLeave(el), { signal })
					el.addEventListener('focusin', () => tooltipFocusIn(el), { signal })
					el.addEventListener(
						'focusout',
						(event) => {
							if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return
							tooltipFocusOut(el)
						},
						{ signal },
					)

					const observer = new ResizeObserver(() => measure())
					const observe = () => {
						observer.disconnect()
						const target = measuredTarget()
						if (target) observer.observe(target)
					}
					observe()
					queueMicrotask(measure)
					return { ac, observer, observe }
				}),
				({ ac, observer }) =>
					Effect.sync(() => {
						observer.disconnect()
						unbindTooltipSource(el)
						ac.abort()
						release()
					}),
			).pipe(
				Effect.andThen(({ observe }) =>
					Stream.runForEach(changes, (next) =>
						Effect.sync(() => {
							const selectorChanged = next.selector !== current.selector
							current = next
							if (selectorChanged) observe()
							queueMicrotask(measure)
						}),
					),
				),
			)
			return Component.noop
		}),
)
