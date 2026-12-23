import type { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'

export const NotFoundPage = <M>(h: Html.H<M>) => [
	h.h1('Nothing here.'),
	h.p
		.class('lead')
		.children(
			'That page does not exist. ',
			h.a.attr('href', AppRoute.Home.href()).children('Go to the start.'),
		),
]
