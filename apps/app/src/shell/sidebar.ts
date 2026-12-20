import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { FriendsList } from '../sharing/components/FriendsList.ts'
import { OnboardingSidebar } from '../account/components/Onboarding.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'

/**
 * The column on the window's right: the getting-started checklist, then the page's own sidebar
 * `content`, or with none, the App's default content. It scrolls when they are taller.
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
			h.div
				.class('relative flex min-h-0 shrink grow flex-col')
				.attr('data-overlayscrollbars-initialize', '')
				.onMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden', y: 'scroll' } } }))
				.children(
					OnboardingSidebar(h, {}),
					content ??
						(visible &&
							h.div
								.class('contents')
								.children(h.div.class('border-b border-divider p-4').children(FriendsList(h, {})))),
				),
		)
