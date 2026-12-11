// The look types of `packages/ui/src/components/base/buttons/types.ts`. The menu and link types
// arrive with the components that use them.

export type ButtonType = 'base' | 'colored' | 'colored-text' | 'outlined' | 'quiet'

export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

export type ButtonInteraction = 'surface' | 'filled' | 'none'

export type ButtonColor =
	| 'brand'
	| 'red'
	| 'orange'
	| 'green'
	| 'blue'
	| 'purple'
	| 'medal_promotion'

export type ButtonNativeType = 'button' | 'submit' | 'reset'

export interface ButtonProps {
	readonly type?: ButtonType | undefined
	readonly color?: ButtonColor | undefined
	readonly size?: ButtonSize | undefined
	readonly interaction?: ButtonInteraction | undefined
	readonly nativeType?: ButtonNativeType | undefined
	readonly disabled?: boolean | undefined
	readonly loading?: boolean | undefined
}
