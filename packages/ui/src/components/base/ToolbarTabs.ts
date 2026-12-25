import type { Html } from 'effect/ui/html'

import { TabFrame, type TabFrameOptions } from './TabFrame.ts'

/**
 * The row above a list picking what it shows, such as its content type:
 * `ToolbarTabs(h, { label: 'Content type', tabs, value: model.type, onSelect: (type) => ... })`.
 */
export const ToolbarTabs = <M, V extends string>(
	h: Html.H<M>,
	options: Omit<TabFrameOptions<M, V>, 'size' | 'color'>,
) =>
	TabFrame(h, {
		...options,
		size: 'md',
		class: `shadow-[0_5px_8px_rgba(0,0,0,0.03),0_2px_4px_rgba(0,0,0,0.03)] [.light-mode_&]:shadow-none ${options.class ?? ''}`,
	})
