import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../composables/i18n.ts'
import { getTagMessage } from '../../utils/tag-messages.ts'
import { FormattedTag } from './FormattedTag.ts'
import { getTagIcon } from './TagIcon.ts'
import { TagItem } from './TagItem.ts'

/** A loader or category tag with its icon, colored by the loader's platform color. */
export const TagTagItem = <M>(
	h: Html.H<M>,
	{
		intl,
		tag,
		hideNonLoaderIcon = false,
		onClick,
		suffix,
	}: {
		readonly intl: VIntlFormatters
		readonly tag: string
		readonly hideNonLoaderIcon?: boolean
		readonly onClick?: M | undefined
		readonly suffix?: string | undefined
	},
) => {
	const isLoader = getTagMessage(tag, 'loader') !== undefined
	const icon = hideNonLoaderIcon && !isLoader ? undefined : getTagIcon(tag)
	const item = onClick !== undefined ? TagItem(h, { onClick }) : TagItem(h)
	return item
		.style({ '--_color': isLoader ? `var(--color-platform-${tag})` : undefined })
		.children(
			icon?.(h),
			FormattedTag({ intl, tag }),
			suffix && h.span.class('text-primary').children(suffix),
		)
}
