import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { Sidebar } from './sidebar.ts'

/**
 * A page's place in the window: its scrolling `main` area and the sidebar column, showing the
 * page's `sidebar` or the App's default. Every page draws itself through this, so its sidebar
 * stays in its own tree.
 */
export const PageLayout = <M, R>(
	h: Html.H<M>,
	{ main, sidebar }: { readonly main: View.Content<M, R>; readonly sidebar?: View.Content<M, R> },
) =>
	h.div.class('contents').children(
		h.main
			.class('app-viewport router-view grow')
			.attr('data-overlayscrollbars-initialize', '')
			.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.children(
				// PORT: the route loading bar.
				h.div
					.id('background-teleport-target')
					.class('absolute -z-10 h-full overflow-hidden rounded-tl-(--radius-xl)')
					.style({ width: 'calc(100% - var(--right-bar-width))' }),
				main,
			),
		Sidebar(h, { visible: true, ...(sidebar === undefined ? {} : { content: sidebar }) }),
	)
