import type { Html } from 'effect/ui/html'

/** The dot between two server labels. */
export const Separator = <M>(h: Html.H<M>) =>
	h.div.class('h-1.5 w-1.5 bg-button-border rounded-full')
