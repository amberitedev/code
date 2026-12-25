import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Tabs as KitTabs } from 'effect/ui/kit'

import type { Icon } from '../../icons/Icon.ts'

export interface TabsTab {
	readonly value: string
	readonly label: string
	readonly icon?: Icon | undefined
}

/**
 * A row of tabs on the kit's `Tabs`, which owns their keys and focus:
 * `Tabs(h, { value: model.tab, tabs, onChange: (tab) => Message.PickedTab(...) })`.
 * `afterLabel` draws extra content after a tab's label, as the old `#after-label` slot did. The
 * owner draws the panel for `value`.
 */
export const Tabs = <M>(
	h: Html.H<M>,
	{
		key,
		value,
		tabs,
		wrap = false,
		color = 'brand',
		size = 'default',
		disabled = false,
		onChange,
		afterLabel,
	}: {
		readonly key?: string | undefined
		readonly value: string
		readonly tabs: ReadonlyArray<TabsTab>
		readonly wrap?: boolean
		readonly color?: 'brand' | 'gray'
		readonly size?: 'default' | 'large'
		readonly disabled?: boolean
		readonly onChange?: ((tab: TabsTab) => M) | undefined
		readonly afterLabel?: ((tab: TabsTab) => View.Content<M> | string) | undefined
	},
) =>
	tabs.length > 0 &&
	KitTabs(h, {
		...(key === undefined ? {} : { key }),
		props: { value, tabs: tabs.map((tab) => ({ value: tab.value, disabled })) },
		onEmit: {
			Selected: ({ value }) => {
				const tab = tabs.find((tab) => tab.value === value)
				return tab && onChange?.(tab)
			},
		},
		view: (kitTabs) =>
			kitTabs
				.list(
					kitTabs.root(
						h.div.class(
							'inline-flex w-fit items-center gap-1 border border-solid border-surface-5 shadow-xs',
							wrap ? 'h-auto max-w-full flex-wrap' : 'overflow-x-auto',
							size === 'large' ? 'rounded-[14px] p-[3px]' : 'rounded-xl p-0.5',
							!wrap && (size === 'large' ? 'h-[42px]' : 'h-[38px]'),
						),
					),
				)
				.children(
					tabs.map((tab) => {
						const selected = tab.value === value
						return kitTabs
							.tab({
								element: h.button
									.key(tab.value)
									.disabled(disabled)
									.class(
										'flex min-h-6 shrink-0 cursor-pointer items-center justify-center gap-2 border border-solid outline-hidden transition-all active:scale-[0.97] focus-visible:ring-4 focus-visible:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-50',
										wrap ? 'h-8' : 'h-full',
										size === 'large'
											? 'rounded-xl px-3 text-base font-semibold'
											: 'rounded-[10px] px-2.5 text-sm font-medium',
										selected
											? color === 'gray'
												? 'border-surface-5 bg-surface-4 text-contrast'
												: 'border-button-textSelected bg-button-bgSelected text-button-textSelected'
											: 'border-transparent bg-transparent hover:bg-surface-4',
										!selected && (size === 'large' ? 'text-contrast' : 'text-primary'),
									),
								value: tab.value,
							})
							.children(
								tab
									.icon?.(h)
									.class(
										'size-5 shrink-0',
										selected
											? color === 'gray'
												? 'text-contrast'
												: 'text-button-textSelected'
											: 'text-secondary',
									),
								tab.label && h.span.class('text-nowrap').children(tab.label),
								afterLabel?.(tab),
							)
					}),
				),
	})
