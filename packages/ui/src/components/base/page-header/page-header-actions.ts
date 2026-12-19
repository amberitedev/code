import type { Html } from 'effect/ui/html'

/** The row of buttons beside a page header: `PageHeaderActions(h).children(...)`. */
export const PageHeaderActions = <M>(h: Html.H<M>) =>
	h.div.class('flex flex-wrap items-center gap-2')
