import './Checkbox.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const scoped = 'data-v-dfe141ce'

/**
 * A checkbox drawn as a `<button>`. The owner keeps `value` and flips it on `onInput`. `children`
 * replaces the label, as the old default slot did.
 */
export const Checkbox = <M, R = never>(
	h: Html.H<M>,
	{
		value,
		onInput,
		label = '',
		labelClass,
		disabled = false,
		description = '',
		indeterminate = false,
		color = 'brand',
		children,
	}: {
		readonly value: boolean
		readonly onInput?: ((value: boolean) => M) | undefined
		readonly label?: string
		readonly labelClass?: string | undefined
		readonly disabled?: boolean
		readonly description?: string
		readonly indeterminate?: boolean
		readonly color?: 'brand' | 'white'
		readonly children?: View.Children<M, R>
	},
) => {
	const button = h.button
		.attr(scoped, '')
		.attr('type', 'button')
		.class(
			'group bg-transparent border-none p-0 m-0 flex items-center text-left gap-3 checkbox-outer outline-offset-4 text-contrast',
			disabled
				? 'cursor-not-allowed opacity-50'
				: 'cursor-pointer hover:brightness-[--hover-brightness] focus-visible:brightness-[--hover-brightness]',
		)
		.disabled(disabled)
		.attrs({
			'aria-label': description || label || undefined,
			'aria-checked': indeterminate ? 'mixed' : value ? 'true' : 'false',
			role: 'checkbox',
		})
		.children(
			h.span
				.attr(scoped, '')
				.class(
					'aspect-square flex shrink-0 items-center justify-center border-[1px] border-solid',
					...(color === 'white'
						? [
								'w-6 h-6 rounded-lg',
								value
									? 'bg-contrast border-contrast text-surface-4'
									: 'bg-transparent border-primary text-primary',
								!disabled && 'group-active:scale-95',
							]
						: [
								'w-5 h-5 rounded-md',
								value
									? 'bg-brand border-transparent text-brand-inverted'
									: 'bg-surface-2 border-surface-5 text-primary',
								!disabled && 'checkbox-shadow group-active:scale-95',
							]),
				)
				.children(
					indeterminate
						? MinusIcon(h).attr(scoped, '').attrs({ 'aria-hidden': 'true', 'stroke-width': '3' })
						: value &&
								CheckIcon(h).attr(scoped, '').attrs({ 'aria-hidden': 'true', 'stroke-width': '3' }),
				),
			// aria-hidden, so screen readers read only the button's aria-label.
			label
				? h.span.attr(scoped, '').class(labelClass).attr('aria-hidden', 'true').children(label)
				: children,
		)
	return onInput && !disabled ? button.on('click', onInput(!value)) : button
}
