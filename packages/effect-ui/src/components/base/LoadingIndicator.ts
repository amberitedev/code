import './LoadingIndicator.css'

import type { Html } from 'effect/ui/html'

/** "Loading" over three placeholder rows. */
export const LoadingIndicator = <M>(h: Html.H<M>) =>
	h.div
		.class('w-full flex items-center justify-center flex-col gap-2')
		.children(
			h.div.class('loading-indicator-title').children('Loading'),
			h.div.class('loading-indicator-placeholder'),
			h.div.class('loading-indicator-placeholder'),
			h.div.class('loading-indicator-placeholder'),
		)
