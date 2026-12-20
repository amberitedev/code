import type { Html } from 'effect/ui/html'

/**
 * The popup of a hover tooltip on something that is not a button or link, where the kit's Tooltip
 * can't go (it needs a focusable trigger). Add it as the last child of an element that has `hoverTipClass`;
 * it shows after the pointer rests on that element. Not for elements that clip their children.
 */
export const HoverTip = <M>(h: Html.H<M>, text: string) =>
	h.span
		.key('hover-tip')
		.attr('role', 'tooltip')
		.class(
			'pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 -translate-x-1/2 whitespace-nowrap rounded-lg border border-solid border-surface-5 bg-surface-3 px-3 py-1.5 text-sm font-medium text-contrast opacity-0 card-shadow transition-opacity duration-100 group-hover/tip:opacity-100 group-hover/tip:delay-300',
		)
		.children(text)

/** The classes the element a `HoverTip` sits in needs. */
export const hoverTipClass = 'group/tip relative'
