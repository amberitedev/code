import './Checkbox.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Checkbox as KitCheckbox } from 'effect/ui/kit'

/**
 * A checkbox on the kit's `Checkbox`. The owner keeps `value` and stores what `onInput` asks for.
 * `onClick` sees the click itself, such as a held Shift. `children` replaces the label, as the old
 * default slot did. Two under one parent each need a `key`.
 */
export const Checkbox = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		value,
		onInput,
		onClick,
		label = '',
		labelClass,
		disabled = false,
		description = '',
		indeterminate = false,
		color = 'brand',
		class: rootClass,
		children,
	}: {
		readonly key?: string | undefined
		readonly value: boolean
		readonly onInput?: ((value: boolean) => M) | undefined
		readonly onClick?: ((click: Html.PointerPayload) => M) | undefined
		readonly label?: string
		readonly labelClass?: string | undefined
		readonly disabled?: boolean
		readonly description?: string
		readonly indeterminate?: boolean
		readonly color?: 'brand' | 'white'
		readonly class?: string | undefined
		readonly children?: View.Children<M, R>
	},
) =>
	KitCheckbox(h, {
		...(key === undefined ? {} : { key }),
		props: { checked: value, indeterminate, disabled },
		onEmit: { Toggled: ({ checked }) => onInput?.(checked) },
		view: (checkbox) => {
			const root = checkbox.root(
				h.button
					.class(
						'group m-0 flex items-center gap-3 border-none bg-transparent p-0 text-left text-contrast outline-offset-4',
						disabled
							? 'cursor-not-allowed opacity-50'
							: 'cursor-pointer hover:brightness-(--hover-brightness) focus-visible:brightness-(--hover-brightness)',
						rootClass,
					)
					.attr('aria-label', description || label || undefined),
			)
			return (onClick === undefined ? root : root.on('click', onClick)).children(
				checkbox
					.indicator(
						h.span.class(
							'flex aspect-square shrink-0 items-center justify-center border-[1px] border-solid',
							...(color === 'white'
								? [
										'h-6 w-6 rounded-lg',
										value
											? 'border-contrast bg-contrast text-surface-4'
											: 'border-primary bg-transparent text-primary',
										!disabled && 'group-active:scale-95',
									]
								: [
										'h-5 w-5 rounded-md',
										value
											? 'border-transparent bg-brand text-brand-inverted'
											: 'border-surface-5 bg-checkbox-bg text-primary',
										!disabled && 'checkbox-shadow group-active:scale-95',
									]),
						),
					)
					.children(
						indeterminate
							? MinusIcon(h).attrs({ 'aria-hidden': 'true', 'stroke-width': '3' })
							: value && CheckIcon(h).attrs({ 'aria-hidden': 'true', 'stroke-width': '3' }),
					),
				// aria-hidden, so screen readers read only the button's aria-label.
				label ? h.span.class(labelClass).attr('aria-hidden', 'true').children(label) : children,
			)
		},
	})
