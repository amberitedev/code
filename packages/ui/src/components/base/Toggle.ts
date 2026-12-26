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
							'toggle inline-flex shrink-0 touch-manipulation items-center',
							small && 'toggle--small',
							disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
						),
				)
				.children(parts.thumb(h.span.class('toggle-knob'))),
	})
