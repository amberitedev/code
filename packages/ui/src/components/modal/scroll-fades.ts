import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'

/**
 * The old `useScrollIndicator`: sets `data-fade-top` and `data-fade-bottom` on the scroller's
 * parent while content is hidden past that edge, for fades the parent's `group` styles show.
 * `selected` names the `aria-current` or `aria-selected` entry to keep in view as it changes, and
 * `page` what the scroller shows, which starts at its top when that changes.
 */
export const ScrollFadesMount = Mount.make(
	'ScrollFades',
	{ args: { selected: Schema.optional(Schema.String), page: Schema.optional(Schema.String) } },
	(element: HTMLElement, args, changes) =>
		Effect.gen(function* () {
			const parent = element.parentElement
			let frame = 0
			const check = () => {
				cancelAnimationFrame(frame)
				frame = requestAnimationFrame(() => {
					const { scrollTop, scrollHeight, clientHeight } = element
					const scrollable = scrollHeight > clientHeight + 1
					parent?.toggleAttribute('data-fade-top', scrollable && scrollTop > 1)
					parent?.toggleAttribute(
						'data-fade-bottom',
						scrollable && scrollTop < scrollHeight - clientHeight - 1,
					)
				})
			}
			const reveal = () =>
				requestAnimationFrame(() => {
					element
						.querySelector('[aria-current], [aria-selected="true"]')
						?.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' })
					check()
				})
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					const resize = new ResizeObserver(check)
					const mutation = new MutationObserver(check)
					resize.observe(element)
					mutation.observe(element, { childList: true, subtree: true, characterData: true })
					element.addEventListener('scroll', check, { passive: true })
					window.addEventListener('resize', check, { passive: true })
					check()
					if (args.selected !== undefined) reveal()
					return () => {
						resize.disconnect()
						mutation.disconnect()
						element.removeEventListener('scroll', check)
						window.removeEventListener('resize', check)
						cancelAnimationFrame(frame)
					}
				}),
				(release) => Effect.sync(release),
			)
			let { selected, page } = args
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					if (next.selected !== selected && next.selected !== undefined) reveal()
					if (next.page !== page) element.scrollTop = 0
					selected = next.selected
					page = next.page
				}),
			)
			return Component.noop
		}),
)
