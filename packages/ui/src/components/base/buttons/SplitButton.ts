import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { ActionMenu, type ActionMenuOption } from '../../floating/ActionMenu.ts'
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
				menu.button(
					// A Tooltip would sit between this and the group, which joins its own children only.
					IconButton(h, { ...look, label: menuLabel, circular: false })
						.attr('title', look.disabled === true ? undefined : menuLabel)
						.children(DropdownIcon(h).attr('aria-hidden', 'true')),
					look.disabled,
				),
			),
	})
