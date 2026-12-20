import { LoadingBar } from '@amberite/ui/components/base/LoadingBar'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { IntoSidebar } from './sidebar.ts'

/** The bar across the top of the page area, run while `active`. */
export const PageLoadingBar = <M>(h: Html.H<M>, active: boolean) =>
	h.div
		.class('pointer-events-none fixed z-50 h-8 overflow-hidden rounded-tl-(--radius-xl)')
		.style({
			top: 'var(--top-bar-height)',
			left: 'var(--left-bar-width)',
			width: 'calc(100% - var(--left-bar-width) - var(--right-bar-width))',
		})
		// A load that ends within 300ms never shows it.
		.children(LoadingBar(h, { active, position: 'absolute', throttle: 300 }))

/**
 * A page's scrolling `main` area, an optional `background` behind it, and the page's own `sidebar`
 * content, which shows in the App's sidebar in place of friends. The bar across the page's top runs
 * while `loading`, or while a `ReadyTransition` in `main` waits.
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
		readonly sidebar?: View.Children<M, RS>
	},
) =>
	h.div.class('contents').children(
		h.main
			.class('app-viewport router-view loading-bar-host grow')
			.attr('data-overlayscrollbars-initialize', '')
			.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.children(
				PageLoadingBar(h, loading),
				background !== undefined &&
					h.div
						.class('absolute -z-10 h-full overflow-hidden rounded-tl-(--radius-xl)')
						.style({ width: 'calc(100% - var(--right-bar-width))' })
						.children(background),
				main,
			),
		sidebar !== undefined &&
			h.div.class('hidden').children(
				h.div
					.class('flex flex-col')
					.onMount(IntoSidebar())
					.children(...sidebar),
			),
	)
