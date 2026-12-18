import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { Sidebar } from './sidebar.ts'

/**
 * A page's place in the window: its scrolling `main` area, an optional `background` behind it
 * (such as a project's gradient), and the sidebar column, showing the page's `sidebar` or the
 * App's default. Every page draws itself through this, so all of it stays in the page's own tree.
 */
export const PageLayout = <M, R = never>(
	h: Html.H<M>,
	{
		main,
		background,
		sidebar,
	}: {
		readonly main: View.Content<M, R>
		readonly background?: View.Content<M, R>
		readonly sidebar?: View.Content<M, R>
	},
) =>
	h.div.class('contents').children(
		h.main
			.class('app-viewport router-view grow')
			.attr('data-overlayscrollbars-initialize', '')
			.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.children(
				// PORT: the route loading bar.
				background !== undefined &&
					h.div
						.class('absolute -z-10 h-full overflow-hidden rounded-tl-(--radius-xl)')
						.style({ width: 'calc(100% - var(--right-bar-width))' })
						.children(background),
				main,
			),
		Sidebar(h, { visible: true, ...(sidebar === undefined ? {} : { content: sidebar }) }),
	)
