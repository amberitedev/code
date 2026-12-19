import type { Html } from 'effect/ui/html'

/** A small dot between inline items. */
export const BulletDivider = <M>(h: Html.H<M>) =>
	h.div.class(
		'min-w-1.5 min-h-1.5 max-h-1.5 max-w-1.5 mx-0.5 rounded-full bg-surface-5 inline-block my-auto align-middle',
	)
