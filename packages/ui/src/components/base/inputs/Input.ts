import * as Effect from 'effect/Effect'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Input as KitInput } from 'effect/ui/kit'

import type { Icon } from '../../../icons/Icon.ts'
import { InputClearButton } from './InputClearButton.ts'
import { InputFrame } from './InputFrame.ts'
import type { InputAppearance, InputSize } from './types.ts'

/** The `<input>` builder, for handlers, a ref or a Mount the old attribute fallthrough put there. */
export type InputElement<M> = Html.H<M>['input']

/** A click anywhere on the field focuses its input, as the old `@click="inputRef?.focus()"`. */
export const FocusInputOnClick = Mount.make('FocusInputOnClick', {}, (area: HTMLElement) =>
	Effect.gen(function* () {
		const onClick = () => area.querySelector<HTMLInputElement>('input')?.focus()
		area.addEventListener('click', onClick)
		return yield* Effect.never.pipe(
			Effect.ensuring(Effect.sync(() => area.removeEventListener('click', onClick))),
		)
	}),
)

export interface InputOptions<M, R> {
	readonly key?: string | undefined
	readonly value?: string | number | undefined
	/** The new value: a string, or for `type: 'number'` a number (`undefined` when empty). */
	readonly onInput?: ((value: string | number | undefined) => M) | undefined
	/** Sent by the clear button in place of `onInput` with the empty value. */
	readonly onClear?: M | undefined
	readonly appearance?: InputAppearance
	readonly autocomplete?: string | undefined
	readonly autocapitalize?: 'none' | 'off' | 'sentences' | 'words' | 'characters' | undefined
	readonly autocorrect?: 'on' | 'off' | undefined
	readonly clearLabel?: string
	readonly clearable?: boolean
	readonly clamp?: boolean
	readonly controlClass?: string | undefined
	readonly disabled?: boolean
	readonly error?: boolean
	readonly icon?: Icon | undefined
	readonly id?: string | undefined
	readonly inputAttrs?: Readonly<Record<string, string | undefined>> | undefined
	readonly inputClass?: string | undefined
	readonly inputmode?:
		| 'none'
		| 'text'
		| 'decimal'
		| 'numeric'
		| 'tel'
		| 'search'
		| 'email'
		| 'url'
		| undefined
	readonly max?: number | undefined
	readonly maxlength?: number | undefined
	readonly min?: number | undefined
	readonly name?: string | undefined
	readonly placeholder?: string | undefined
	readonly readonly?: boolean
	readonly size?: InputSize
	readonly spellcheck?: boolean | undefined
	readonly step?: number | undefined
	readonly type?: 'text' | 'email' | 'password' | 'number' | 'url' | 'search'
	readonly wrapperClass?: string | undefined
	readonly leading?: View.Children<M, R>
	readonly prefix?: View.Children<M, R>
	readonly suffix?: View.Children<M, R>
	readonly trailing?: View.Children<M, R>
	/** Decorates the `<input>`: `(input) => input.on('keydown', ...)`. */
	readonly input?: ((input: InputElement<M>) => InputElement<M>) | undefined
}

const parseNumber = (raw: string, clamp: boolean, min?: number, max?: number) => {
	if (raw === '') return undefined
	let value = Number(raw)
	if (clamp) {
		if (min !== undefined) value = Math.max(min, value)
		if (max !== undefined) value = Math.min(max, value)
	}
	return value
}

/**
 * A text field around the kit's `Input`:
 * `Input(h, { value: model.query, onInput: (value) => Msg.Typed({ value: String(value ?? '') }) })`.
 * Classes chained onto the result land on the frame, as the old class fallthrough did.
 */
