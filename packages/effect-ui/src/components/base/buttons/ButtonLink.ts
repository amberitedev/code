import type { Html } from 'effect/ui/html'

import { ButtonFrame } from './ButtonFrame.ts'
import type { ButtonColor, ButtonInteraction, ButtonSize, ButtonType } from './types.ts'

export interface ButtonLinkProps {
	/** An app path (`AppRoute.X.href(...)`) or a web URL. The old `to` and `href` are both this. */
	readonly href: string
	readonly type?: ButtonType
	readonly color?: ButtonColor | undefined
	readonly size?: ButtonSize
	readonly interaction?: ButtonInteraction | undefined
	readonly target?: string | undefined
	readonly rel?: string | undefined
	readonly download?: string | boolean | undefined
	readonly disabled?: boolean
}

/**
 * An `<a>` drawn as a button: `ButtonLink(h, { href, type: 'colored' }).children(...)`. A disabled
 * link has no `href` and swallows clicks.
 */
export const ButtonLink = <M>(
	h: Html.H<M>,
	{
		href,
		type = 'base',
		color,
		size = 'md',
		interaction,
		target,
		rel,
		download,
		disabled = false,
	}: ButtonLinkProps,
) =>
	// PORT: RouterLink's `router-link-active` classes on an app path.
	ButtonFrame(h.a, { type, color, size, interaction }).attrs({
		href: disabled ? undefined : href,
		target,
		rel: rel ?? (target === '_blank' ? 'noopener noreferrer' : undefined),
		download:
			disabled || download === undefined || download === false
				? undefined
				: download === true
					? ''
					: download,
		'aria-disabled': disabled ? 'true' : undefined,
		role: disabled ? 'link' : undefined,
		tabindex: disabled ? '-1' : undefined,
	})
