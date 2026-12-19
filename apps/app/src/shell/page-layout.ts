import { LoadingBar } from '@amberite/ui/components/base/LoadingBar'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { Sidebar } from './sidebar.ts'

/**
 * A page's place in the window: its scrolling `main` area, an optional `background` behind it
 * (such as a project's gradient), and the sidebar column, showing the page's `sidebar` or the
 * App's default. Every page draws itself through this, so all of it stays in the page's own tree.
 * `loading` runs the bar across the page's top while what the page shows first is on its way.
 */
export const PageLayout = <M, R = never, RS = never>(
	h: Html.H<M>,
	{
		main,
		background,
		sidebar,
		loading = false,
	}: {
		readonly main: View.Content<M, R>
		readonly loading?: boolean
		readonly background?: View.Content<M, R>
		readonly sidebar?: View.Content<M, RS>
	},
) =>
	h.div.class('contents').children(
		h.main
			.class('app-viewport router-view grow')
			.attr('data-overlayscrollbars-initialize', '')
			.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.children(
				h.div
					.class('pointer-events-none fixed z-50 h-8 overflow-hidden rounded-tl-(--radius-xl)')
					.style({
						top: 'var(--top-bar-height)',
						left: 'var(--left-bar-width)',
						width: 'calc(100% - var(--left-bar-width) - var(--right-bar-width))',
					})
					// A load that ends within 300ms never shows it.
					.children(LoadingBar(h, { active: loading, position: 'absolute', throttle: 300 })),
				background !== undefined &&
					h.div
						.class('absolute -z-10 h-full overflow-hidden rounded-tl-(--radius-xl)')
						.style({ width: 'calc(100% - var(--right-bar-width))' })
						.children(background),
				main,
			),
		Sidebar(h, { visible: true, ...(sidebar === undefined ? {} : { content: sidebar }) }),
	)
