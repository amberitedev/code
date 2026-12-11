import './Toggle.css'

import type { Html } from 'effect/ui/html'

const scoped = 'data-v-59f9b930'

/**
 * A switch: `Toggle(h, { value: model.on, onInput: (on) => Message.Toggled({ on }) })`.
 * `indeterminate` shows a half state, as a mixed checkbox.
 */
export const Toggle = <M>(
	h: Html.H<M>,
	{
		value,
		onInput,
		id,
		disabled = false,
		small = false,
		indeterminate = false,
	}: {
		readonly value?: boolean | undefined
		readonly onInput?: ((value: boolean) => M) | undefined
		readonly id?: string | undefined
		readonly disabled?: boolean
		readonly small?: boolean
		readonly indeterminate?: boolean
	},
) => {
	const knobOffset = indeterminate
		? small
			? 'translate-x-2'
			: 'translate-x-2.5'
		: value
			? small
				? 'translate-x-4'
				: 'translate-x-5'
			: ''
	const knobPress =
		disabled || indeterminate
			? ''
			: small
				? value
					? 'group-active:w-5 group-active:translate-x-3'
					: 'group-active:w-5'
				: value
					? 'group-active:w-6 group-active:translate-x-4'
					: 'group-active:w-6'
	const button = h.button
		.attr(scoped, '')
		.attrs({
			id,
			type: 'button',
			role: indeterminate ? 'checkbox' : 'switch',
			'aria-checked': indeterminate
				? 'mixed'
				: value === undefined
					? undefined
					: value
						? 'true'
						: 'false',
		})
		.disabled(disabled)
		.class(
			'toggle group m-0 inline-flex shrink-0 touch-manipulation items-center rounded border-0 p-0.5 transition-[background-color,box-shadow,opacity] duration-200',
			small ? 'h-5 !w-9' : 'h-6 !w-11',
			indeterminate || value ? 'toggle--on bg-brand' : 'bg-surface-5',
			disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
		)
		.children(
			h.span
				.attr(scoped, '')
				.class(
					'toggle-knob rounded-[calc(var(--radius-control)-2px)] bg-white transition-[transform,width] duration-200 ease-out',
					small ? 'size-4' : 'size-5',
					knobOffset,
					knobPress,
				),
		)
	return onInput && !disabled ? button.on('click', () => onInput(!value)) : button
}
