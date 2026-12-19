import './NormalPage.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/**
 * A page column with a header, content and an optional sidebar column of its own. In the App,
 * whose window has a sidebar, a page gives its sidebar to the App's `PageLayout` instead.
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
		header,
		children,
		sidebarContent,
	}: {
		readonly sidebar?: 'right' | 'left' | undefined
		readonly fullWidth?: boolean
		readonly header?: H
		readonly children?: C
		readonly sidebarContent?: S
	},
) =>
	h.div
		.class(
			'ui-normal-page',
			sidebar === 'left' && 'ui-normal-page--sidebar-left',
			sidebar === 'right' && 'ui-normal-page--sidebar-right',
			fullWidth && 'ui-normal-page--full-width',
		)
		.children(
			h.div.class('ui-normal-page__header').children(header),
			h.div.class('ui-normal-page__content').children(children),
			sidebar !== undefined &&
				h.div.key('sidebar').class('ui-normal-page__sidebar').children(sidebarContent),
		)
