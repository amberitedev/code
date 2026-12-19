/**
 * The tooltip text if `element` is cut off (showing an ellipsis), undefined otherwise. Call it
 * where the element is at hand, such as a tooltip Mount.
 */
export function truncatedTooltip(
	element: HTMLElement | null | undefined,
	tooltipText: string,
): string | undefined {
	if (!element) return undefined
	if (!tooltipText) return undefined

	if (element.scrollWidth > element.clientWidth) return tooltipText

	// Single-line labels can overflow vertically because of font metrics without being truncated.
	const wraps = getComputedStyle(element).whiteSpace !== 'nowrap'
	return wraps && element.scrollHeight > element.clientHeight ? tooltipText : undefined
}
