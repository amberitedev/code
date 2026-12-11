import './ProjectCardList.css'

import type { Html } from 'effect/ui/html'

/** The list project cards sit in: `ProjectCardList(h, { layout: 'grid' }).children(...cards)`. */
export const ProjectCardList = <M>(
	h: Html.H<M>,
	{ layout = 'list' }: { readonly layout?: 'list' | 'grid' | 'gallery' } = {},
) =>
	h.div
		.attr('data-v-9c8ea305', '')
		.class(
			'gap-3',
			layout === 'list' && 'flex flex-col',
			(layout === 'grid' || layout === 'gallery') && 'grid grid-project-list',
		)
		.attr('role', 'list')
