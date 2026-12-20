import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { Checkbox } from './Checkbox.ts'

/**
 * A button that opens a list of checkboxes, with the box at the right of each label. The caller
 * owns `open` and the picks: `onToggle` asks to flip one, and `onOpenChange(false)` is the moment
 * to commit them. `trigger` is the button's content.
 */
export const MultiSelect = <M, V extends string, R = never>(
	h: Html.H<M>,
	{
		key,
		open,
		options,
		selected,
		minWidth = 220,
		trigger,
		onOpenChange,
		onToggle,
	}: {
		readonly key: string
		readonly open: boolean
		readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>
		readonly selected: ReadonlyArray<V>
		readonly minWidth?: number
		readonly trigger: View.Content<M, R>
		readonly onOpenChange: (open: boolean) => M
		readonly onToggle: (value: V) => M
	},
) =>
	Popover(h, {
		key,
		props: { open, side: 'bottom', align: 'start', sideOffset: 8, collisionPadding: 8 },
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Settled: () => undefined,
		},
		view: (popover) =>
			h.span.class('contents').children(
				popover
					.trigger({
						element: h.button
							.attr('type', 'button')
							.class('m-0 flex cursor-pointer items-center border-0 bg-transparent p-0'),
					})
					.children(trigger),
				popover.portal(h.div)?.children(
					popover.positioner(h.div.key('positioner').class('v-popper--theme-dropdown')).children(
						popover
							.popup(
								h.div
									.class('floating-menu v-popper__inner text-sm font-medium text-contrast')
									.style({ minWidth: `${minWidth}px` }),
							)
							.children(
								h.div.class('flex flex-col gap-0.5 p-1').children(
									options.map((option) =>
										h.div
											.key(option.value)
											.class(
												'flex items-center justify-between gap-4 rounded-md px-3 py-2 text-contrast',
											)
											.children(
												h.span.class('font-medium').children(option.label),
												Checkbox(h, {
													key: `box:${option.value}`,
													value: selected.includes(option.value),
													description: option.label,
													onInput: () => onToggle(option.value),
												}),
											),
									),
								),
							),
					),
				),
			),
	})
