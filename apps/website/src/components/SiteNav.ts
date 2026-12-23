import type { Html } from 'effect/ui/html'

import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

export const SiteNav = <M>(h: Html.H<M>, route: AppRoute) => {
	const link = (href: string, text: string, current: boolean) =>
		h.a
			.key(text)
			.attr('href', href)
			.attr('aria-current', current ? 'page' : undefined)
			.children(text)
	return h.header
		.class('site-nav')
		.children(
			h.div
				.class('wrap')
				.children(
					h.a.class('word').attr('href', AppRoute.Home.href()).children('amberite'),
					h.nav
						.class('label')
						.children(
							link(AppRoute.App.href(), 'App', route._tag === 'App'),
							link(AppRoute.Core.href(), 'Core', route._tag === 'Core'),
							link(REPOSITORY_URL, 'Source', false),
						),
				),
		)
}
