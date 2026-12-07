import './NormalPage.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Teleport } from '../../teleport.ts'

const scoped = 'data-v-dfb4f84f'

/**
 * A page column with a header, content and an optional sidebar. Where the shell has a sidebar of
 * its own (`hierarchicalSidebarAvailable`), the sidebar content shows there instead.
 */
export const NormalPage = <
	M,
	H extends View.Children<M> = [],
	C extends View.Children<M> = [],
	S extends View.Children<M> = [],
>(
	h: Html.H<M>,
	{
		sidebar,
		fullWidth = false,
		// PORT: packages/ui/src/providers/page-context.ts (`hierarchicalSidebarAvailable`, which
		// the App provides as true).
		hierarchicalSidebarAvailable = true,
		header,
		children,
		sidebarContent,
	}: {
		readonly sidebar?: 'right' | 'left' | undefined
		readonly fullWidth?: boolean
		readonly hierarchicalSidebarAvailable?: boolean
		readonly header?: H
		readonly children?: C
		readonly sidebarContent?: S
	},
) =>
	h.div
		.attr(scoped, '')
		.class(
			'ui-normal-page',
			sidebar === 'left' && !hierarchicalSidebarAvailable && 'ui-normal-page--sidebar-left',
			sidebar === 'right' && !hierarchicalSidebarAvailable && 'ui-normal-page--sidebar-right',
			fullWidth && 'ui-normal-page--full-width',
		)
		.children(
			h.div.attr(scoped, '').class('ui-normal-page__header').children(header),
			h.div.attr(scoped, '').class('ui-normal-page__content').children(children),
			sidebar !== undefined &&
				(hierarchicalSidebarAvailable
					? h.span
							.key('sidebar-teleport')
							.attr('hidden', '')
							.onMount(Teleport({ to: '#sidebar-teleport-target' }))
							.children(sidebarContent)
					: h.div
							.key('sidebar')
							.attr(scoped, '')
							.class('ui-normal-page__sidebar')
							.children(sidebarContent)),
		)
