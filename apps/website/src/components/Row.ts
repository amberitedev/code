import type { Html } from 'effect/ui/html'

/** One line of a receipt: what it is on the left, what it costs on the right. */
export const Row = <M>(h: Html.H<M>, left: string, right: string) =>
	h.div.class('r').children(h.span(left), h.span(right))

/** The first line of a block on a receipt. */
export const Heading = <M>(h: Html.H<M>, left: string, right: string) =>
	h.div.class('r').children(h.b(left), h.span(right))
