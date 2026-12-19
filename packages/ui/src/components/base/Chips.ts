import './Chips.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'
import { Button } from './buttons/Button.ts'

/**
 * A row of pill buttons picking one item. With `neverEmpty` (the default) and nothing selected,
 * the first item shows selected; the owner should start its value there, as the old setup did.
 */
export const Chips = <M, T>(
	h: Html.H<M>,
	{
		items,
		selected,
		onInput,
		formatLabel = String,
		neverEmpty = true,
		capitalize = true,
		size = 'standard',
		ariaLabel,
		disabledItems,
		disabledTooltip,
		hideCheckmarkIcon = false,
	}: {
		readonly items: ReadonlyArray<T>
		readonly selected: T | null | undefined
		readonly onInput?: ((item: T | null) => M) | undefined
		readonly formatLabel?: (item: T) => string
		readonly neverEmpty?: boolean
		readonly capitalize?: boolean
		readonly size?: 'standard' | 'small'
		readonly ariaLabel?: string | undefined
		readonly disabledItems?: ReadonlyArray<T> | undefined
		readonly disabledTooltip?: string | undefined
		readonly hideCheckmarkIcon?: boolean
	},
) => {
	const current = selected ?? (neverEmpty ? items[0] : undefined)
	return h.div
		.class('chips')
		.attrs({ role: 'radiogroup', 'aria-label': ariaLabel })
		.children(
			items.map((item) => {
				const disabled = disabledItems?.includes(item) ?? false
				const isSelected = current === item
				// `aria-disabled`, not `disabled`: a disabled button may get no pointer events, so its
				// tooltip would never show. With no click handler it does nothing.
				const button = Button(h, {})
					.key(formatLabel(item))
					.attrs({
						role: 'radio',
						'aria-checked': isSelected ? 'true' : 'false',
						'aria-disabled': disabled ? 'true' : undefined,
					})
					.class(
						'btn !brightness-100 hover:!brightness-125',
						isSelected && 'selected',
						capitalize && 'capitalize',
						size === 'small' && '!px-2.5 !py-1.5',
					)
					.children(
						isSelected &&
							!hideCheckmarkIcon &&
							CheckIcon(h).class('text-(--color-selected-icon)').attr('aria-hidden', 'true'),
						h.span.children(formatLabel(item)),
					)
				return Tooltip(h, {
					// Two chip groups can share a label, so the group's name keeps their keys apart.
					key: `${ariaLabel ?? ''}:${formatLabel(item)}`,
					text: disabled ? disabledTooltip : undefined,
					trigger:
						onInput && !disabled
							? button.on('click', onInput(isSelected && !neverEmpty ? null : item))
							: button,
				})
			}),
		)
}
