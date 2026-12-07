import { Effect, Schema, Stream } from 'effect'
import { Component, Mount } from 'effect/ui'

import {
	bindTooltipSource,
	TooltipSide,
	tooltipEnter,
	tooltipFocusIn,
	tooltipFocusOut,
	tooltipLeave,
	unbindTooltipSource,
} from '../providers/tooltip.ts'

const TooltipArgs = {
	/** Nothing (null, undefined or '') shows no tooltip. */
	text: Schema.optional(Schema.NullOr(Schema.String)),
	delay: Schema.optional(Schema.Number),
	class: Schema.optional(Schema.String),
	placement: Schema.optional(TooltipSide),
}
type TooltipArgs = Schema.Struct.Type<typeof TooltipArgs>

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * `v-tooltip`, which `installTooltipDirective` registered: shows `text` above the element (or at
 * `placement`) while it is hovered or keyboard-focused, drawn by the App's `TooltipDirective`.
 * Makes the element focusable and labels it with the text when nothing inside does either.
 *
 * ```ts
 * // v-tooltip.bottom="label"
 * h.button.onMount(TooltipMount({ text: label, placement: 'bottom' }))
 * ```
 */
export const TooltipMount = Mount.make(
	'Tooltip',
	{ args: TooltipArgs },
	(el: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			let addedTabIndex = false
			let addedAriaLabel = false
			const sync = ({ text, delay, class: panelClass, placement = 'top' }: TooltipArgs) => {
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
					placement,
					getText: () => text,
					delay: delay !== undefined && Number.isFinite(delay) ? Math.max(0, delay) : undefined,
					panelClass,
				})
			}
			const release = () => {
				if (addedTabIndex) el.removeAttribute('tabindex')
				if (addedAriaLabel) el.removeAttribute('aria-label')
				addedTabIndex = false
				addedAriaLabel = false
			}

			yield* Effect.acquireRelease(
				Effect.sync(() => {
					sync(first)
					const listeners = new AbortController()
					const { signal } = listeners
					el.addEventListener('mouseenter', () => tooltipEnter(el), { signal })
					el.addEventListener('mouseleave', () => tooltipLeave(el), { signal })
					el.addEventListener('focusin', () => tooltipFocusIn(el), { signal })
					el.addEventListener(
						'focusout',
						(event) => {
							if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) {
								return
							}
							tooltipFocusOut(el)
						},
						{ signal },
					)
					return listeners
				}),
				(listeners) =>
					Effect.sync(() => {
						unbindTooltipSource(el)
						listeners.abort()
						release()
					}),
			)
			yield* Stream.runForEach(changes, (next) => Effect.sync(() => sync(next)))
			return Component.noop
		}),
)
