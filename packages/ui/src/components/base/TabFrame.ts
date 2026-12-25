import './TabFrame.css'

import type { Html } from 'effect/ui/html'
import { Tabs } from 'effect/ui/kit'

import { Tooltip } from '../floating/Tooltip.ts'

export type TabFrameSize = 'sm' | 'md'

export interface TabFrameTab<V extends string = string> {
	readonly value: V
	readonly label: string
	readonly disabled?: boolean | undefined
	/** Shown on hover, such as why the tab is disabled. */
	readonly tooltip?: string | undefined
	/** A link to follow as well as reporting the pick. */
	readonly href?: string | undefined
}

export interface TabFrameOptions<M, V extends string> {
	/** The label unless set. Rows in the same component must differ. */
	readonly key?: string | undefined
	readonly tabs: ReadonlyArray<TabFrameTab<V>>
	/** The active tab. One that isn't in `tabs`, or null, shows no highlight. */
	readonly value: V | null
	/** Names the row for a screen reader. */
	readonly label: string
	readonly size?: TabFrameSize
	readonly color?: 'brand' | 'neutral'
	/** `equal` gives every tab the widest one's width, `full` also fills the parent. */
	readonly layout?: 'fit' | 'equal' | 'full'
	readonly disabled?: boolean
	readonly class?: string | undefined
	readonly onSelect?: ((value: V) => M) | undefined
	/** A tab was hovered or focused, for prefetching. */
	readonly onHover?: ((value: V) => M) | undefined
}

const frameSize = {
	sm: 'h-9 gap-0.5 rounded-xl p-px',
	md: 'gap-1 rounded-[14px] p-[3px]',
}

const tabSize = {
	sm: 'h-8 rounded-[10px] px-3 text-sm font-medium',
	md: 'h-[34px] rounded-[10px] px-3 text-base font-semibold',
}

const layouts = {
	fit: 'inline-flex w-fit max-w-full',
	equal: 'inline-grid w-fit max-w-full auto-cols-fr grid-flow-col',
	full: 'grid w-full auto-cols-fr grid-flow-col',
}

/** The frame's look, for a row of choices that isn't the kit's `Tabs`. */
export const tabFrameClass = (size: TabFrameSize, layout: keyof typeof layouts = 'fit') =>
	`tab-frame relative min-w-0 items-center overflow-x-auto border border-solid border-surface-5 ${frameSize[size]} ${layouts[layout]}`

/** One choice in a frame. Mark an unpicked one with `data-idle` for its hover. */
export const tabFrameTabClass = (size: TabFrameSize, active: boolean, color = 'brand') =>
	[
		'tab-frame-tab no-click-animation relative z-[1] flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap border border-solid border-transparent bg-transparent leading-5 no-underline outline-hidden focus-visible:ring-4 focus-visible:ring-brand-shadow aria-disabled:cursor-not-allowed',
		tabSize[size],
		active
			? color === 'neutral'
				? 'text-contrast'
				: 'text-brand'
			: size === 'sm'
				? 'text-contrast'
				: 'text-primary',
	].join(' ')

/** The highlight, placed by `--active-tab-left` and `--active-tab-right`. */
export const tabFrameSliderClass = (size: TabFrameSize) =>
	`tab-frame-slider pointer-events-none absolute rounded-[10px] border border-solid ${size === 'sm' ? 'inset-y-px' : 'inset-y-[3px]'}`

/**
 * A row of choices with a highlight that slides to the picked one, on the kit's `Tabs`. Draw it as
 * a `SegmentedControl` (a setting) or `ToolbarTabs` (what a list shows).
 */
export const TabFrame = <M, V extends string>(
	h: Html.H<M>,
	{
		tabs,
		value,
		label,
		key = label,
		size = 'md',
		color = 'brand',
		layout = 'fit',
		disabled = false,
		class: className,
		onSelect,
		onHover,
	}: TabFrameOptions<M, V>,
) => {
	const active = tabs.some((tab) => tab.value === value) ? value : null
	return Tabs(h, {
		key,
		props: {
			value: active,
			tabs: tabs.map((tab) => ({ value: tab.value, disabled: disabled || tab.disabled === true })),
		},
		onEmit: {
			Selected: ({ value }) => {
				const picked = tabs.find((tab) => tab.value === value)
				return picked && onSelect?.(picked.value)
			},
		},
		view: (kit) =>
			kit
				.list(
					kit.root(
						h.div
							.class(tabFrameClass(size, layout), disabled && 'opacity-50', className)
							.attrs({ 'aria-label': label, 'data-color': color }),
					),
				)
				.children(
					kit.indicator(h.div.class(tabFrameSliderClass(size)).attr('aria-hidden', 'true')),
					...tabs.map((tab) => {
						const picked = tab.value === active
						const look = [
							tabFrameTabClass(size, picked, color),
							!disabled && tab.disabled === true && 'opacity-50',
						]
						const idle = picked ? undefined : ''
						const part =
							tab.href === undefined
								? kit.tab({
										element: h.button
											.key(tab.value)
											.class(...look)
											.attr('data-idle', idle),
										value: tab.value,
									})
								: kit.tab({
										element: h.a
											.key(tab.value)
											.class(...look)
											.attrs({ 'data-idle': idle, href: tab.href, draggable: 'false' }),
										value: tab.value,
									})
						const hovered =
							onHover === undefined
								? part
								: part.on('pointerenter', onHover(tab.value)).on('focus', onHover(tab.value))
						const content = hovered.children(tab.label)
						return tab.tooltip === undefined
							? content
							: Tooltip(h, { key: `${tab.value}:tooltip`, text: tab.tooltip, trigger: content })
					}),
				),
	})
}
