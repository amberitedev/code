import type { Icon } from '../../../icons/Icon.ts'

/** An app path or web URL, built with a route's `href`. */
export type PageHeaderTarget = string
export type PageHeaderClass = string

export type PageHeaderIconProps = {
	readonly icon?: Icon | undefined
	readonly iconProps?: Readonly<Record<string, string>> | undefined
	readonly iconClass?: PageHeaderClass | undefined
}

/** `action` is the message a click sends, as the old click handler ran. */
export type PageHeaderInteractiveProps<M> = {
	readonly tooltip?: string | undefined
	readonly ariaLabel?: string | undefined
	readonly to?: PageHeaderTarget | undefined
	readonly action?: M | undefined
	readonly disabled?: boolean | undefined
}

export type PageHeaderMetadataItemProps<M> = PageHeaderIconProps & PageHeaderInteractiveProps<M>

export type PageHeaderProps = {
	readonly title: string
	readonly summary?: string | null | undefined
	readonly headerClass?: PageHeaderClass | undefined
	readonly rowClass?: PageHeaderClass | undefined
	readonly mainClass?: PageHeaderClass | undefined
	readonly titleClass?: PageHeaderClass | undefined
	readonly truncateTitle?: boolean | undefined
	readonly divider?: boolean | undefined
	readonly bottomPadding?: boolean | undefined
	readonly disableLineClamp?: boolean | undefined
}
