import type { Html } from 'effect/ui/html'

import { REPOSITORY_URL } from '../lib/releases.ts'

export const SiteFooter = <M>(h: Html.H<M>) =>
	h.footer
		.class('site-footer wrap label')
		.children(
			h.div(
				h.span('amberite'),
				h.span(
					h.a.attr('href', REPOSITORY_URL).children('Open source'),
					'. Built on Modrinth. Not an official Minecraft product.',
				),
			),
		)
