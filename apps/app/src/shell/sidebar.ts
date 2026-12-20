import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { FriendsList } from '../sharing/components/FriendsList.ts'
import { OnboardingSidebar } from '../account/components/Onboarding.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'

/**
 * The column on the window's right: the page's own sidebar `content`, or with none, the App's
 * default content. It scrolls when the content is taller.
 */
export const Sidebar = <M, R = never>(
	h: Html.H<M>,
	{ visible, content }: { readonly visible: boolean; readonly content?: View.Content<M, R> },
) =>
	h.aside
		.class(
			"app-sidebar relative mt-px flex h-[calc(100vh-var(--top-bar-height))] w-[300px] shrink-0 flex-col overflow-visible border-0 border-l border-solid border-divider before:pointer-events-none before:absolute before:inset-y-0 before:-left-8 before:w-8 before:content-[''] before:shadow-[-15px_0_15px_-15px_rgba(0,0,0,0.1)_inset]",
		)
		.children(
			h.div.class('group/fade relative flex min-h-0 shrink grow flex-col').children(
				h.div
					.class('relative min-h-0 shrink grow')
					.attr('data-overlayscrollbars-initialize', '')
					.onMount(
						OverlayScrollbarsMount({
							fade: true,
							options: { overflow: { x: 'hidden', y: 'scroll' } },
						}),
					)
					.children(
						content ??
							(visible &&
								h.div
									.class('contents')
									.children(
										OnboardingSidebar(h, {}),
										h.div.class('border-b border-divider p-4').children(FriendsList(h, {})),
									)),
					),
				h.div
					.class(
						'sidebar-scroll-fade pointer-events-none absolute inset-x-0 top-0 z-10 h-8 rotate-180 opacity-0 transition-opacity duration-200 group-data-[fade-top]/fade:opacity-100',
					)
					.attr('aria-hidden', 'true'),
				h.div
					.class(
						'sidebar-scroll-fade pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 opacity-0 transition-opacity duration-200 group-data-[fade-bottom]/fade:opacity-100',
					)
					.attr('aria-hidden', 'true'),
			),
		)
