import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../../../floating/Tooltip.ts'
import { BulletDivider } from '../../BulletDivider.ts'
import type { PageHeaderMetadataItemProps } from '../types.ts'

export type { PageHeaderMetadataItemProps } from '../types.ts'

const defaultIconClass = 'block size-5 shrink-0 text-current'
const baseClass =
	'relative flex min-w-0 items-center font-medium leading-none text-secondary text-nowrap'
const contentBaseClass = 'inline-flex min-w-0 items-center gap-2 text-inherit'
const interactiveClass = 'm-0 cursor-pointer border-0 bg-transparent p-0 hover:underline'

/** One item inside `PageHeaderMetadata`, with a leading bullet divider that hides at row starts. */
export const PageHeaderMetadataItem = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		icon,
		iconProps,
		iconClass,
		tooltip,
		ariaLabel,
		to,
		action,
		disabled = false,
		class: itemClass,
		children,
	}: PageHeaderMetadataItemProps<M> & {
		readonly key?: string | undefined
		readonly class?: string | undefined
		readonly children?: View.Children<M, R>
	},
) => {
	const interactive = Boolean(to) || action !== undefined
	const contentClassString = interactive
		? `${contentBaseClass} ${interactiveClass}`
		: contentBaseClass
	const renderedIcon =
		icon &&
		icon(h)
			.class(iconClass ?? defaultIconClass)
			.attr('aria-hidden', 'true')
			.attrs(iconProps ?? {})

	const button = () => {
		// `aria-disabled`, not `disabled`: a disabled button may get no pointer events, so its tooltip
		// would never show.
		const button = h.button
			.attrs({ type: 'button', 'aria-disabled': disabled ? 'true' : undefined })
			.attr('aria-label', ariaLabel)
			.class(contentBaseClass, interactive ? interactiveClass : 'cursor-default')
			.children(renderedIcon, children)
		return action !== undefined && !disabled ? button.on('click', action) : button
	}
	// A tooltip needs a link or a button to hang on, so a plain item with one is a button.
	const inner =
		to && !disabled
			? Tooltip(h, {
					key,
					text: tooltip,
					trigger: h.a
						.attr('href', to)
						.class(contentClassString)
						.attr('aria-label', ariaLabel)
						.children(renderedIcon, children),
				})
			: action !== undefined || disabled || tooltip
				? Tooltip(h, { key, text: tooltip, trigger: button() })
				: h.div
						.attr('aria-label', ariaLabel)
						.class(contentBaseClass, interactive && interactiveClass)
						.children(renderedIcon, children)

	return h.div
		.class(baseClass, disabled && 'cursor-not-allowed opacity-60', itemClass)
		.attr('data-page-header-metadata-item', '')
		.children(
			h.span
				.class(
					'page-header-metadata-item-divider absolute right-full flex h-full w-[1.625rem] items-center justify-center',
				)
				.children(BulletDivider(h).class('shrink-0 !bg-current text-secondary opacity-30')),
			inner,
		)
}
