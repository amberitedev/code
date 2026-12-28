import type { Html } from 'effect/ui/html'

import { TabFrame, type TabFrameOptions, type TabFrameTab } from './TabFrame.ts'

/**
 * Picks one of a few options in a compact row, such as a setting:
 * `SegmentedControl(h, { label: 'Theme', items, value: model.theme, onSelect: (theme) => ... })`.
 */
export const SegmentedControl = <M, V extends string>(
	h: Html.H<M>,
	{
		items,
		...options
	}: Omit<TabFrameOptions<M, V>, 'tabs' | 'size' | 'onHover'> & {
		readonly items: ReadonlyArray<TabFrameTab<V>>
	},
) => TabFrame(h, { ...options, tabs: items, size: 'sm' })
