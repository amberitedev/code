// Our own looks, not Modrinth's: no outlined buttons and no colored text. A color is only ever a
// fill. The menu and link types live with the components that use them.

export type ButtonType = 'base' | 'colored' | 'quiet'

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
