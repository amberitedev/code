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
							'group m-0 inline-flex shrink-0 touch-manipulation items-center rounded-full border border-solid border-surface-5 bg-button-bg p-1 transition-[background-color,border-color,opacity] duration-200 data-[checked]:bg-brand',
							small ? 'h-5 !w-[40px]' : 'h-6 !w-[48px]',
							disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
						),
				)
				.children(
					parts.thumb(
						h.span.class(
							'rounded-full transition-[transform,background-color,width,height,margin] duration-200',
							small ? 'size-3' : 'size-4',
							value ? 'bg-brand-inverted' : 'bg-gray',
							value && (small ? 'translate-x-[20px]' : 'translate-x-[24px]'),
							!disabled &&
								(small
									? 'group-hover:m-[-1px] group-hover:size-[14px] group-active:m-[1px] group-active:size-[10px]'
									: 'group-hover:m-[-1px] group-hover:size-[18px] group-active:m-[1px] group-active:size-[14px]'),
						),
					),
				),
	})
