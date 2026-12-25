import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { ActionMenu, type ActionMenuOption } from '../../floating/ActionMenu.ts'
import { Tooltip } from '../../floating/Tooltip.ts'
import { ButtonGroup } from './ButtonGroup.ts'
import { IconButton } from './IconButton.ts'
import type { ButtonProps } from './types.ts'

/**
 * A button joined to a menu of other ways to do the same thing. `primary` is the button or link
 * itself, drawn with the same `type`, `color` and `size`. The caller owns whether the menu is open.
 */
export const SplitButton = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		primary,
		menuLabel,
		options,
		open,
		onOpenChange,
		...look
	}: Pick<ButtonProps, 'type' | 'color' | 'size' | 'disabled'> & {
		readonly key: string
		readonly primary: View.Content<M, R>
		readonly menuLabel: string
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly open: boolean
		readonly onOpenChange: (open: boolean) => M
	},
) =>
	ActionMenu(h, {
		key,
		label: menuLabel,
		open,
		options,
		onOpenChange,
		view: (menu) =>
			ButtonGroup(h).children(
				primary,
				Tooltip(h, {
					text: look.disabled === true ? undefined : menuLabel,
					trigger: menu.button(
						// The group joins only its own children, and the tooltip sits between.
						IconButton(h, { ...look, label: menuLabel, circular: false })
							.class(
								'!rounded-l-none hover:z-10 focus-visible:z-10 active:z-10',
								look.type === 'outlined' ? 'ms-px' : '-ms-px',
							)
							.children(DropdownIcon(h).attr('aria-hidden', 'true')),
						look.disabled,
					),
				}),
			),
	})
