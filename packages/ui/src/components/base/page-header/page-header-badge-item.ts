import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../../floating/Tooltip.ts'
import type { PageHeaderIconProps, PageHeaderInteractiveProps } from './types.ts'

const badgeBaseClass =
	'inline-flex items-center gap-1 rounded-full border border-solid border-surface-5 bg-button-bg px-2 py-1 text-sm font-semibold leading-none text-secondary text-nowrap'
const defaultIconClass = 'block size-4 shrink-0 text-current'

/** A pill badge placed next to a `PageHeader` title, rendered as a link, button, or static div. */
export const PageHeaderBadgeItem = <M, R = never>(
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
		class: extraClass,
		children,
	}: PageHeaderIconProps &
		PageHeaderInteractiveProps<M> & {
			readonly key?: string | undefined
			/** Classes over the badge's own, such as a color. */
			readonly class?: string | undefined
			readonly children?: View.Children<M, R>
		},
) => {
	const interactive = Boolean(to) || action !== undefined
	const badgeClassString = [
		badgeBaseClass,
		interactive ? 'm-0 cursor-pointer hover:underline' : '',
		disabled ? 'cursor-not-allowed opacity-60' : '',
		extraClass ?? '',
	]
		.filter(Boolean)
		.join(' ')
	const renderedIcon =
		icon &&
		icon(h)
			.class(iconClass ?? defaultIconClass)
			.attr('aria-hidden', 'true')
			.attrs(iconProps ?? {})

	if (to && !disabled) {
		return Tooltip(h, {
			key,
			text: tooltip,
			trigger: h.a
				.attr('href', to)
				.class(badgeClassString)
				.attr('aria-label', ariaLabel)
				.children(renderedIcon, children),
		})
	}
	// A tooltip needs a link or a button to hang on, so a plain badge with one is a button.
	if (action !== undefined || disabled || tooltip) {
		// `aria-disabled`, not `disabled`: a disabled button may get no pointer events, so its tooltip
		// would never show.
		const button = h.button
			.attrs({ type: 'button', 'aria-disabled': disabled ? 'true' : undefined })
			.attr('aria-label', ariaLabel)
			.class(
				badgeBaseClass,
				interactive ? 'm-0 cursor-pointer hover:underline' : 'cursor-default',
				disabled && 'cursor-not-allowed opacity-60',
				extraClass,
			)
			.children(renderedIcon, children)
		return Tooltip(h, {
			key,
			text: tooltip,
			trigger: action !== undefined && !disabled ? button.on('click', action) : button,
		})
	}
	return h.div
		.attr('aria-label', ariaLabel)
		.class(
			badgeBaseClass,
			interactive && 'm-0 cursor-pointer hover:underline',
			disabled && 'cursor-not-allowed opacity-60',
			extraClass,
		)
		.children(renderedIcon, children)
}
