import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/** One audit log line: `BaseEvent(h, { children: [actor, ' joined ', world] })`. */
export const BaseEvent = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{ children }: { readonly children?: C } = {},
) =>
	h.div
		.class('min-w-0 text-primary')
		.children(
			h.span
				.class(
					'inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1 whitespace-normal align-middle leading-7 @[800px]:flex-nowrap @[800px]:whitespace-nowrap',
				)
				.children(children),
		)
