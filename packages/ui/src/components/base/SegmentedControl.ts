import type { Html } from 'effect/ui/html'

import { TabFrame, type TabFrameOptions, type TabFrameTab } from './TabFrame.ts'

export interface SegmentedControlItem<V extends string = string> extends TabFrameTab<V> {
	/** Highlighted in grey, for a choice that means off or none. */
	readonly neutral?: boolean | undefined
}

/**
 * Picks one of a few options in a compact row, such as a setting:
 * `SegmentedControl(h, { label: 'Theme', items, value: model.theme, onSelect: (theme) => ... })`.
 */
export const SegmentedControl = <M, V extends string>(
	h: Html.H<M>,
	{
		items,
		...options
	}: Omit<TabFrameOptions<M, V>, 'tabs' | 'size' | 'color' | 'onHover'> & {
		readonly items: ReadonlyArray<SegmentedControlItem<V>>
	},
) =>
	TabFrame(h, {
		...options,
		tabs: items,
		size: 'sm',
		color:
			items.find((item) => item.value === options.value)?.neutral === true ? 'neutral' : 'brand',
	})