export const Input = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		value,
		onInput,
		onClear,
		appearance = 'surface',
		autocomplete,
		autocapitalize,
		autocorrect,
		clearLabel = 'Clear input',
		clearable = false,
		clamp = false,
		controlClass,
		disabled = false,
		error = false,
		icon,
		id,
		inputAttrs,
		inputClass,
		inputmode,
		max,
		maxlength,
		min,
		name,
		placeholder,
		readonly = false,
		size = 'standard',
		spellcheck,
		step,
		type = 'text',
		wrapperClass,
		leading,
		prefix,
		suffix,
		trailing,
		input: decorate,
	}: InputOptions<M, R>,
) => {
	const hasValue = value !== undefined && value !== ''
	const showClearButton = clearable && hasValue && !disabled && !readonly
	const textSize = size === 'small' ? 'text-sm' : 'text-base'
	const hasSuffix = suffix !== undefined

	const control = KitInput(h, {
		...(key === undefined ? {} : { key }),
		props: { value: value === undefined ? '' : String(value), disabled },
		onUpdate:
			onInput &&
			(({ value: raw }) => onInput(type === 'number' ? parseNumber(raw, clamp, min, max) : raw)),
	})
		.attrs({ ...inputAttrs })
		.attrs({
			id,
			type,
			placeholder,
			name,
			autocomplete,
			autocorrect,
			autocapitalize,
			spellcheck: String(spellcheck ?? false),
			inputmode,
			maxlength: maxlength === undefined ? undefined : String(maxlength),
			min: min === undefined ? undefined : String(min),
			max: max === undefined ? undefined : String(max),
			step: step === undefined ? undefined : String(step),
			'aria-invalid': error ? 'true' : undefined,
		})
		// Vue's `:value` also wrote the attribute.
		.attr('value', value === undefined ? undefined : String(value))
		.attr('readonly', readonly ? '' : undefined)
		.class(
			'min-w-0 appearance-none !min-h-0 !border-0 !bg-transparent !p-0 font-medium text-primary !shadow-none !outline-hidden placeholder:text-secondary focus:text-contrast focus:ring-0',
			hasSuffix ? 'col-start-1 row-start-1 w-0 !min-w-full' : 'w-full flex-1',
			inputClass,
			controlClass,
			textSize,
			disabled && 'cursor-not-allowed',
		)
	const clearButton = InputClearButton(h, { label: clearLabel })
	const cleared = onClear ?? onInput?.(type === 'number' ? undefined : '')

	return InputFrame<M, R>(h, {
		appearance,
		disabled,
		invalid: error,
		size,
		leading: [
			(icon !== undefined || leading !== undefined) &&
				h.span
					.class(
						'flex size-5 shrink-0 items-center justify-center text-secondary opacity-60 transition-colors group-focus-within/input:text-contrast group-focus-within/input:opacity-100 [&>svg]:size-5',
					)
					.attr('aria-hidden', 'true')
					.children(leading ?? (icon && icon(h))),
		],
		children: [
			h.div
				.class('flex min-w-0 flex-1 self-stretch items-center')
				.onMount(FocusInputOnClick({}))
				.children(
					h.div.class('flex min-w-0 flex-1 items-baseline').children(
						prefix !== undefined &&
							h.span
								.class(
									'shrink-0 font-medium text-secondary opacity-60 transition-colors group-focus-within/input:text-contrast group-focus-within/input:opacity-100',
									textSize,
								)
								.children(prefix),
						h.div.class(hasSuffix ? 'grid min-w-0' : 'contents').children(
							hasSuffix &&
								h.span
									.attr('aria-hidden', 'true')
									.class(
										'pointer-events-none invisible col-start-1 row-start-1 whitespace-pre font-medium',
										textSize,
										inputClass,
										controlClass,
									)
									.children(hasValue ? String(value) : placeholder || ' '),
							decorate ? decorate(control) : control,
						),
						hasSuffix &&
							h.span
								.class('shrink-0 select-none font-medium text-secondary opacity-60', textSize)
								.children(suffix),
					),
				),
		],
		trailing: [
			(showClearButton || trailing !== undefined) &&
				h.span
					.class('flex shrink-0 items-center gap-2')
					.children(
						showClearButton &&
							(cleared === undefined ? clearButton : clearButton.on('click', cleared)),
						trailing,
					),
		],
	}).class(wrapperClass)
}
