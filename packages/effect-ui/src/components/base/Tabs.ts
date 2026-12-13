import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

export type TabsValue = string | number

export interface TabsTab {
	readonly value: TabsValue
	readonly label: string
	readonly icon?: Icon | undefined
}

// Arrow keys, Home and End pick a tab and move focus to it on the next frame, as a tablist does.
const TabKeys = Mount.makeStream(
	'TabKeys',
	{ args: { disabled: Schema.Boolean } },
	(root: HTMLElement, first, changes) =>
		Stream.callback<number>((queue) =>
			Effect.gen(function* () {
				let disabled = first.disabled
				const onKeydown = (event: KeyboardEvent) => {
					const tabs = Array.from(root.querySelectorAll<HTMLElement>(':scope > [role="tab"]'))
					const index = tabs.findIndex(
						(tab) => event.target instanceof Node && tab.contains(event.target),
					)
					if (disabled || index === -1) return
					const last = tabs.length - 1
					const next =
						event.key === 'ArrowRight'
							? index === last
								? 0
								: index + 1
							: event.key === 'ArrowLeft'
								? index === 0
									? last
									: index - 1
								: event.key === 'Home'
									? 0
									: event.key === 'End'
										? last
										: undefined
					if (next === undefined) return
					event.preventDefault()
					Queue.offerUnsafe(queue, next)
					requestAnimationFrame(() => tabs[next]?.focus())
				}
				yield* Effect.acquireRelease(
					Effect.sync(() => root.addEventListener('keydown', onKeydown)),
					() => Effect.sync(() => root.removeEventListener('keydown', onKeydown)),
				)
				yield* Effect.forkScoped(
					Stream.runForEach(changes, (next) => Effect.sync(() => (disabled = next.disabled))),
				)
			}),
		),
)

/**
 * A row of tabs: `Tabs(h, { value: model.tab, tabs, onChange: (tab) => Message.PickedTab(...) })`.
 * `afterLabel` draws extra content after a tab's label, as the old `#after-label` slot did.
 */
export const Tabs = <M>(
	h: Html.H<M>,
	{
		value,
		tabs,
		wrap = false,
		color = 'brand',
		size = 'default',
		disabled = false,
		onChange,
		afterLabel,
	}: {
		readonly value: TabsValue
		readonly tabs: ReadonlyArray<TabsTab>
		readonly wrap?: boolean
		readonly color?: 'brand' | 'gray'
		readonly size?: 'default' | 'large'
		readonly disabled?: boolean
		readonly onChange?: ((tab: TabsTab) => M) | undefined
		readonly afterLabel?: ((tab: TabsTab) => View.Content<M> | string) | undefined
	},
) => {
	if (tabs.length === 0) return undefined
	const hasSelectedTab = tabs.some((tab) => tab.value === value)
	const root = h.div
		.class(
			'inline-flex w-fit items-center gap-1 border border-solid border-surface-5 shadow-xs',
			wrap ? 'h-auto max-w-full flex-wrap' : 'overflow-x-auto',
			size === 'large' ? 'rounded-lg p-[3px]' : 'rounded-xl p-0.5',
			!wrap && (size === 'large' ? 'h-[42px]' : 'h-[38px]'),
		)
		.attr('role', 'tablist')
		.children(
			tabs.map((tab, index) => {
				const selected = tab.value === value
				const button = h.button
					.key(String(tab.value))
					.attrs({
						type: 'button',
						role: 'tab',
						'aria-selected': selected ? 'true' : 'false',
						tabindex: selected || (!hasSelectedTab && index === 0) ? '0' : '-1',
					})
					.disabled(disabled)
					.class(
						'flex min-h-6 shrink-0 cursor-pointer items-center justify-center gap-2 border border-solid outline-hidden transition-all active:scale-[0.97] focus-visible:ring-4 focus-visible:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-50',
						wrap ? 'h-8' : 'h-full',
						size === 'large'
							? 'rounded-xl px-3 text-base font-semibold'
							: 'rounded-md px-2.5 text-sm font-medium',
						selected
							? color === 'gray'
								? 'border-surface-5 bg-surface-4 text-contrast'
								: 'border-transparent bg-button-bgSelected text-button-textSelected'
							: 'border-transparent bg-transparent hover:bg-surface-4',
						!selected && (size === 'large' ? 'text-contrast' : 'text-primary'),
					)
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
				return onChange && !disabled ? button.on('click', onChange(tab)) : button
			}),
		)
	return onChange
		? root.onMount(
				TabKeys({ disabled }).pipe(
					Mount.map((index) => {
						const tab = tabs[index]
						return tab ? onChange(tab) : Component.noop
					}),
				),
			)
		: root
}
