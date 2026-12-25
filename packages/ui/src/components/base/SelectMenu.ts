import '../floating/ActionMenu.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronsUpDownIcon from '@modrinth/assets/icons/chevrons-up-down.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Menu, MenuItem } from 'effect/ui/kit'

import { AnimateWidth } from '../../composables/animated-size.ts'
import type { Icon } from '../../icons/Icon.ts'
import {
	menuItemClass,
	menuPopupClass,
	menuPositionerClass,
	menuScrollClass,
} from '../floating/ActionMenu.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { Button } from './buttons/Button.ts'
import { tabFrameClass, tabFrameSliderClass, tabFrameTabClass } from './TabFrame.ts'

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	Picked: { value: Schema.String },
	Highlighted: { value: Schema.NullOr(Schema.String) },
})

const OwnedMenuEvents = UiSchema.TaggedEnum({
	Picked: { value: Schema.String },
	Hovered: { value: Schema.String },
})

/** The kit's Menu, keeping its own `open`, so a page adds a menu without a Model field for it. */
const OwnedMenu = Html.component({
	name: 'SelectMenu',
	props: Schema.Struct({ items: Schema.Array(MenuItem) }),
	model: Schema.Struct({ open: Schema.Boolean }),
	message: Message,
	events: OwnedMenuEvents,
	restore: false,
}).make({
	init: () => ({ open: false }),
	update: {
		RequestedOpen: ($) => $.evolve({ open: true }),
		RequestedClose: ($) => $.evolve({ open: false }),
		Picked: ($, { value }) => $.emit(OwnedMenuEvents.Picked({ value })),
		Highlighted: ($, { value }) =>
			value === null ? $.model : $.emit(OwnedMenuEvents.Hovered({ value })),
	},
	parts: (p, model) =>
		p.child(Menu, {
			props: {
				open: model.open,
				items: p.props.items,
				side: 'bottom',
				align: 'end',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.RequestedOpen(),
				RequestedClose: () => Message.RequestedClose(),
				Picked: ({ value }) => Message.Picked({ value }),
				Highlighted: ({ value }) => Message.Highlighted({ value }),
				RequestedQuery: () => undefined,
				Settled: () => undefined,
			},
			parts: (menu) => menu,
		}),
})

export interface SelectMenuOption<V extends string = string> {
	readonly value: V
	readonly label: string
}

export interface SelectMenuOptions<M, V extends string> {
	readonly key: string
	/** Names the button and the menu for a screen reader, such as "Sort: Name, A-Z". */
	readonly label: string
	readonly icon: Icon
	/** Shown while the button is hovered. */
	readonly tooltip?: string | undefined
	readonly options: ReadonlyArray<SelectMenuOption<V>>
	readonly value: V
	readonly onSelect: (value: V) => M
	/** An option was hovered or reached with the keys, for prefetching. */
	readonly onHover?: ((value: V) => M) | undefined
	/** Picking an option leaves the menu open. */
	readonly remainOpen?: boolean
}

/** Two choices under the options, drawn as a sliding toggle, such as a sort's direction. */
export interface SelectMenuToggle<M, T extends string> {
	readonly label: string
	readonly choices: readonly [SelectMenuToggleChoice<T>, SelectMenuToggleChoice<T>]
	readonly value: T
	readonly onSelect: (value: T) => M
	readonly onHover?: ((value: T) => M) | undefined
}

export interface SelectMenuToggleChoice<T extends string> extends SelectMenuOption<T> {
	/** Labels this choice can turn into, which keep room so the menu's width stays put. */
	readonly otherLabels?: ReadonlyArray<string>
}

const OPTION = 'option:'
const TOGGLE = 'toggle:'

/**
 * A button showing the picked option, opening a menu with a check beside it on the right:
 * `SelectMenu(h, { key: 'view', label: 'View', icon, options, value, onSelect })`.
 */
