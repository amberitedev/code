import * as Effect from 'effect/Effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { OnboardingSidebar } from '../account/components/Onboarding.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { FriendsList } from '../sharing/components/FriendsList.ts'
import { PENDING_PAGE } from './page-hold.ts'

const SLOT_ID = 'sidebar-teleport-target'

/**
 * Moves its element into the sidebar's slot while it is mounted, as the old App's
 * `<Teleport to="#sidebar-teleport-target">` did. The renderer still owns the element and patches
 * it where it sits. A page waiting to show sends its content once it shows. Mounts run in the
 * commit's task, so no frame paints between the commit and the move.
 */
export const IntoSidebar = Mount.make('IntoSidebar', {}, (element: HTMLElement) =>
	Effect.suspend(() => {
		const home = element.parentNode
		const send = () => document.getElementById(SLOT_ID)?.append(element)
		const pending = element.closest(`[${PENDING_PAGE}]`)
		const shown =
			pending === null
				? undefined
				: new MutationObserver(() => {
						if (pending.hasAttribute(PENDING_PAGE)) return
						shown?.disconnect()
						send()
					})
		if (pending === null) send()
		else shown?.observe(pending, { attributeFilter: [PENDING_PAGE] })
		return Effect.never.pipe(
			Effect.ensuring(
				Effect.sync(() => {
					shown?.disconnect()
					home?.appendChild(element)
				}),
			),
			Effect.as(Component.noop),
		)
	}),
)

/**
 * The column on the window's right, mounted once for the whole App so it never flashes between
 * pages: the Getting started checklist, then the page's own content when it sends some with
 * `IntoSidebar`, or else "Playing as" and friends. The `sidebar-default-content` parts hide while
 * the slot holds a page's content. It scrolls when the content is taller.
 */
export const Sidebar = <M>(h: Html.H<M>) =>
	h.aside
		.class(
			"app-sidebar relative mt-px flex h-[calc(100vh-var(--top-bar-height))] w-[300px] shrink-0 flex-col overflow-visible border-0 border-l border-solid border-divider [grid-area:1/2] before:pointer-events-none before:absolute before:inset-y-0 before:-left-8 before:w-8 before:content-[''] before:shadow-[-15px_0_15px_-15px_rgba(0,0,0,0.1)_inset]",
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
						OnboardingSidebar(h, {}),
						h.div.attr('id', SLOT_ID).class('sidebar-teleport-content flex flex-col empty:hidden'),
						h.div
							.class('sidebar-default-content border-0 border-b border-solid border-divider p-4')
							.children(FriendsList(h, {})),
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
