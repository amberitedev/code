import './Toggle.css'

import type { Html } from 'effect/ui/html'
import { Switch } from 'effect/ui/kit'

/**
 * A switch, on the kit's `Switch`:
 * `Toggle(h, { value: model.on, onInput: (on) => Message.Toggled({ on }) })`.
 */
export const Toggle = <M>(
	h: Html.H<M>,
	{
		key,
		value,
		onInput,
		id,
		label,
		disabled = false,
		small = false,
	}: {
		readonly key?: string | undefined
		readonly value: boolean
		readonly onInput?: ((value: boolean) => M) | undefined
		readonly id?: string | undefined
		/** The switch's accessible name, when no `<label>` gives it one. */
		readonly label?: string | undefined
		readonly disabled?: boolean
		readonly small?: boolean
	},
) =>
	Switch(h, {
		...(key === undefined ? {} : { key }),
		props: { checked: value, disabled },
		onToggle: onInput && (({ checked }) => onInput(checked)),
		view: (parts) =>
			parts
				.root(
					h.button
						.attrs({ id, 'aria-label': label })
						.class(
							'toggle group m-0 inline-flex shrink-0 touch-manipulation items-center rounded border-0 bg-surface-5 p-0.5 transition-[background-color,box-shadow,opacity] duration-200 data-[checked]:bg-brand',
							small ? 'h-5 !w-9' : 'h-6 !w-11',
							disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
						),
				)
				.children(
					parts.thumb(
						h.span.class(
							'toggle-knob rounded-[calc(var(--radius-control)-2px)] bg-white transition-[transform,width] duration-200 ease-out',
							small ? 'size-4' : 'size-5',
							value ? (small ? 'translate-x-4' : 'translate-x-5') : '',
							!disabled &&
								(small
									? value
										? 'group-active:w-5 group-active:translate-x-3'
										: 'group-active:w-5'
									: value
										? 'group-active:w-6 group-active:translate-x-4'
										: 'group-active:w-6'),
						),
					),
				),
	})
