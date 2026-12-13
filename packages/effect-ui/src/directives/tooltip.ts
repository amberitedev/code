import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

import { followTooltipEvents, Tooltips, TooltipSide } from '../providers/tooltip.ts'
import { truncatedTooltip } from '../utils/truncate.ts'

const TooltipArgs = {
	/** Nothing (null, undefined or '') shows no tooltip. */
	text: Schema.optional(Schema.NullOr(Schema.String)),
	delay: Schema.optional(Schema.Number),
	class: Schema.optional(Schema.String),
	placement: Schema.optional(TooltipSide),
	/** When true, only binds the tooltip if the element's text is visually truncated. */
	truncated: Schema.optional(Schema.Boolean),
}
type TooltipArgs = Schema.Struct.Type<typeof TooltipArgs>

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * `v-tooltip`: shows `text` above the element (or at `placement`) while it is hovered or
 * keyboard-focused, drawn by the App's `TooltipDirective`. Makes the element focusable and labels
 * it with the text when nothing inside does either.
 */
export const TooltipMount = Mount.make(
	'Tooltip',
	{ args: TooltipArgs },
	(el: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			const tooltips = yield* Tooltips
			let addedTabIndex = false
			let addedAriaLabel = false
			const release = () => {
				if (addedTabIndex) el.removeAttribute('tabindex')
				if (addedAriaLabel) el.removeAttribute('aria-label')
				addedTabIndex = false
				addedAriaLabel = false
			}
			const sync = ({
				text,
				delay,
				class: panelClass,
				placement = 'top',
				truncated = false,
			}: TooltipArgs) =>
				Effect.suspend(() => {
					const resolvedText = text && truncated ? truncatedTooltip(el, text) : text
					if (!resolvedText) {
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
						el.setAttribute('aria-label', resolvedText)
					} else if (
						!el.hasAttribute('aria-label') &&
						!el.hasAttribute('aria-labelledby') &&
						!el.querySelector('[aria-label], [aria-labelledby]')
					) {
						el.setAttribute('aria-label', resolvedText)
						addedAriaLabel = true
					}
					return tooltips.bind(el, {
						placement,
						getText: () => (truncated ? (truncatedTooltip(el, text ?? '') ?? null) : resolvedText),
						delay: delay !== undefined && Number.isFinite(delay) ? Math.max(0, delay) : undefined,
						panelClass,
					})
				})

			yield* Effect.addFinalizer(() => Effect.andThen(tooltips.unbind(el), Effect.sync(release)))
			yield* sync(first)
			yield* followTooltipEvents(el)
			yield* Stream.runForEach(changes, sync)
			return Component.noop
		}),
)
