import type { Html } from 'effect/ui/html'

import { LoadingIndicator } from './LoadingIndicator.ts'

/**
 * What a list shows in its place while it loads, or the `empty` message when it has nothing, as
 * the old lists in dialogs drew it: `ListStatus(h, { loading: true })`.
 */
export const ListStatus = <M>(
	h: Html.H<M>,
	{ loading = false, empty }: { readonly loading?: boolean; readonly empty?: string | undefined },
) =>
	h.div
		.class('flex items-center justify-center py-12', !loading && 'text-secondary')
		.children(loading ? LoadingIndicator(h) : empty)
