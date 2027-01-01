import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Mount } from 'effect/ui'

/**
 * Put on an element beside the page's content: once the setting `id` is there, as an account's rows
 * load first, scrolls to it, focuses it and lights it up for a moment.
 */
export const RevealSetting = Mount.make(
	'RevealSetting',
	{ args: { id: Schema.String } },
	(marker: HTMLElement, { id }) => {
		const page = marker.parentElement ?? marker
		return Effect.callback<HTMLElement>((resume) => {
			const find = () => page.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`)
			const observer = new MutationObserver(() => {
				const row = find()
				if (row !== null) resume(Effect.succeed(row))
			})
			observer.observe(page, { childList: true, subtree: true })
			const row = find()
			if (row !== null) resume(Effect.succeed(row))
			return Effect.sync(() => observer.disconnect())
		}).pipe(
			// A fold on its way open would move the row after the scroll.
			Effect.tap(() => Effect.promise(() => new Promise(requestAnimationFrame))),
			Effect.tap(() =>
				Effect.promise(() =>
					Promise.allSettled(
						page
							.getAnimations({ subtree: true })
							.filter((animation) => animation instanceof CSSTransition)
							.map(({ finished }) => finished),
					),
				),
			),
			Effect.tap((row) =>
				Effect.sync(() => {
					row.scrollIntoView({ behavior: 'instant', block: 'center' })
					row.tabIndex = -1
					row.focus({ preventScroll: true })
					row.animate([{ backgroundColor: 'var(--color-brand-highlight)' }, {}], {
						duration: 1500,
						easing: 'ease-in',
					})
				}),
			),
			Effect.as(Component.noop),
		)
	},
)
