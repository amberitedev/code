import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { InputFrame } from './InputFrame.ts'
import type { InputAppearance } from './types.ts'

export type TextareaElement<M> = ReturnType<Html.H<M>['textarea']['class']>

const RESIZE = { none: 'resize-none', vertical: 'resize-y', both: 'resize' } as const

/**
 * A multiline field: `Textarea(h, { value: model.notes, onInput: (notes) => Msg.Typed({ notes }) })`.
 * Classes chained onto the result land on the frame.
 */
export const Textarea = <M, R = never>(
	h: Html.H<M>,
	{
		value,
		onInput,
		appearance = 'surface',
		autocomplete,
		autocapitalize,
		autocorrect,
		controlClass,
		disabled = false,
		error = false,
		id,
		inputAttrs,
		inputClass,
		maxlength,
		name,
		placeholder,
		readonly = false,
		resize = 'none',
		rows = 3,
		spellcheck,
		wrapperClass,
		leading,
		trailing,
		textarea: decorate,
	}: {
		readonly value?: string | undefined
		readonly onInput?: ((value: string) => M) | undefined
		readonly appearance?: InputAppearance
		readonly autocomplete?: string | undefined
		readonly autocapitalize?: 'none' | 'off' | 'sentences' | 'words' | 'characters' | undefined
		readonly autocorrect?: 'on' | 'off' | undefined
		readonly controlClass?: string | undefined
		readonly disabled?: boolean
		readonly error?: boolean
		readonly id?: string | undefined
		readonly inputAttrs?: Readonly<Record<string, string | undefined>> | undefined
		readonly inputClass?: string | undefined
		readonly maxlength?: number | undefined
		readonly name?: string | undefined
		readonly placeholder?: string | undefined
		readonly readonly?: boolean
		readonly resize?: 'none' | 'vertical' | 'both'
		readonly rows?: number
		readonly spellcheck?: boolean | undefined
		readonly wrapperClass?: string | undefined
		readonly leading?: View.Children<M, R>
		readonly trailing?: View.Children<M, R>
		/** Decorates the `<textarea>`: `(textarea) => textarea.on('keydown', ...)`. */
		readonly textarea?: ((textarea: TextareaElement<M>) => TextareaElement<M>) | undefined
	},
) => {
	const control = h.textarea
		.attrs({ ...inputAttrs })
		.attrs({
			id,
			placeholder,
			name,
			autocomplete,
			autocorrect,
			autocapitalize,
			spellcheck: String(spellcheck ?? false),
			maxlength: maxlength === undefined ? undefined : String(maxlength),
			rows: String(rows),
			'aria-invalid': error ? 'true' : undefined,
		})
		.value(value ?? '')
		.attr('value', value)
		.disabled(disabled)
		.attr('readonly', readonly ? '' : undefined)
		.class(
			'min-h-0 min-w-0 w-full flex-1 self-stretch appearance-none border-0 bg-transparent p-0 font-medium text-base text-primary shadow-none outline-hidden placeholder:text-secondary focus:text-contrast focus:ring-0',
			inputClass,
			controlClass,
			RESIZE[resize],
			disabled && 'cursor-not-allowed',
		)
	const listened = onInput ? control.on('input', ({ value: next }) => onInput(next)) : control

	return InputFrame<M, R>(h, {
		appearance,
		disabled,
		invalid: error,
		multiline: true,
		leading: [
			leading !== undefined &&
				h.span
					.class(
						'flex size-5 shrink-0 items-center justify-center text-secondary opacity-60 transition-colors [&>svg]:size-5 group-focus-within/input:text-contrast group-focus-within/input:opacity-100',
					)
					.attr('aria-hidden', 'true')
					.children(leading),
		],
		children: [decorate ? decorate(listened) : listened],
		trailing: [
			trailing !== undefined && h.span.class('flex shrink-0 items-start gap-2').children(trailing),
		],
	}).class(wrapperClass)
}
