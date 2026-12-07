import './ButtonFrame.css'

import type { Html } from 'effect/ui/html'

import type {
	ButtonColor,
	ButtonInteraction,
	ButtonNativeType,
	ButtonSize,
	ButtonType,
} from './types.ts'

const baseClasses = [
	// Base
	'relative inline-flex min-w-0 shrink-0 items-center justify-center',
	'whitespace-nowrap border-0 no-underline',
	// Interactions
	'touch-manipulation cursor-pointer select-none transition-[background-color,color,box-shadow,filter,opacity,transform] duration-150 ease-out',
	// Hovering
	'[&:not(:disabled):not([aria-disabled=true]):hover]:brightness-[--hover-brightness]',
	// Accessibility
	'[&:not(:disabled):not([aria-disabled=true]):focus-visible]:brightness-[--hover-brightness] focus-visible:outline-none [&:not(:disabled):not([aria-disabled=true]):focus-visible]:ring-4 [&:not(:disabled):not([aria-disabled=true]):focus-visible]:ring-brand-shadow',
	'disabled:cursor-not-allowed disabled:opacity-50',
	'[&[aria-disabled=true]]:cursor-not-allowed [&[aria-disabled=true]]:opacity-50',
].join(' ')

const sizeClasses: Record<ButtonSize, string> = {
	xs: 'h-7 gap-1 rounded-lg px-1.5 text-sm font-medium leading-5 [&>svg]:size-4 [&>svg]:min-h-4 [&>svg]:min-w-4 [&>svg]:shrink-0',
	sm: 'h-8 gap-1 rounded-md px-1.5 text-sm font-medium leading-5 [&>svg]:size-4 [&>svg]:min-h-4 [&>svg]:min-w-4 [&>svg]:shrink-0',
	md: 'h-9 gap-1.5 rounded-lg px-2.5 text-base font-medium leading-5 [&>svg]:size-5 [&>svg]:min-h-5 [&>svg]:min-w-5 [&>svg]:shrink-0',
	lg: 'h-10 gap-2 rounded-lg px-4 text-base font-medium leading-5 [&>svg]:size-5 [&>svg]:min-h-5 [&>svg]:min-w-5 [&>svg]:shrink-0',
	xl: 'h-12 gap-2 rounded-lg px-3.5 text-base font-extrabold leading-5 [&>svg]:size-6 [&>svg]:min-h-6 [&>svg]:min-w-6 [&>svg]:shrink-0',
}

const iconOnlySizeClasses: Record<ButtonSize, string> = {
	xs: 'w-7 !px-0',
	sm: 'w-8 !px-0',
	md: 'w-9 !px-0',
	lg: 'w-10 !px-0',
	xl: 'w-12 !px-0',
}

// Two looks: pressable (sits on a bottom edge and presses down onto it; only colored is clearly
// raised) and flat (quiet: no fill until hovered).
const pressable = 'enabled:active:translate-y-px'
const typeClasses: Record<ButtonType, string> = {
	base: `button-frame--base ${pressable} bg-button-bg text-contrast [&>svg]:text-primary`,
	colored: `button-frame--colored enabled:active:translate-y-[2px] bg-[--button-color] font-semibold text-[var(--color-accent-contrast)] [&>svg]:text-inherit`,
	'colored-text': `button-frame--colored-text ${pressable} bg-button-bg text-[--button-color] [&>svg]:text-inherit`,
	outlined: `button-frame--outlined ${pressable} bg-button-bg text-[var(--button-color,var(--color-contrast))] [&>svg]:text-[var(--button-color,var(--color-primary))]`,
	quiet: 'button-frame--quiet enabled:active:scale-[0.97] bg-transparent [&>svg]:text-inherit',
}

const interactionClasses: Record<ButtonInteraction, string> = {
	surface:
		'[&:not(:disabled):not([aria-disabled=true]):hover]:bg-button-bg [&:not(:disabled):not([aria-disabled=true]):focus-visible]:bg-button-bg',
	filled:
		'[&:not(:disabled):not([aria-disabled=true]):hover]:!bg-[--button-color] [&:not(:disabled):not([aria-disabled=true]):focus-visible]:!bg-[--button-color] [&:not(:disabled):not([aria-disabled=true]):hover]:!text-[var(--color-accent-contrast)] [&:not(:disabled):not([aria-disabled=true]):focus-visible]:!text-[var(--color-accent-contrast)]',
	none: '[&:not(:disabled):not([aria-disabled=true]):hover]:!brightness-100 [&:not(:disabled):not([aria-disabled=true]):focus-visible]:!brightness-100',
}

const colorVariables: Record<ButtonColor, string> = {
	brand: 'var(--color-brand)',
	red: 'var(--color-red)',
	orange: 'var(--color-orange)',
	green: 'var(--color-green)',
	blue: 'var(--color-blue)',
	purple: 'var(--color-purple)',
	medal_promotion: 'var(--medal-promotion-text-orange, var(--color-orange))',
}

export interface ButtonFrameProps {
	readonly type?: ButtonType
	readonly color?: ButtonColor | undefined
	readonly size?: ButtonSize
	readonly interaction?: ButtonInteraction | undefined
	readonly iconOnly?: boolean
	readonly circular?: boolean
	readonly nativeType?: ButtonNativeType | undefined
}

/** What the frame sets on the element it is given. Every element builder has these. */
interface Framed<B> {
	attr(name: string, value: string | undefined): B
	class(...tokens: ReadonlyArray<Html.ClassToken>): B
	style(style: Html.Style): B
}

/**
 * Draws `element` as a button, the old `<ButtonFrame :as>`: `ButtonFrame(h.button, props)` or
 * `ButtonFrame(h.a, props)`. Chain the rest onto the result, as attributes fell through in Vue.
 */
export const ButtonFrame = <B extends Framed<B>>(
	element: { attr(name: string, value: string | undefined): B },
	{
		type = 'base',
		color,
		size = 'md',
		interaction = 'surface',
		iconOnly = false,
		circular = false,
		nativeType,
	}: ButtonFrameProps = {},
): B => {
	const colored =
		type === 'colored' || type === 'colored-text' || type === 'outlined' || type === 'quiet'
	const style =
		!colored || ((type === 'outlined' || type === 'quiet') && !color)
			? {}
			: { '--button-color': colorVariables[color ?? 'brand'] }
	return element
		.attr('data-v-2bf8d9f5', '')
		.attr('data-button', '')
		.attr('type', nativeType)
		.class(
			baseClasses,
			typeClasses[type],
			type === 'quiet' && interactionClasses[interaction],
			sizeClasses[size],
			iconOnly && iconOnlySizeClasses[size],
			circular && '!rounded',
		)
		.style(style)
}
