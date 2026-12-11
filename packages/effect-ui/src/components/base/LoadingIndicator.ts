import './LoadingIndicator.css'

import type { Html } from 'effect/ui/html'

const scoped = 'data-v-d5c75757'

/** "Loading" over three placeholder rows. */
export const LoadingIndicator = <M>(h: Html.H<M>) =>
	h.div
		.attr(scoped, '')
		.class('w-full flex items-center justify-center flex-col gap-2')
		.children(
			h.div.attr(scoped, '').class('title').children('Loading'),
			h.div.attr(scoped, '').class('placeholder'),
			h.div.attr(scoped, '').class('placeholder'),
			h.div.attr(scoped, '').class('placeholder'),
		)