export const SelectMenu = <M, V extends string, T extends string = never>(
	h: Html.H<M>,
	{
		key,
		label,
		icon,
		tooltip,
		options,
		value,
		onSelect,
		onHover,
		remainOpen = false,
		toggle,
	}: SelectMenuOptions<M, V> & { readonly toggle?: SelectMenuToggle<M, T> | undefined },
) => {
	const report = (
		id: string,
		option: ((value: V) => M) | undefined,
		choice: ((value: T) => M) | undefined,
	) => {
		const picked = options.find((each) => OPTION + each.value === id)
		if (picked !== undefined) return option?.(picked.value)
		const chosen = toggle?.choices.find((each) => TOGGLE + each.value === id)
		return chosen && choice?.(chosen.value)
	}
	return OwnedMenu(h, {
		key,
		props: {
			items: [
				...options.map((option) => ({
					value: OPTION + option.value,
					label: option.label,
					checked: option.value === value,
				})),
				...(toggle?.choices ?? []).map((choice) => ({
					value: TOGGLE + choice.value,
					label: choice.label,
					checked: choice.value === toggle?.value,
				})),
			],
		},
		onEmit: {
			Picked: ({ value }) => report(value, onSelect, toggle?.onSelect),
			Hovered: ({ value }) => report(value, onHover, toggle?.onHover),
		},
		view: (menu) =>
			h.span.class('contents').children(
				Tooltip(h, {
					text: tooltip,
					trigger: menu
						.trigger({
							element: Button(h, { size: 'lg' })
								.attr('aria-label', label)
								.class('overflow-hidden')
								.onMount(AnimateWidth({})),
						})
						.children(
							icon(h).attr('aria-hidden', 'true'),
							options.find((option) => option.value === value)?.label ?? '',
							ChevronsUpDownIcon(h).attr('aria-hidden', 'true'),
						),
				}),
				menu.mounted &&
					menu.positioner(h.div.class(menuPositionerClass)).children(
						menu
							.popup(h.div.class(menuPopupClass))
							.attr('aria-label', label)
							.children(
								menu.arrow(h.div.class('action-menu-arrow')),
								h.div.class(menuScrollClass).children(
									menu.radioGroup(h.div.class('flex flex-col')).children(
										...options.map((option) =>
											menu
												.radioItem({
													element: h.div.key(option.value),
													value: OPTION + option.value,
													closeOnClick: !remainOpen,
												})
												.class(
													menuItemClass,
													option.value === value
														? 'text-contrast'
														: 'text-primary hover:text-contrast data-[highlighted]:text-contrast',
												)
												.children(
													option.label,
													h.span
														.class('ml-auto box-content flex size-5 shrink-0 pl-2 text-brand')
														.children(
															option.value === value &&
																CheckIcon(h).class('size-5').attr('aria-hidden', 'true'),
														),
												),
										),
									),
									toggle !== undefined && [
										menu.separator(h.div.key('separator').class('mb-2 mt-1 h-px bg-surface-5')),
										menu
											.radioGroup(
												h.div
													.key('toggle')
													.class(tabFrameClass('md', 'full'))
													.attrs({ 'aria-label': toggle.label }),
											)
											.children(
												h.div
													.class(tabFrameSliderClass('md'))
													.attrs({
														'aria-hidden': 'true',
														'data-activation-direction':
															toggle.choices[0].value === toggle.value ? 'left' : 'right',
													})
													.style(
														// Half the row each, inside the frame's 3px padding and 4px gap.
														toggle.choices[0].value === toggle.value
															? {
																	'--active-tab-left': '3px',
																	'--active-tab-right': 'calc(50% + 2px)',
																}
															: {
																	'--active-tab-left': 'calc(50% + 2px)',
																	'--active-tab-right': '3px',
																},
													),
												...toggle.choices.map((choice) => {
													const picked = choice.value === toggle.value
													return menu
														.radioItem({
															element: h.div
																.key(choice.value)
																.attr('data-idle', picked ? undefined : ''),
															value: TOGGLE + choice.value,
														})
														.class(
															tabFrameTabClass('md', picked),
															'data-[highlighted]:ring-2 data-[highlighted]:ring-inset data-[highlighted]:ring-surface-5',
														)
														.children(
															h.span
																.class('grid justify-items-center')
																.children(
																	h.span.class('[grid-area:1/1]').children(choice.label),
																	...(choice.otherLabels ?? []).map((other) =>
																		h.span
																			.key(other)
																			.attr('aria-hidden', 'true')
																			.class('invisible [grid-area:1/1]')
																			.children(other),
																	),
																),
														)
												}),
											),
									],
								),
							),
					),
			),
	})
}
