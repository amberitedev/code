import type { Html } from 'effect/ui/html'

/**
 * A link that fits its target: an app path (`/...`) or a web URL is an `<a>`, `onClick` (the old
 * function `to`) is a bare `<button>`, and anything else is a `<span>`. Chain classes and children
 * onto the result.
 */
export const AutoLink = <M>(
	h: Html.H<M>,
	{
		to,
		onClick,
		linkClass = '',
	}: {
		readonly to?: string | undefined
		readonly onClick?: M | undefined
		readonly linkClass?: string
	},
) =>
	// PORT: RouterLink's `router-link-active` classes on an app path.
	to !== undefined && (to.startsWith('/') || to.startsWith('http'))
		? h.a.attr('href', to).class(linkClass)
		: onClick !== undefined
			? h.button
					.class('inline bg-transparent border-none p-0 m-0 cursor-pointer', linkClass)
					.on('click', onClick)
			: h.span
