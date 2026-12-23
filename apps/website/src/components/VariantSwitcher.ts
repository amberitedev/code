import type { Html } from 'effect/ui/html'

import { variants } from '../landings/index.ts'
import { AppRoute } from '../routes.ts'

/** Design-time only: moves between the landing page variants while one is being picked. */
export const VariantSwitcher = <M>(h: Html.H<M>, current: string) =>
	h.nav
		.class('variants')
		.attr('aria-label', 'Landing page variants')
		.children(
			h.span('Landing'),
			variants.map(({ id, name }) =>
				h.a
					.key(id)
					.attr('href', AppRoute.Variant.href({ params: { variant: id } }))
					.attr('title', name)
					.attr('aria-current', id === current ? 'page' : undefined)
					.children(id),
			),
		)
