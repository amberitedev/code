import type { Html } from 'effect/ui/html'

/**
 * A flat placeholder for one piece of content that has not loaded yet. Size it with classes, and
 * lay several out in the shape of the real row or card. Static on purpose: no shimmer or pulse.
 */
export const GhostBlock = <M>(h: Html.H<M>) =>
	h.div.class('rounded-md bg-surface-4').attr('aria-hidden', 'true')
