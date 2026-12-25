import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { InputAppearance, InputSize } from './types.ts'

const SIZE_CLASSES: Record<InputSize, string> = {
	small: 'inline-flex h-8 items-center gap-1.5 rounded-xl px-3',
	standard: 'inline-flex h-9 items-center gap-2 rounded-xl px-3',
	medium: 'inline-flex h-10 items-center gap-2 rounded-[14px] px-4',
	large: 'inline-flex h-12 items-center gap-2 rounded-[14px] px-4',
}

/**
 * The shared border/background wrapper around text inputs, textareas, date pickers and color
 * pickers. Chain classes or attributes onto the returned root `<div>`.
 */
export const InputFrame = <M, R = never>(
	h: Html.H<M>,
	{
		appearance = 'surface',
		disabled = false,
		invalid = false,
		multiline = false,
		size = 'standard',
		leading,
		children,
		trailing,
	}: {
		readonly appearance?: InputAppearance | undefined
		readonly disabled?: boolean | undefined
		readonly invalid?: boolean | undefined
		readonly multiline?: boolean | undefined
		readonly size?: InputSize | undefined
		readonly leading?: View.Children<M, R>
		readonly children?: View.Children<M, R>
		readonly trailing?: View.Children<M, R>
	} = {},
) => {
	const appearanceClass = invalid
		? 'border-red bg-highlight-red shadow-none'
		: appearance === 'transparent'
			? 'border-transparent bg-transparent shadow-none'
			: appearance === 'button'
				? 'border-transparent bg-button-bg shadow-[0_1px_1px_rgba(0,0,0,0.12)]'
				: 'border-surface-5 bg-surface-4 shadow-[0_1px_1px_rgba(0,0,0,0.12)]'

	return h.div
		.class(
			'group/input min-w-0 touch-manipulation [&_input]:rounded-none border border-solid font-medium text-primary transition-[background-color,border-color,box-shadow,color] focus-within:text-contrast focus-within:ring-4 focus-within:ring-brand-shadow',
			multiline ? 'flex w-full items-start gap-2 rounded-xl px-3 py-2' : SIZE_CLASSES[size],
			appearanceClass,
			disabled && 'cursor-not-allowed opacity-50',
		)
		.attrs({
			'data-disabled': disabled ? 'true' : undefined,
			'data-invalid': invalid ? 'true' : undefined,
		})
		.children(leading, children, trailing)
}
